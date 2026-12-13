import { randomUUID } from "node:crypto";
import type { PipelineEvent, PipelineStage, PipelineView } from "../../../shared/api";
import { PIPELINE_STAGES } from "../../../shared/constants";
import type { Deps } from "./deps";
import { HttpError } from "./http";
import { API_KEYS, HOTEL_ID } from "./keys";
import { NAPPR_WORKSPACE } from "./session";
import { conditional, enqueueWhop, whopActive, whopEventId, whopStateOf, type WhopDelivery } from "./whop";

/**
 * One lead's partnership state, signed-in workspace only (guests have no pipeline). `events` is oldest first, the last
 * MAX_EVENTS kept. `reported` lists the stages already queued for Whop, so each (hotel, stage) is reported once.
 */
export interface PipelineRecord {
  stage: PipelineStage | null;
  events: StoredPipelineEvent[];
  reported: PipelineStage[];
}

export interface StoredPipelineEvent extends Omit<PipelineEvent, "whop"> {
  /** Set on the change that queued the Whop event. */
  whopEventId?: string;
}

const MAX_EVENTS = 200;
const VIEW_EVENTS = 50;
const WRITE_TRIES = 4;

const FUNNEL = PIPELINE_STAGES.filter((s) => s !== "closed_lost");
const rank = (s: PipelineStage | null) => (s === null ? -1 : FUNNEL.indexOf(s as (typeof FUNNEL)[number]));

/** Forward along the funnel (skipping allowed). Losing, reopening and moving back are recorded but never reported. */
export const isForward = (from: PipelineStage | null, to: PipelineStage) =>
  from !== "closed_lost" && to !== "closed_lost" && rank(to) > rank(from);

/** Stages past "contacted" are commercial claims, so the person must confirm them. */
export const needsConfirmation = (to: PipelineStage) => rank(to) > rank("contacted");

const keyOf = (hotelId: string) => API_KEYS.pipeline(NAPPR_WORKSPACE, hotelId);
const empty = (): PipelineRecord => ({ stage: null, events: [], reported: [] });
/** Error class only: storage messages can carry URLs and keys. */
const errorName = (error: unknown) => (error instanceof Error ? error.name : "unknown error");

/**
 * Moves a lead to `to`, by a signed-in member or an approved email being sent. `guard` sees the current stage and
 * returns false to skip (nothing written), or throws to refuse.
 *
 * Order: when the move is reported to Whop, the outbox entry is written first (idempotent), then the stage with a
 * conditional write. A drain sends only what the saved record confirms, so the worst case is "stage saved, event
 * queued". Two concurrent writers: one wins, the other re-reads and its guard decides again.
 */
export async function changeStage(
  deps: Deps,
  hotelId: string,
  to: PipelineStage,
  by: PipelineEvent["by"],
  guard: (stage: PipelineStage | null) => boolean,
): Promise<PipelineRecord | null> {
  const key = keyOf(hotelId);
  const store = conditional(deps.store);
  for (let i = 0; i < WRITE_TRIES; i++) {
    const found = await store.getVersioned<PipelineRecord>(key);
    const record = found ? { ...empty(), ...found.value } : empty();
    if (!guard(record.stage)) return null;
    const secret = deps.config.sessionSecret;
    const report = whopActive(deps) && secret !== undefined && isForward(record.stage, to) && !record.reported.includes(to);
    const eventId = report ? whopEventId(secret, hotelId, to) : undefined;
    if (eventId) await enqueueWhop(deps, hotelId, to, eventId);
    const event: StoredPipelineEvent = { id: randomUUID(), from: record.stage, to, at: deps.now().toISOString(), by, ...(eventId ? { whopEventId: eventId } : {}) };
    const next: PipelineRecord = {
      stage: to,
      events: [...record.events, event].slice(-MAX_EVENTS),
      reported: eventId ? [...record.reported, to] : record.reported,
    };
    const written = found ? await store.setIfVersion(key, next, found.version) : await store.setIfAbsent(key, next);
    if (written) return next;
  }
  throw new HttpError(409, "busy", "Someone else is changing this lead's stage. Reload and try again.");
}

/**
 * "contacted" once an approved email went out, if the lead is not yet past it. Same idempotent path as a member's
 * change. Never throws: the email and its approval stand whatever happens here.
 */
