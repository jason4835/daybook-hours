import { useEffect, useState } from "react";
import { toast } from "sonner";
import { BadgeCheck, Copy, Mail, RefreshCw, UserSearch } from "lucide-react";
import type { LeadDetail } from "@shared/api";
import type { Contact, ContactRole, EmailStatus } from "@shared/types";
import { ApiError } from "@/api/client";
import { errorMessage, useEnrich, useSession } from "@/api/hooks";
import { cn } from "@/lib/format";
import { formatWhenNY } from "@/lib/time";
import { Badge, Button, EmptyState, ExternalLink, IconButton, LinkedInGlyph, Block, BlockHeader, Tip } from "./ui";

const ROLE_LABEL: Record<ContactRole, string> = {
  gm: "General Manager",
  dos: "Director of Sales",
  dorm: "Director of Revenue",
  owner: "Owner",
  hotel_manager: "Hotel Manager",
  other: "Other",
};

const EMAIL_STATUS: Record<EmailStatus, { label: string; tone: "good" | "sky" | "warn" | "neutral"; hint: string }> = {
  verified: { label: "Verified", tone: "good", hint: "Confirmed by an enrichment provider." },
  published: { label: "Published", tone: "sky", hint: "Found on the hotel’s own website." },
  pattern: { label: "Inferred address", tone: "warn", hint: "Built from the hotel’s email format (first.last@ the hotel’s domain), not confirmed. Check before sending." },
  none: { label: "No email", tone: "neutral", hint: "No business email found." },
};

