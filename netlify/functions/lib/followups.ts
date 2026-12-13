import { KEYS } from "../../../engine";
import { sheetOpening, shortHotelName } from "../../../engine/outreach/draft";
import type {
  FollowUpKind,
  FollowUpsSummary,
  FollowUpStep,
  FollowUpUpdate,
  FollowUpView,
  LeadRow,
  PipelineStage,
} from "../../../shared/api";
import { TIMEZONE } from "../../../shared/constants";
import type { DaySheetShare, OutreachDraft, SenderProfile } from "../../../shared/types";
import type { Deps } from "./deps";
import { HttpError } from "./http";
import { API_KEYS, HOTEL_ID, type SheetLinkRecord } from "./keys";
import type { PipelineRecord } from "./pipeline";
import { loadHotelReplies } from "./replies";
import { NAPPR_WORKSPACE, type Session } from "./session";
import { shareUrl } from "./sheets";
import { conditional } from "./whop";

/**
 * Follow-ups after a day sheet is shared (signed-in workspace only, like sharing itself):
 *
 *   shared -> 3 days, no reply -> a reminder is written into the approval queue
 *          -> a person approves it and sends it from their own mail, then marks it sent
 *          -> 7 days, no reply -> a last note is written into the queue -> approved, sent: done.
 *
 * Daybook never sends either note. A reply from the hotel, the link being withdrawn or replaced, or the lead moving past
 * Contacted stops the sequence and withdraws any note not yet sent. An email to the hotel marked sent after the share
 * restarts a waiting reminder's clock, so the reminder always comes three days after the last email the hotel got.
 *
 * The waits are kept as due dates in Blobs. A scheduled function (followups-cron) moves every sequence on each hour,
 * and reading a sheet, Today or Runs moves the sequences it shows, so nothing waits for the next tick to be seen and
 * local dev (where schedules do not fire) behaves the same. `advance` is pure: the same steps would run unchanged
 * after each `step.sleep` of a durable workflow.
 */

/** Days of each wait: share to reminder, reminder sent to last note. Minutes when DAYBOOK_FOLLOWUP_DEMO=1. */
export const FOLLOW_UP_WAIT: Record<FollowUpKind, number> = { nudge: 3, final: 7 };
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const WRITE_TRIES = 4;
/** Stages at which a follow-up still makes sense; past them the hotel has answered one way or another. */
const OPEN_STAGES: (PipelineStage | null)[] = [null, "qualified", "contacted"];
/** Step states a stop withdraws: anything not yet sent or decided. */
const UNSENT = new Set<FollowUpStep["state"]>(["waiting", "draft", "approved"]);

export const FOLLOW_UP_TIMER = "Checked every hour by a scheduled function, and whenever a day sheet, Today or Runs is opened";

/** What is stored: the view plus the share it follows and the origin its link is built on. Never sent as is. */
export interface FollowUpRecord extends FollowUpView {
  token: string;
  origin: string;
}

/** What `advance` needs to know about the hotel, read fresh each time. */
export interface FollowUpFacts {
  /** createdAt of every reply the hotel sent from a day sheet. */
  replies: string[];
  /** The hotel's live share token; null once withdrawn. */
  liveToken: string | null;
  stage: PipelineStage | null;
  /** When an outreach email to the hotel was last marked sent. */
  emailSentAt?: string;
}

export type NoteWriter = (kind: FollowUpKind) => { subject: string; body: string };

const keyOf = (hotelId: string) => API_KEYS.followUp(hotelId);
const iso = (ms: number) => new Date(ms).toISOString();
const errorName = (error: unknown) => (error instanceof Error ? error.name : "unknown error");

export function waitMs(demo: boolean, kind: FollowUpKind): number {
  return FOLLOW_UP_WAIT[kind] * (demo ? MINUTE_MS : DAY_MS);
}

/** A new sequence for a sheet shared at `now`: the reminder is due after the first wait, the last note is not yet. */
export function newSequence(args: { hotelId: string; hotelName: string; token: string; origin: string; now: Date; demo: boolean }): FollowUpRecord {
  const { hotelId, hotelName, token, origin, now, demo } = args;
  return {
    hotelId,
    hotelName,
    token,
    origin,
    startedAt: now.toISOString(),
    status: "active",
    demo,
    steps: [
      { kind: "nudge", state: "waiting", dueAt: iso(now.getTime() + waitMs(demo, "nudge")) },
      { kind: "final", state: "waiting" },
    ],
  };
}

