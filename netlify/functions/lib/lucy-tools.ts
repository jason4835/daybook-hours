/**
 * Lucy's tools over Daybook's own data, built from the functions the API's endpoints already use: the Leads API's rows
 * and supplier shaping, the clock, the enrich lookup, the hand-made draft's contact, sender and day sheet. A tools
 * object serves one request and one session.
 */
import { randomUUID } from "node:crypto";
import { buildClock, hotelHours, KEYS, templateOutreach, type FindLeadsArgs, type LucyTools } from "../../../engine";
import { stretchText } from "../../../engine/clock";
import { buildDaySheet } from "../../../engine/sheet";
import type { HoursAnswer, LucyRoutine } from "../../../shared/lucy";
import { brushCounts, hoursParam, type HourRange } from "../../../shared/hours";
import type { OutreachDraft } from "../../../shared/types";
import { fillsHours } from "../../../engine/clock";
import { setIfAbsent } from "../../../engine/store";
import { releaseSlot, takeSlot } from "./counters";
import { loadDataset, loadOutreach, loadPublicView, loadSender, loadView, maskedName, type View } from "./data";
import type { Deps } from "./deps";
import { enrichLead, GUEST_LIMIT_MESSAGE } from "./enrich";
import { HttpError } from "./http";
import { API_KEYS, HOTEL_ID } from "./keys";
import { loadAllReplies, withRepliedHours } from "./replies";
import { primaryContact, toRow } from "./rows";
import type { Session } from "./session";
import { shapeSuppliers, suppliersVisible } from "./suppliers";

/** Market scans that read pages live, all guests together, per UTC day. Signed-in sessions are not counted. */
export const GUEST_LIVE_SCANS_PER_DAY = 10;
/** Live market scans run by guests on one UTC day: `{ count }`. */
export const guestScanUsageKey = (utcDate: string) => `usage/lucy-scans/${utcDate}`;

export const GUEST_ROUTINE_REASON =
  "Routines are kept for signed-in sessions only. Sign in under Settings and ask me again to save one.";
const SEARCH_DOWN_REASON = "The decision-maker search couldn’t run right now (its allowance is used up or it timed out).";

const utcDay = (now: Date) => now.toISOString().slice(0, 10);

export interface LucyToolsPlus extends LucyTools {
  /** Best-ranked New York leads with no outreach record in this workspace. */
  leadsWithoutDraft(): Promise<string[]>;
}

