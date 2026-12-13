/**
 * Email finders: services that work out a named person's business address from their name and employer. One slot,
 * so another provider can be added without touching the pipeline.
 *
 * What comes back is never taken on trust. An address counts only when its domain is the hotel's own, and it is
 * marked "verified" (the only finder result an approval may send to) only when the provider confirmed the address.
 * Anything else is kept as an unverified lead, labelled as one. Each person is asked about once per finder: finders
 * count every lookup.
 */
import { z } from "zod";
import type { Contact, Hotel } from "../../shared/types";
import { pickWebsite } from "../adapters/direct";
import { hasSendableEmail } from "../score/score";
import { hotelDomain } from "./find";

export interface FoundEmail {
  email: string;
  /** The provider confirmed the address belongs to this person (String Enrich's `verified`). */
  verified: boolean;
  /** Provider's confidence, 0 to 100. */
  score?: number;
  /** Public pages where the provider saw the address. */
  seenAt: string[];
}

export interface EmailFinder {
  /** Shown to people and stored on the contact, e.g. "String Enrich". */
  name: string;
  /** Null when the provider has no address for this person. Throws `EmailFinderStop` when it can answer nobody. */
  find(person: { firstName: string; lastName: string; domain?: string; company: string; linkedinUrl?: string }): Promise<FoundEmail | null>;
}

/** The provider cannot answer any more lookups now (allowance used up, key refused, rate limit): stop asking. */
export class EmailFinderStop extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "EmailFinderStop";
  }
}

export const STRING_ENRICH_URL = "https://enrich.usestring.ai/v1/lookup/linkedin";

/** One address in String Enrich's answer. A field of the wrong shape reads as absent. */
const EnrichEmail = z.object({
  address: z.string().nullish().catch(undefined),
  kind: z.string().nullish().catch(undefined),
  source: z.string().nullish().catch(undefined),
  confidence: z.number().nullish().catch(undefined),
  verified: z.boolean().nullish().catch(undefined),
});

/**
 * String Enrich's answer, parsed where it arrives. An odd address costs at most that address. An answer that is not
 * Enrich's shape at all (not JSON, `ok` not true, no `data`) stops the run like an outage would: the person is not
 * marked as asked, and nothing thrown ends the caller's step.
 */
const EnrichAnswer = z.object({
  ok: z.literal(true),
  data: z.object({
    emails: z.array(EnrichEmail.nullable().catch(null)).nullish().catch(undefined),
  }),
});

const EMAIL_SHAPE = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/;

/**
 * String Enrich (enrich.usestring.ai): a person's probable work addresses from their LinkedIn profile, or from their
 * name and employer. A new lookup can take up to three minutes; answers are cached by String for a day, and lookups
 * that fail are not counted against the key's daily cap. Its own key, separate from the Web Access key.
 */
export function stringEnrichFinder(apiKey: string, fetchImpl: typeof fetch = fetch): EmailFinder {
  async function ask(body: Record<string, unknown>): Promise<Response> {
    // The key travels in a header, never in the URL or the body, so it cannot end up in a log of lookups.
    return fetchImpl(STRING_ENRICH_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(190_000),
    });
  }
  return {
    name: "String Enrich",
    async find(person) {
      const body: Record<string, unknown> = person.linkedinUrl
        ? { linkedin_url: person.linkedinUrl, personal: false }
        : { name: `${person.firstName} ${person.lastName}`, company: person.company, personal: false };
      let res = await ask(body);
      if (res.status === 502) res = await ask(body); // lookup_failed: String asks for one retry.
      if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
        throw new EmailFinderStop(`String Enrich answered HTTP ${res.status}`);
      }
      if (!res.ok) return null; // 400 or 422: this person cannot be looked up as given.
      const answer = EnrichAnswer.safeParse(await res.json().catch(() => null));
      if (!answer.success) throw new EmailFinderStop("String Enrich sent an answer that could not be read");
      const domain = person.domain?.toLowerCase();
      const onDomain = (email: string) => !domain || email.endsWith(`@${domain}`) || email.endsWith(`.${domain}`);
      const candidates = (answer.data.data.emails ?? [])
        .flatMap((e) => {
          const email = e?.address?.trim().toLowerCase() ?? "";
          if (!e || !EMAIL_SHAPE.test(email) || (e.kind && e.kind !== "work")) return [];
          return [{ email, verified: e.verified === true, confidence: e.confidence ?? 0 }];
        })
        // The hotel's own domain first, then confirmed addresses, then String's confidence.
        .sort((a, b) => Number(onDomain(b.email)) - Number(onDomain(a.email)) || Number(b.verified) - Number(a.verified) || b.confidence - a.confidence);
      const best = candidates[0];
      if (!best) return null;
      return {
        email: best.email,
        verified: best.verified,
        score: best.confidence > 0 ? Math.round(Math.min(1, best.confidence) * 100) : undefined,
        seenAt: [],
      };
    },
  };
}