function stopped(record: FollowUpRecord, endedBy: NonNullable<FollowUpRecord["endedBy"]>, at: string, extra: Partial<FollowUpRecord> = {}): FollowUpRecord {
  return {
    ...record,
    ...extra,
    status: endedBy === "skipped" || endedBy === "last_sent" ? "done" : "stopped",
    endedBy,
    endedAt: at,
    steps: record.steps.map((s) => (UNSENT.has(s.state) ? { ...s, state: "cancelled", endedAt: at } : s)),
  };
}

/**
 * One sequence moved on to `now`. Pure. Stops come first, so a note is never written for a hotel that already replied.
 * Returns the record unchanged (the same object) when nothing happened.
 */
export function advance(record: FollowUpRecord, facts: FollowUpFacts, now: Date, write: NoteWriter): FollowUpRecord {
  if (record.status !== "active") return record;
  const at = now.toISOString();
  const reply = facts.replies.filter((r) => r >= record.startedAt).sort().at(-1);
  if (reply) return stopped(record, "reply", reply);
  if (facts.liveToken !== record.token) return stopped(record, facts.liveToken ? "link_replaced" : "link_withdrawn", at);
  if (!OPEN_STAGES.includes(facts.stage)) return stopped(record, "stage", at, { endedStage: facts.stage ?? undefined });

  let changed = false;
  const steps = record.steps.map((step) => {
    let next = step;
    // The wait counts from the last email the hotel got: one marked sent after the share restarts it.
    if (next.kind === "nudge" && next.state === "waiting" && next.dueAt && facts.emailSentAt && facts.emailSentAt > record.startedAt) {
      const restart = iso(Date.parse(facts.emailSentAt) + waitMs(record.demo, "nudge"));
      if (restart > next.dueAt) next = { ...next, dueAt: restart };
    }
    if (next.state === "waiting" && next.dueAt && next.dueAt <= at) {
      next = { ...next, state: "draft", draftedAt: at, ...write(next.kind) };
    }
    if (next !== step) changed = true;
    return next;
  });
  return changed ? { ...record, steps } : record;
}

function sharedOn(instant: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, month: "long", day: "numeric" }).format(new Date(instant));
}

function signOff(sender: Pick<SenderProfile, "name" | "title" | "company">): string {
  return [sender.name, [sender.title, sender.company].filter(Boolean).join(", ")].filter(Boolean).join("\n");
}

/**
 * The two notes, from the frozen share: its own facts, the same link, the sender who shared it. Plain template text
 * (no model call), held to the same tone rules as every outreach draft (engine/outreach/draft.ts toneProblem).
 */
export function writeNote(kind: FollowUpKind, share: Pick<DaySheetShare, "sheet" | "sender" | "createdAt">, url: string): { subject: string; body: string } {
  const name = shortHotelName(share.sheet.name);
  if (kind === "nudge") {
    return {
      subject: `Following up: daytime hours at ${name}`.slice(0, 59),
      body: [
        "Hello,",
        `On ${sharedOn(share.createdAt)} I sent a one-page sheet of the daytime hours at ${name}. ${sheetOpening(share.sheet)}`,
        `If some of those hours would suit you, you can mark them at the bottom of the sheet and press Send:\n${url}`,
        `Best,\n${signOff(share.sender)}`,
      ].join("\n\n"),
    };
  }
  return {
    subject: `A last note on daytime hours at ${name}`.slice(0, 59),
    body: [
      "Hello,",
      `This is my last note about the daytime hours sheet for ${name}. The page stays up, and I will not write about it again:\n${url}`,
      "If daytime stays come up later, a reply to this email reaches me.",
      `Best,\n${signOff(share.sender)}`,
    ].join("\n\n"),
  };
}

/** The record as the browser may see it: no token or origin (the link is in the notes themselves). */
export function toView({ token: _token, origin: _origin, ...view }: FollowUpRecord): FollowUpView {
  return view;
}

/** Starts (or restarts) the sequence for a sheet that was just shared. Never throws: the share stands either way. */
export async function startFollowUpsSafely(deps: Deps, args: { hotelId: string; hotelName: string; token: string; origin: string }): Promise<void> {
  if (!HOTEL_ID.test(args.hotelId)) return;
  try {
    await deps.store.set(keyOf(args.hotelId), newSequence({ ...args, now: deps.now(), demo: deps.config.followUpDemo === true }));
  } catch (error) {
    console.error(`[follow-ups] not scheduled for ${args.hotelId}: ${errorName(error)}`);
  }
}