/** String Search result links are opaque redirect URLs; show what they are rather than the raw address. */
export const SEARCH_LINK_PREFIX = "https://request.usestring.ai/v1/search/link/";
export function contactSourceLabel(s: { url: string; label: string }): string {
  return s.url.startsWith(SEARCH_LINK_PREFIX) && (!s.label || s.label === s.url || s.label.startsWith(SEARCH_LINK_PREFIX) || /^https?:\/\//.test(s.label))
    ? "Search result"
    : s.label;
}

export type LookupState = "not_looked_up" | "nobody_found" | "could_not_look" | "found";

/** The three states a reader must be able to tell apart, plus "found". A failed lookup wins over older results. */
export function lookupState(contactsCount: number, searched: boolean, failed: boolean): LookupState {
  if (failed) return "could_not_look";
  if (contactsCount > 0) return "found";
  return searched ? "nobody_found" : "not_looked_up";
}

const PROGRESS = ["Searching LinkedIn results with String Search…", "Reading the hotel’s contact and about pages…", "Matching names to the hotel and checking titles…", "Looking for a business email…"];

function Confidence({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const label = value >= 0.75 ? "High" : value >= 0.5 ? "Medium" : "Low";
  return (
    <span className="text-[12px] text-muted" aria-label={`Match confidence ${label}, ${pct}%`}>
      {label} confidence
    </span>
  );
}

/** A guest is shown a name and title only: the server leaves out email and LinkedIn (lib/data.ts maskStaff). */
const HIDDEN_EMAIL = { label: "Email shown after sign-in", tone: "neutral", hint: "Email addresses are shown only after you sign in." } as const;
/** No email-finder provider on this deployment: nothing looked for an address, so none was "not found". */
const NO_FINDER = { label: "No email", tone: "neutral", hint: "Email lookup is not set up on this site." } as const;

/**
 * The email badge for a contact. Hidden is not missing: a guest's "none" means the address was left out, not that
 * there isn't one. `finderOff` is the session saying no email finder is configured (SessionInfo.emailFinder false).
 */
export function emailBadge(c: Pick<Contact, "email" | "emailStatus">, guest: boolean, finderOff: boolean) {
  if (guest && !c.email) return HIDDEN_EMAIL;
  if (c.emailStatus === "none" && finderOff) return NO_FINDER;
  return EMAIL_STATUS[c.emailStatus];
}

function ContactCard({ c, primary, guest, finderOff }: { c: Contact; primary: boolean; guest: boolean; finderOff: boolean }) {
  const es = emailBadge(c, guest, finderOff);
  const copy = async () => {
    if (!c.email) return;
    try {
      await navigator.clipboard.writeText(c.email);
      toast.success("Email copied");
    } catch {
      toast.error("Couldn’t copy the email.");
    }
  };
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-medium text-ink">{c.name}</span>
            {primary ? <span className="text-[12px] text-muted">primary contact</span> : null}
          </div>
          <div className="text-[13px] text-ink-2">{c.title}</div>
          {roleRepeatsTitle(ROLE_LABEL[c.role], c.title) ? null : <div className="text-[12px] text-muted">{ROLE_LABEL[c.role]}</div>}
        </div>
        <Confidence value={c.confidence} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
        {c.email ? (
          <span className="inline-flex items-center gap-2">
            <Mail className="size-3.5 text-muted" aria-hidden />
            <a href={`mailto:${c.email}`} className="link tnum">
              {c.email}
            </a>
            <IconButton
              label={`Copy ${c.email}`}
              size="sm"
              // Looks 24 px; the invisible ::after widens the hit area to 44 px without moving anything.
              className="relative size-6 after:absolute after:-inset-2.5 after:content-['']"
              onClick={copy}
            >
              <Copy className="size-3.5" aria-hidden />
            </IconButton>
          </span>
        ) : null}
        <Tip content={es.hint}>
          <span tabIndex={0}>
            <Badge tone={es.tone}>
              {c.emailStatus === "verified" ? <BadgeCheck className="size-3" aria-hidden /> : null}
              {es.label}
            </Badge>
          </span>
        </Tip>
        {c.linkedinUrl ? (
          <a href={c.linkedinUrl} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1">
            <LinkedInGlyph className="text-[#0a66c2]" /> LinkedIn<span className="sr-only"> profile (opens in a new tab)</span>
          </a>
        ) : (
          <span className="text-[12px] text-muted">{guest ? "LinkedIn shown after sign-in" : "No LinkedIn profile found"}</span>
        )}
      </div>
      {c.sources.length ? (
        <div className="mt-2 flex flex-wrap gap-x-3 text-[12px] text-muted">
          <span>Sources:</span>
          {c.sources.map((s, i) => (
            <ExternalLink key={i} href={s.url} title={s.url.startsWith(SEARCH_LINK_PREFIX) ? "A String Search result page for this person" : undefined}>
              {contactSourceLabel(s)}
            </ExternalLink>
          ))}
          <span>found {formatWhenNY(c.foundAt)}</span>
        </div>
      ) : null}
    </li>
  );
}

/** True when the role label adds nothing to the title shown above it ("General Manager" under "General Manager"). */
export function roleRepeatsTitle(role: string, title: string): boolean {
  const norm = (v: string) => v.toLowerCase().replace(/&/g, "and").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
  const r = norm(role);
  const t = norm(title);
  return r.length > 0 && (t.includes(r) || r.includes(t));
}

export function Contacts({ detail }: { detail: LeadDetail }) {
  const enrich = useEnrich(detail.lead.id);
  const session = useSession().data;
  const guest = session?.signedIn === false;
  // Only an explicit false: a server that does not say is treated as before.
  const finderOff = session?.emailFinder === false;
  const progress = finderOff ? PROGRESS.slice(0, -1) : PROGRESS;
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!enrich.isPending) return;
    setStep(0);
    const t = window.setInterval(() => setStep((s) => Math.min(s + 1, progress.length - 1)), 5000);
    return () => window.clearInterval(t);
  }, [enrich.isPending, progress.length]);

  const run = () =>
    enrich.mutate(undefined, {
      onSuccess: (d) => {
        const n = d.lead.contacts.length;
        if (n) toast.success(`Found ${n} decision-maker${n === 1 ? "" : "s"}`);
        else toast("No decision-maker found", { description: "Nothing on public pages passed the checks. Try again after the next crawl." });
      },
    });

  const contacts = detail.lead.contacts;
  const failed = enrich.isError && !enrich.isPending;
  const unavailable = enrich.error instanceof ApiError && enrich.error.code === "lookup_unavailable";
  const state = lookupState(contacts.length, detail.contactsSearched, failed);
  const failure = failed ? (
    // A callout box on the page (like the quality-bar warning), not a tinted strip across a card that is gone.
    <div role="alert" className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border border-[#f6d9ad] bg-warn-wash px-3 py-3 text-[13px]">
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-warn">{unavailable ? "Couldn’t look this time" : "The search didn’t finish"}</p>
        <p className="mt-0.5 text-ink-2">{errorMessage(enrich.error)}</p>
        {contacts.length ? <p className="mt-0.5 text-muted">The people below are from the last search that worked.</p> : null}
      </div>
      <Button size="sm" onClick={run}>
        <RefreshCw className="size-3.5" aria-hidden /> Try again
      </Button>
    </div>
  ) : null;
  return (
    <Block aria-labelledby="dm-h">
      <BlockHeader
        id="dm-h"
        title="Decision-makers"
        actions={
          contacts.length ? (
            <Button size="sm" variant="ghost" onClick={run} loading={enrich.isPending}>
              <UserSearch className="size-4" aria-hidden /> Search again
            </Button>
          ) : null
        }
      />
      {enrich.isPending ? (
        <div className="py-1" role="status" aria-live="polite">
          <div className="h-1 overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-sky transition-[width] duration-[4500ms] ease-out" style={{ width: `${((step + 1) / progress.length) * 92}%` }} />
          </div>
          <p className="mt-2 text-[13px] text-ink-2">{progress[step]}</p>
          <p className="text-[12px] text-muted">Usually under a minute. Only public business pages are read.</p>
        </div>
      ) : contacts.length ? (
        <>
          {failure}
          <ul className="divide-y divide-line">
            {contacts.map((c) => (
              <ContactCard key={c.id} c={c} primary={contacts.length > 1 && c.id === detail.lead.primaryContactId} guest={guest} finderOff={finderOff} />
            ))}
          </ul>
        </>
      ) : state === "could_not_look" ? (
        failure
      ) : (
        <EmptyState
          compact
          icon={<UserSearch className="size-5" />}
          title={state === "nobody_found" ? "Looked up: nobody named on public pages" : "Not looked up yet"}
          action={
            <Button variant={state === "nobody_found" ? "secondary" : "primary"} onClick={run}>
              <UserSearch className="size-4" aria-hidden /> {state === "nobody_found" ? "Search again" : "Find decision-makers"}
            </Button>
          }
        >
          {state === "nobody_found"
            ? "The search ran, but public results didn’t name a General Manager, Director of Sales or Revenue for this hotel. Daybook never guesses a person."
            : "Searches public LinkedIn results and the hotel’s own site for the General Manager, Director of Sales and Director of Revenue."}
        </EmptyState>
      )}
    </Block>
  );
}