/** `_origin`, the site's origin, is unused since drafts stopped carrying the day sheet's share link. */
export function lucyTools(deps: Deps, session: Session, _origin: string | null): LucyToolsPlus {
  let viewMemo: Promise<View> | null = null;
  const view = () => (viewMemo ??= loadView(deps, session));

  async function withoutDraftIds(): Promise<string[]> {
    const [v, outreach] = await Promise.all([view(), loadOutreach(deps, session.workspace)]);
    return v.leads.filter((lead) => !outreach[lead.id]).map((lead) => lead.id);
  }

  return {
    signedIn: session.signedIn,
    store: deps.store,
    now: () => deps.now(),
    stringClient: (credits) => deps.stringClient(credits),

    // Guests share a daily allowance of live scans, like the lookup allowance in enrich.ts: taken with a
    // compare-and-set before the scan starts, so parallel scans cannot all take the last one. A scan that cannot be
    // counted (too many at once) reads saved pages only. The day is fixed at the reservation, so a release just after
    // midnight gives the slot back to the day it was taken from.
    liveScans: session.signedIn
      ? undefined
      : (() => {
          let key: string | null = null;
          return {
            async reserve() {
              key = guestScanUsageKey(utcDay(deps.now()));
              return (await takeSlot(deps.store, key, GUEST_LIVE_SCANS_PER_DAY)) === "taken";
            },
            async release() {
              if (key) await releaseSlot(deps.store, key);
            },
          };
        })(),

    async findLeads(args: FindLeadsArgs) {
      const [v, outreach] = await Promise.all([view(), loadOutreach(deps, session.workspace)]);
      // Exactly the Leads API's rows: same view, same supplier shaping, same replied hours.
      const rows = await withRepliedHours(
        deps,
        session,
        shapeSuppliers(v.leads.map((lead) => toRow(lead, outreach[lead.id])), suppliersVisible(deps, v.mode)),
      );
      const matching = rows.filter(
        (row) =>
          (args.segment === "any" || row.segment === args.segment) &&
          (!args.hours || (row.hours !== undefined && fillsHours(row.hours, args.hours))) &&
          (!args.withoutDraft || row.outreachStatus === "none"),
      );
      const kept = matching.slice(0, args.limit);
      // The Leads screen's own parameters (src/lib/filters.ts): segment, status, hours.
      const query = new URLSearchParams();
      if (args.segment !== "any") query.set("segment", args.segment);
      if (args.withoutDraft) query.set("status", "none");
      if (args.hours) query.set("hours", hoursParam(args.hours));
      const qs = query.toString();
      return {
        result: {
          kind: "leads" as const,
          rows: kept,
          matched: matching.length,
          leadsQuery: qs ? `?${qs}` : "",
          source: "dataset" as const,
          readOn: v.freshness.snapshotDate,
        },
        ids: kept.map((row) => row.id),
      };
    },

    async crawlSnapshot() {
      // The public dataset (never the private inventory), the same for every session.
      return (await loadDataset(deps)).dataset.snapshot;
    },

    async marketHours(hours?: HourRange) {
      const v = await view();
      // The clock API's findings (netlify/functions/clock.ts) over the same view.
      const clock = buildClock(v.hotels, v.mode, v.radar.generatedAt);
      let findings: HoursAnswer[] = clock.findings;
      if (hours) {
        const counted = v.hotels.map(hotelHours).filter((h) => (h.market | h.nappr) !== 0);
        const counts = brushCounts(counted, hours);
        const stretch = { fromHour: hours.fromHour, toHour: hours.toHour, market: counts.market, nappr: counts.nappr };
        // The reader chose these hours, so the count is for the stretch and says so.
        const brushed: HoursAnswer = {
          zone: "all",
          zoneLabel: clock.all.label,
          ...stretch,
          text: stretchText("all", stretch, v.mode),
        };
        const overlapping = clock.findings.filter((f) => f.fromHour < hours.toHour && hours.fromHour < f.toHour);
        findings = [brushed, ...overlapping];
      }
      return { findings, readOn: v.freshness.snapshotDate };
    },

    async lookupDecisionMakers(leadId, onCall) {
      // Fresh each time: an earlier lookup in the same step changes contacts and scores.
      const before = await loadView(deps, session);
      const lead = before.leads.find((l) => l.id === leadId);
      if (!lead) return { ok: false, leadId, reason: "That hotel is no longer in the dataset.", stop: false };
      const name = lead.hotel.name;
      try {
        const { found, contacts } = await enrichLead(deps, session, before, lead, { onStringCall: onCall });
        const top = contacts[0];
        return { ok: true, leadId, name, found: found.length, ...(top ? { top: { name: session.signedIn ? top.name : maskedName(top.name), title: top.title } } : {}) };
      } catch (error) {
        if (error instanceof HttpError && error.code === "guest_limit") return { ok: false, leadId, name, reason: GUEST_LIMIT_MESSAGE, stop: true };
        if (!(error instanceof HttpError)) console.error("Lucy lookup failed:", error instanceof Error ? error.message : String(error));
        return { ok: false, leadId, name, reason: SEARCH_DOWN_REASON, stop: true };
      }
    },

    async prepareDrafts(ids, { max, deadlineMs }) {
      const started = Date.now();
      const [v, sender, { dataset }] = await Promise.all([view(), loadSender(deps, session.workspace), loadDataset(deps)]);
      // A draft goes to the hotel, so it is written from public listings only (as lead-draft.ts): a hotel known only
      // from Nappr's private inventory gets none, and no private window or status reaches the text.
      const pub = v.mode === "private" ? await loadPublicView(deps, session) : v;
      const visible = suppliersVisible(deps, pub.mode);
      const byId = new Map(pub.leads.map((lead) => [lead.id, lead]));
      const publicHotels = new Map(dataset.snapshot.hotels.map((h) => [h.id, h]));
      const batch = { prepared: [] as { leadId: string; name: string; subject: string }[], alreadyHad: 0, consumed: 0 };
      for (const id of ids) {
        if (batch.prepared.length >= max || Date.now() - started > deadlineMs) break;
        batch.consumed += 1;
        const found = byId.get(id);
        if (!found) continue;
        const key = KEYS.outreach(session.workspace, id);
        // Never overwrite an outreach record of any status: a person's edits and approvals win.
        if (await deps.store.get<OutreachDraft>(key)) {
          batch.alreadyHad += 1;
          continue;
        }
        // As lead-draft.ts: the shaped lead, its primary contact, the sender profile and the public day sheet's facts.
        // No share link: a person adds it in the editor if they want it.
        const lead = shapeSuppliers(found, visible);
        const contact = primaryContact(lead) ?? null;
        const hotel = HOTEL_ID.test(id) ? publicHotels.get(id) : undefined;
        const sheet = hotel
          ? buildDaySheet(hotel, dataset.snapshot.hotels, { listings: dataset.snapshot.listings, sources: dataset.snapshot.sources })
          : null;
        const draft: OutreachDraft = {
          ...templateOutreach(lead, contact, sender, sheet ? { sheet } : {}),
          createdAt: deps.now().toISOString(),
        };
        // Only if still absent: a person may have written or approved this draft, or an overlapping unit prepared
        // it, while this one was being built. A refused write counts as one the hotel already had.
        if (!(await setIfAbsent(deps.store, key, draft))) {
          batch.alreadyHad += 1;
          continue;
        }
        batch.prepared.push({ leadId: id, name: lead.hotel.name, subject: draft.subject });
      }
      return batch;
    },

    async countWithoutDraft() {
      return (await withoutDraftIds()).length;
    },

    leadsWithoutDraft: withoutDraftIds,

    async saveRoutine({ action, count, request }) {
      if (!session.signedIn) return { saved: false, reason: GUEST_ROUTINE_REASON };
      const routine: LucyRoutine = { id: randomUUID(), action, count, request, createdAt: deps.now().toISOString() };
      const existing = (await deps.store.get<LucyRoutine[]>(API_KEYS.lucyRoutines)) ?? [];
      // One routine per action: a new one replaces the old.
      const routines = [...existing.filter((r) => r.action !== action), routine];
      await deps.store.set(API_KEYS.lucyRoutines, routines);
      return { saved: true, routine, routines, ...(deps.config.dailyCrawlPaused ? { paused: true } : {}) };
    },

    async pipelineStatus() {
      const [v, outreach] = await Promise.all([view(), loadOutreach(deps, session.workspace)]);
      const records = Object.values(outreach);
      const by = (status: OutreachDraft["status"]) => records.filter((r) => r.status === status).length;
      // Replies are partner conversations: signed-in sessions only (lib/replies.ts).
      const replies = session.signedIn ? (await loadAllReplies(deps)).length : 0;
      return {
        drafts: by("draft"),
        approved: by("approved"),
        sent: by("sent"),
        skipped: by("skipped"),
        replies,
        withoutDraft: v.leads.filter((lead) => !outreach[lead.id]).length,
      };
    },
  };
}