async function factsFor(deps: Deps, hotelId: string): Promise<FollowUpFacts> {
  const [replies, link, pipeline, outreach] = await Promise.all([
    loadHotelReplies(deps, hotelId),
    deps.store.get<SheetLinkRecord>(API_KEYS.sheetLink(hotelId)),
    deps.store.get<PipelineRecord>(API_KEYS.pipeline(NAPPR_WORKSPACE, hotelId)),
    deps.store.get<OutreachDraft>(KEYS.outreach(NAPPR_WORKSPACE, hotelId)),
  ]);
  return {
    replies: replies.map((r) => r.createdAt),
    liveToken: link?.token ?? null,
    stage: pipeline?.stage ?? null,
    ...(outreach?.status === "sent" && outreach.sentAt ? { emailSentAt: outreach.sentAt } : {}),
  };
}

/** Moves one hotel's sequence on and saves it when anything changed. Null when there is none. */
export async function advanceOne(deps: Deps, hotelId: string): Promise<FollowUpRecord | null> {
  if (!HOTEL_ID.test(hotelId)) return null;
  const store = conditional(deps.store);
  for (let i = 0; i < WRITE_TRIES; i++) {
    const found = await store.getVersioned<FollowUpRecord>(keyOf(hotelId));
    if (!found) return null;
    const record = found.value;
    if (record.status !== "active") return record;
    const facts = await factsFor(deps, hotelId);
    // The share is read only when a note is due: it carries the sheet and the sender the note is written from.
    let share: DaySheetShare | null | undefined;
    const due = record.steps.some((s) => s.state === "waiting" && s.dueAt && s.dueAt <= deps.now().toISOString());
    if (due && facts.liveToken === record.token) share = await deps.store.get<DaySheetShare>(API_KEYS.sheet(record.token));
    const next = advance(record, facts, deps.now(), (kind) => {
      if (!share) throw new Error("The shared sheet is gone");
      return writeNote(kind, share, shareUrl(record.origin, record.token));
    });
    if (next === record) return record;
    if (await store.setIfVersion(keyOf(hotelId), next, found.version)) return next;
  }
  return null;
}