/** The finder this environment is set up for (STRING_ENRICH_KEY), or null. */
export function createEmailFinder(env: Record<string, string | undefined>, fetchImpl?: typeof fetch): EmailFinder | null {
  const key = env.STRING_ENRICH_KEY?.trim();
  return key ? stringEnrichFinder(key, fetchImpl) : null;
}

/** First and last name as a finder wants them: no credentials ("CHA", "MBA"), no suffixes, no initials-only names. */
export function finderName(name: string): { firstName: string; lastName: string } | undefined {
  const tokens = name
    .replace(/,.*$/, "")
    .split(/\s+/)
    .filter((t) => t && !/^(jr|sr|ii|iii|iv|cha|chs|cmp|mba|phd|cpa)\.?$/i.test(t));
  if (tokens.length < 2) return undefined;
  const firstName = tokens[0];
  const lastName = tokens[tokens.length - 1];
  return firstName.replace(/\./g, "").length > 1 && lastName.replace(/\./g, "").length > 1 ? { firstName, lastName } : undefined;
}

/**
 * Is `email` on the hotel's own domain? Its website's domain when one is on record; otherwise a domain that carries a
 * distinctive word of the hotel's name (the rule that accepts a website). A finder that resolves a company name to
 * some other firm's domain is answering about the wrong company.
 */
export function onHotelDomain(email: string, hotel: Pick<Hotel, "name" | "website" | "presence">): boolean {
  const domain = email.split("@")[1] ?? "";
  if (!domain) return false;
  const known = hotelDomain(hotel);
  if (known) return domain === known || domain.endsWith(`.${known}`) || known.endsWith(`.${domain}`);
  return pickWebsite([{ position: 1, title: "", snippet: "", url: `https://${domain}` }], hotel) !== undefined;
}

export interface FillEmailsResult {
  contacts: Contact[];
  asked: number;
  found: number;
  verified: number;
  /** Set when the finder said stop; the contacts not reached keep what they had and are asked next time. */
  stopped?: string;
}


/**
 * Asks the finder about each contact that has no sendable address and has not been asked before, at most `max`
 * lookups. A verified answer replaces a guess; an unverified one is kept as a labelled lead; "nothing" is recorded
 * too, so nobody is asked about twice.
 */
export async function fillEmails(
  hotel: Hotel,
  contacts: Contact[],
  finder: EmailFinder,
  opts: { max: number; /** Stop asking once this long has passed (an on-demand lookup must answer in time). */ deadlineMs?: number },
): Promise<FillEmailsResult> {
  const out = [...contacts];
  const result: FillEmailsResult = { contacts: out, asked: 0, found: 0, verified: 0 };
  const domain = hotelDomain(hotel);
  const until = opts.deadlineMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + opts.deadlineMs;
  const LATE = Symbol("late");
  for (let i = 0; i < out.length; i++) {
    const contact = out[i];
    if (result.asked >= opts.max) break;
    // Asked once per finder: a person another provider had nothing for is still worth one question to this one.
    if (hasSendableEmail(contact) || contact.emailCheckedBy === finder.name) continue;
    const name = finderName(contact.name);
    if (!name) continue;
    let answer: FoundEmail | null;
    try {
      const left = until - Date.now();
      if (left <= 0) {
        result.stopped = "time ran out";
        break;
      }
      const linkedinUrl = contact.linkedinUrl ?? contact.sources.find((src) => src.kind === "linkedin" && /linkedin\.com\/in\//.test(src.url))?.url;
      const asking = finder.find({ ...name, domain, company: hotel.name, ...(linkedinUrl ? { linkedinUrl } : {}) });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const first = Number.isFinite(left)
        ? await Promise.race([asking, new Promise<typeof LATE>((resolve) => (timer = setTimeout(() => resolve(LATE), left)))])
        : await asking;
      clearTimeout(timer);
      if (first === LATE) {
        // Not recorded as asked: the answer never arrived, so this person is asked again next time.
        asking.catch(() => undefined);
        result.stopped = "time ran out";
        break;
      }
      answer = first;
    } catch (err) {
      if (!(err instanceof EmailFinderStop)) throw err;
      result.stopped = err.message;
      break;
    }
    result.asked++;
    const usable = answer && onHotelDomain(answer.email, hotel) ? answer : null;
    if (!usable) {
      out[i] = { ...contact, emailCheckedBy: finder.name };
      continue;
    }
    result.found++;
    if (usable.verified) result.verified++;
    const sources = [...contact.sources];
    for (const url of usable.seenAt.slice(0, 2)) {
      if (!sources.some((s) => s.url === url)) sources.push({ label: `Address seen here (${finder.name})`, url, kind: "other" });
    }
    out[i] = {
      ...contact,
      email: usable.email,
      emailStatus: usable.verified ? "verified" : "pattern",
      emailCheckedBy: finder.name,
      emailScore: usable.score,
      sources,
    };
  }
  return result;
}