export async function markContactedSafely(deps: Deps, hotelId: string): Promise<void> {
  if (!HOTEL_ID.test(hotelId)) return;
  try {
    await changeStage(deps, hotelId, "contacted", "email_sent", (stage) => stage === null || stage === "qualified");
  } catch (error) {
    // The trace: which lead missed its automatic step. The stage can still be set by hand.
    console.error(`[pipeline] automatic "contacted" not recorded for ${hotelId}: ${errorName(error)}`);
  }
}

/**
 * Takes back the automatic "contacted" when the email behind it was not sent after all ("Not sent yet" or Back to draft
 * after "Mark as sent"), so Whop is not told about a contact that did not happen. Only while that automatic step is
 * still the lead's latest change: a member's own move since then stands. The step is removed from the log and the
 * stage restored. Its Whop event is dropped if no drain has tried it yet; one already sent, or being sent, cannot be
 * taken back, so the stage stays reported (and is never reported twice). Never throws.
 */
export async function unmarkContactedSafely(deps: Deps, hotelId: string): Promise<void> {
  if (!HOTEL_ID.test(hotelId)) return;
  try {
    const key = keyOf(hotelId);
    const store = conditional(deps.store);
    for (let i = 0; i < WRITE_TRIES; i++) {
      const found = await store.getVersioned<PipelineRecord>(key);
      if (!found) return;
      const record = { ...empty(), ...found.value };
      const last = record.events.at(-1);
      if (record.stage !== "contacted" || last?.by !== "email_sent" || last.to !== "contacted") return;
      // Droppable: still queued and never attempted (an attempt may have reached Whop even if it then failed).
      const outboxKey = last.whopEventId ? API_KEYS.whopOutbox(last.whopEventId) : undefined;
      const queued = outboxKey ? await store.getVersioned<WhopDelivery>(outboxKey) : null;
      const now = deps.now().toISOString();
      const droppable =
        queued !== null && (queued.value.status === "dropped" || (queued.value.status === "pending" && queued.value.attempts === 0 && !(queued.value.leaseUntil && queued.value.leaseUntil > now)));
      const next: PipelineRecord = {
        stage: last.from,
        events: record.events.slice(0, -1),
        reported: droppable ? record.reported.filter((s) => s !== "contacted") : record.reported,
      };
      // The stage first: once it no longer says "contacted" as reported, no drain will send the event (whop.ts confirmed).
      if (!(await store.setIfVersion(key, next, found.version))) continue;
      if (outboxKey && queued && droppable && queued.value.status !== "dropped") {
        const dropped: WhopDelivery = { ...queued.value, status: "dropped", doneAt: now };
        if (!(await store.setIfVersion(outboxKey, dropped, queued.version))) {
          console.warn(`[pipeline] the Whop event for ${hotelId}'s undone "contacted" was claimed by a drain first`);
        }
      } else if (outboxKey && !droppable) {
        console.warn(`[pipeline] "contacted" undone for ${hotelId}; its Whop event was already attempted, so it stays reported`);
      }
      return;
    }
    console.error(`[pipeline] automatic "contacted" not undone for ${hotelId}: the record kept changing`);
  } catch (error) {
    console.error(`[pipeline] automatic "contacted" not undone for ${hotelId}: ${errorName(error)}`);
  }
}

/** The member's view of a record: newest first, Whop states only while Whop is on. A state that cannot be read is left out. */
export async function toView(deps: Deps, record: PipelineRecord): Promise<PipelineView> {
  const active = whopActive(deps);
  const events = await Promise.all(
    record.events
      .slice(-VIEW_EVENTS)
      .reverse()
      .map(async ({ whopEventId, ...event }): Promise<PipelineEvent> => {
        if (!active || !whopEventId) return event;
        const whop = await whopStateOf(deps, whopEventId).catch(() => undefined);
        return whop ? { ...event, whop } : event;
      }),
  );
  return { stage: record.stage, events };
}

/** For GET /api/leads/:id (signed-in only). null when the record cannot be read: the detail is served without it. */
export async function pipelineViewOrNull(deps: Deps, hotelId: string): Promise<PipelineView | null> {
  try {
    const record = await deps.store.get<PipelineRecord>(keyOf(hotelId));
    return await toView(deps, record ? { ...empty(), ...record } : empty());
  } catch (error) {
    console.error(`[pipeline] view not available: ${errorName(error)}`);
    return null;
  }
}
