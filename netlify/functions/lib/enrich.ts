/**
 * The decision-maker lookup behind POST /api/leads/:id/enrich and Lucy's `find_decision_makers`: one function, so the
 * guest daily limit, the String credit budget, the deadline and the merge with known contacts are the same for both.
 */
import { KEYS, lookupContacts } from "../../../engine";
import { fillEmails } from "../../../engine/contacts/finder";
import { MAX_CONTACTS } from "../../../engine/contacts/find";
import { ROLE_ORDER } from "../../../engine/score/score";
import type { Contact, Lead, StringCall } from "../../../shared/types";
import { takeSlot } from "./counters";
import type { View } from "./data";
import type { Deps } from "./deps";
import { HttpError } from "./http";
import { API_KEYS } from "./keys";
import type { Session } from "./session";

/** Two or three searches plus a contact-page fetch, with room for String's keyless pricing. */
export const ENRICH_CREDITS = 30;
/** Well inside a synchronous function's time limit: answer with what was found by then. */
export const ENRICH_DEADLINE_MS = 20_000;
/** Lookups all guests together may run per UTC day; each spends paid search credits. Signed-in sessions: unlimited. */
export const GUEST_ENRICH_PER_DAY = 25;

/**
 * New and known contacts by id: a re-found person takes the new data, people not re-found this time stay (a search
 * that misses someone is not evidence they left). Ordered like the engine (role, then confidence), then capped.
 */
export function mergeContacts(found: Contact[], known: Contact[]): Contact[] {
  const byId = new Map<string, Contact>();
  for (const contact of found) byId.set(contact.id, contact);
  for (const contact of known) if (!byId.has(contact.id)) byId.set(contact.id, contact);
  const rank = (c: Contact) => {
    const at = ROLE_ORDER.indexOf(c.role);
    return at < 0 ? ROLE_ORDER.length : at;
  };
  return [...byId.values()]
    .sort((a, b) => rank(a) - rank(b) || b.confidence - a.confidence)
    .slice(0, MAX_CONTACTS);
}

export const GUEST_LIMIT_MESSAGE = "Today’s public lookups are used up. Sign in under Settings, or try again tomorrow.";
export const UNAVAILABLE_MESSAGE =
  "The decision-maker search could not run right now (the search allowance is used up or it timed out). Nothing was changed; try again later.";

const unavailable = () => new HttpError(503, "lookup_unavailable", UNAVAILABLE_MESSAGE);

/**
 * Counts a guest lookup as it starts, or refuses it once today's guest allowance is spent. A compare-and-set
 * (lib/counters.ts), so guests firing lookups in parallel cannot all take the last one: each costs paid search credits.
 */
async function spendGuestLookup(deps: Deps): Promise<void> {
  const taken = await takeSlot(deps.store, API_KEYS.enrichUsage(deps.now().toISOString().slice(0, 10)), GUEST_ENRICH_PER_DAY);
  if (taken === "full") throw new HttpError(429, "guest_limit", GUEST_LIMIT_MESSAGE);
  // Too many lookups at once to count this one: refused like a search that could not run.
  if (taken === "busy") throw unavailable();
}

/** Email-finder lookups one on-demand lookup may make, and how long it may spend on them. */
const FINDER_LOOKUPS = 3;
const FINDER_DEADLINE_MS = 5_000;

/**
 * Looks up decision-makers for `lead` (found in `before`, the session's view) and stores the merged list (a guest's
 * own finds only, for a guest). Throws
 * `HttpError` 429 `guest_limit` when today's guest allowance is spent and 503 `lookup_unavailable` when nothing was
 * learned (budget spent, timed out or failed); in both cases nothing is overwritten.
 */
export async function enrichLead(
  deps: Deps,
  session: Session,
  before: View,
  lead: Lead,
  opts: { onStringCall?: (call: StringCall) => void } = {},
): Promise<{ found: Contact[]; contacts: Contact[] }> {
  // Everyone already known for this hotel: stored by an earlier lookup, or in the dataset's lead.
  // A guest's lookup is kept under its own workspace (lib/data.ts shows it to that guest alone).
  const key = session.signedIn ? KEYS.contacts(lead.id) : KEYS.guestContacts(session.workspace, lead.id);
  const [shared, own] = await Promise.all([
    deps.store.get<Contact[]>(KEYS.contacts(lead.id)),
    session.signedIn ? null : deps.store.get<Contact[]>(key),
  ]);
  const stored = mergeContacts(own ?? [], shared ?? []);
  const inDataset = before.dataset.leads.find((l) => l.id === lead.id)?.contacts ?? [];
  const known = mergeContacts(stored, inDataset);
  if (!session.signedIn) await spendGuestLookup(deps);
  const string = deps.stringClient(ENRICH_CREDITS);
  const off = opts.onStringCall && typeof string.onCall === "function" ? string.onCall(opts.onStringCall) : () => {};
  const lookup = await lookupContacts(lead.hotel, {
    string,
    llm: deps.llm(session.signedIn ? "member" : "guest"),
    maxQueries: 3,
    deadlineMs: ENRICH_DEADLINE_MS,
    onFallback: (reason) => console.warn(`Contacts for ${lead.id} were read with rules: ${reason.slice(0, 300)}`),
  })
    .catch((error: unknown) => {
      // A failed search (network, String outage) is the same as one that could not run: nothing learned.
      console.error("Contact lookup failed:", error instanceof Error ? error.message : String(error));
      return null;
    })
    .finally(off);
  const found = lookup?.contacts ?? [];

  if (!lookup || (found.length === 0 && lookup.answered === 0)) {
    // Budget spent, timed out or failed: nothing was learned, so nothing may be overwritten.
    throw unavailable();
  }
  let merged = mergeContacts(found, known);
  // An empty result never replaces a non-empty list. With no one known, storing [] records that the search ran.
  let store = found.length > 0 || known.length === 0;
  if (!store) merged = known;
  // Business emails from the email finder, for signed-in sessions only (each lookup can cost a provider credit) and
  // only for people not asked about before. A finder failure never loses the people just found.
  const finder = session.signedIn ? deps.emailFinder() : null;
  if (finder && merged.length > 0) {
    try {
      const filled = await fillEmails(lead.hotel, merged, finder, { max: FINDER_LOOKUPS, deadlineMs: FINDER_DEADLINE_MS });
      if (filled.asked > 0) {
        merged = filled.contacts;
        store = true;
      }
    } catch (error) {
      console.error("Email finder failed:", error instanceof Error ? error.message : String(error));
    }
  }
  // Stored contacts change every visitor's leads and scores, so only a signed-in lookup is stored for everyone.
  if (store && session.signedIn) await deps.store.set(key, merged);
  else if (store) {
    // A guest keeps only what its own lookups found (lib/data.ts merges the shared list in on read), dated for the
    // daily prune (cron-daily.ts). The date goes first, so the contacts are never stored without one.
    await deps.store.set(KEYS.guestLookup(session.workspace), deps.now().toISOString());
    await deps.store.set(key, mergeContacts(found, own ?? []));
  }
  return { found, contacts: merged };
}