/** Every sequence moved on, oldest first. One that cannot be read or moved is left for the next pass. */
export async function advanceAll(deps: Deps): Promise<FollowUpRecord[]> {
  const keys = await deps.store.list(API_KEYS.followUpsPrefix);
  const records = await Promise.all(
    keys.map((key) =>
      advanceOne(deps, key.slice(API_KEYS.followUpsPrefix.length)).catch((error: unknown) => {
        console.error(`[follow-ups] ${key} not advanced: ${errorName(error)}`);
        return null;
      }),
    ),
  );
  return records.filter((r): r is FollowUpRecord => r !== null).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** A hotel's sequence for a signed-in session, moved on first. Null when there is none or it cannot be read. */
export async function followUpViewOrNull(deps: Deps, session: Session, hotelId: string): Promise<FollowUpView | null> {
  if (!session.signedIn) return null;
  try {
    const record = await advanceOne(deps, hotelId);
    return record ? toView(record) : null;
  } catch (error) {
    console.error(`[follow-ups] view not available: ${errorName(error)}`);
    return null;
  }
}

/** The note waiting for approval in a sequence, if any. */
export function draftWaiting(record: Pick<FollowUpView, "status" | "steps">): FollowUpKind | undefined {
  return record.status === "active" ? record.steps.find((s) => s.state === "draft")?.kind : undefined;
}

/** Marks rows whose follow-up note waits for approval. Signed-in sessions only; guests get rows unchanged. */
export async function withFollowUpDrafts(deps: Deps, session: Session, rows: LeadRow[]): Promise<LeadRow[]> {
  if (!session.signedIn) return rows;
  const records = await advanceAll(deps).catch(() => []);
  const waiting = new Map(records.flatMap((r) => (draftWaiting(r) ? [[r.hotelId, draftWaiting(r)!] as const] : [])));
  return rows.map((row) => (waiting.has(row.id) ? { ...row, followUpDraft: waiting.get(row.id) } : row));
}

/** Counts for Runs, and the next note due. */
export function summarize(records: FollowUpRecord[], demo: boolean): FollowUpsSummary {
  const active = records.filter((r) => r.status === "active");
  const upcoming = active
    .flatMap((r) => r.steps.filter((s) => s.state === "waiting" && s.dueAt).map((s) => ({ hotelId: r.hotelId, hotelName: r.hotelName, kind: s.kind, at: s.dueAt! })))
    .sort((a, b) => a.at.localeCompare(b.at));
  return {
    active: active.length,
    drafts: active.filter((r) => draftWaiting(r)).length,
    stopped: records.filter((r) => r.status === "stopped").length,
    done: records.filter((r) => r.status === "done").length,
    ...(upcoming[0] ? { next: upcoming[0] } : {}),
    timer: FOLLOW_UP_TIMER,
    demo,
  };
}

const conflict = (message: string) => new HttpError(409, "invalid_transition", message);

/**
 * A person's decision on a note. Approving never sends anything: the person sends it from their own mail and marks
 * it sent. Editing approved text withdraws the approval, as with outreach drafts. Sending the reminder starts the
 * last note's wait; sending the last note, or skipping either, ends the sequence.
 */
export function applyUpdate(record: FollowUpRecord, update: FollowUpUpdate, now: Date): FollowUpRecord {
  const at = now.toISOString();
  const index = record.steps.findIndex((s) => s.kind === update.kind);
  const step = record.steps[index];
  if (!step) throw conflict("This sequence has no such note.");
  const undoLast = record.status === "done" && record.endedBy === "last_sent" && step.kind === "final" && step.state === "sent" && update.status === "approved";
  if (record.status !== "active" && !undoLast) throw conflict("This follow-up has ended.");
  if (step.state === "waiting" || step.state === "cancelled" || step.state === "skipped") throw conflict(`This note is ${step.state === "waiting" ? "not written yet" : step.state}.`);

  const edits: Partial<FollowUpStep> = {};
  if (update.subject !== undefined && update.subject !== step.subject) edits.subject = update.subject;
  if (update.body !== undefined && update.body !== step.body) edits.body = update.body;
  const edited = Object.keys(edits).length > 0;
  if (edited && step.state === "sent") throw conflict("A sent note cannot be edited.");
  const to = update.status ?? (edited && step.state === "approved" ? "draft" : step.state);
  const allowed: Record<string, string[]> = { draft: ["approved", "skipped"], approved: ["sent", "skipped", "draft"], sent: ["approved"] };
  if (to !== step.state && !allowed[step.state]?.includes(to)) throw conflict(`A note cannot go from ${step.state} to ${to}.`);

  const next: FollowUpStep = { ...step, ...edits, state: to };
  const steps = record.steps.map((s, i) => (i === index ? next : s));
  if (to === step.state) return { ...record, steps };
  if (to === "approved") {
    delete next.sentAt;
    if (step.state !== "sent") next.approvedAt = at;
  } else if (to === "draft") {
    delete next.approvedAt;
  } else if (to === "sent") {
    next.sentAt = at;
  }

  if (to === "skipped") return stopped({ ...record, steps: steps.map((s, i) => (i === index ? { ...next, endedAt: at } : s)) }, "skipped", at);
  if (to === "sent" && step.kind === "final") return { ...record, steps, status: "done", endedBy: "last_sent", endedAt: at };
  const later = steps[index + 1];
  if (to === "sent" && later?.state === "waiting") {
    steps[index + 1] = { ...later, dueAt: iso(now.getTime() + waitMs(record.demo, later.kind)) };
  }
  if (step.state === "sent" && to === "approved") {
    // Undoing "Mark as sent": the next note's wait had started from it, so it is taken back while nothing is written.
    if (later && later.state !== "waiting") throw conflict("The next note is already written; skip it instead.");
    if (later) steps[index + 1] = { kind: later.kind, state: "waiting" };
    if (undoLast) {
      const { endedBy: _b, endedAt: _a, ...rest } = record;
      return { ...rest, steps, status: "active" };
    }
  }
  return { ...record, steps };
}

/** Applies a person's update with a conditional write. 404 when the hotel has no sequence. */
export async function updateFollowUp(deps: Deps, hotelId: string, update: FollowUpUpdate): Promise<FollowUpView> {
  const store = conditional(deps.store);
  for (let i = 0; i < WRITE_TRIES; i++) {
    // Moved on first, so a decision is made on the record as it stands now (a reply may have stopped it).
    await advanceOne(deps, hotelId);
    const found = HOTEL_ID.test(hotelId) ? await store.getVersioned<FollowUpRecord>(keyOf(hotelId)) : null;
    if (!found) throw new HttpError(404, "not_found", "This hotel has no follow-ups. Share its day sheet to start them.");
    const next = applyUpdate(found.value, update, deps.now());
    if (await store.setIfVersion(keyOf(hotelId), next, found.version)) return toView(next);
  }
  throw new HttpError(409, "busy", "The follow-up changed at the same moment. Reload and try again.");
}
