// Whop conversion events: `client.events.create` (POST /events) in @whop/sdk 2.8.1, typed by `Whop.CreateEventsRequest`.
//
// Off unless WHOP_API_KEY, WHOP_COMPANY_ID and a session secret are all set (lib/deps.ts readWhopConfig). Off means
// nothing is queued, read or sent.
//
// Exactly once per (hotel, stage):
// - The event id is an HMAC of (hotel id, stage), so the same step always has the same id. It is the outbox key here
//   (created with setIfAbsent: a second enqueue is a no-op), and Whop gets it as `event_id` (documented as its
//   deduplication id) and as the Idempotency-Key header.
// - The pipeline record keeps the stages already queued (`reported`), so moving a lead back and forward again queues
//   nothing, even after the outbox entry was pruned.
// - Drains claim an entry with a conditional write and a lease before sending, so two drains never send one entry.
//
// Order: the outbox entry is written before the stage, and a drain sends an entry only once the lead's pipeline
// record confirms the stage was saved. The worst case is "stage saved, event queued for the next drain"; an entry whose
// stage write failed is never sent and is dropped after a day.
//
// Privacy: `whopRequest` alone builds the body, from an allowlist: the company id, the event name, the event id, a
// fixed action source, and a keyed hash of the hotel id. No hotel name, contact, price or draft text. Whop's error
// bodies are never stored, logged or returned: only a short code and the HTTP status.
import { createHmac } from "node:crypto";
import type { Whop as WhopApi } from "@whop/sdk";
import type { Store } from "../../../engine";
import type { PipelineStage, WhopDeliveryState } from "../../../shared/api";
import { PIPELINE_STAGES } from "../../../shared/constants";
import type { Deps, WhopConfig } from "./deps";
import { API_KEYS } from "./keys";
import { NAPPR_WORKSPACE } from "./session";

export type WhopEventRequest = WhopApi.CreateEventsRequest;

export interface WhopSendOptions {
  /** Sent as the Idempotency-Key header; the event id. */
  idempotencyKey: string;
  timeoutMs: number;
}

/** What the app needs from Whop: the receiving company, the attempt limit, and a way to send one event. */
export interface Whop {
  companyId: string;
  maxAttempts: number;
  send: (request: WhopEventRequest, options: WhopSendOptions) => Promise<{ id: string }>;
}

type WhopSdk = typeof import("@whop/sdk");
/** Loaded on the first send, not at module load: most invocations never talk to Whop. */
let sdk: Promise<WhopSdk> | undefined;
const loadSdk = () => (sdk ??= import("@whop/sdk").catch((e) => ((sdk = undefined), Promise.reject(e))));

export function whopSender(config: WhopConfig): Whop {
  let client: Promise<InstanceType<WhopSdk["WhopClient"]>> | undefined;
  const getClient = () =>
    (client ??= loadSdk().then(
      ({ WhopClient, WhopEnvironment }) =>
        new WhopClient({
          token: config.apiKey,
          environment: config.environment === "sandbox" ? WhopEnvironment.Sandbox : WhopEnvironment.Production,
          maxRetries: 0, // retries are ours: durable, bounded, deadline-aware
        }),
    ));
  return {
    companyId: config.companyId,
    maxAttempts: config.maxAttempts,
    async send(request, { idempotencyKey, timeoutMs }) {
      const res = await (await getClient()).events.create(request, {
        idempotencyKey,
        maxRetries: 0,
        timeoutInSeconds: Math.max(1, Math.floor(timeoutMs / 1000)),
        abortSignal: AbortSignal.timeout(timeoutMs),
      });
      return { id: res.id };
    },
  };
}

export type ConditionalStore = Store & Required<Pick<Store, "setIfAbsent" | "getVersioned" | "setIfVersion">>;

/** The store's conditional writes (every shipped store has them). Exactly-once rests on them, so none is no write. */
export function conditional(store: Store): ConditionalStore {
  if (!store.setIfAbsent || !store.getVersioned || !store.setIfVersion) throw new Error("The store has no conditional writes");
  return store as ConditionalStore;
}

/** Whop is on: a client and a secret to hash the hotel id with. Never falls back to anything else for the key. */
export function whopActive(deps: Pick<Deps, "whop" | "config">): boolean {
  return deps.whop !== null && Boolean(deps.config.sessionSecret);
}

const hmacHex = (secret: string, input: string) => createHmac("sha256", secret).update(input).digest("hex");

/** Deterministic per (hotel, stage): the same step always has the same id, here and at Whop. */
export function whopEventId(secret: string, hotelId: string, stage: PipelineStage): string {
  return `daybook_${hmacHex(secret, `whop-event\u0000${hotelId}\u0000${stage}`).slice(0, 32)}`;
}

/** Stable per hotel, so Whop can relate one partnership's steps; keyed, because hotel ids are public slugs. */
export function whopExternalId(secret: string, hotelId: string): string {
  return `lead_${hmacHex(secret, `whop-lead\u0000${hotelId}`).slice(0, 24)}`;
}

/** Whop's standard event names where one honestly applies, otherwise a custom name (35 characters at most). */
const STAGE_EVENT: Record<PipelineStage, string> = {
  qualified: "lead",
  contacted: "contact",
  responded: "hotel_responded",
  meeting_scheduled: "schedule",
  partnership_secured: "partnership_secured",
  closed_lost: "partnership_closed_lost", // never sent: losing is not a forward step
};
export const whopEventName = (stage: PipelineStage) => STAGE_EVENT[stage];

/**
 * The complete request body. Nothing outside this function decides what Whop receives. No `event_time`: Whop
 * defaults it to receipt, and a retried event may be hours old; the true time stays in the pipeline log.
 */
export function whopRequest(companyId: string, secret: string, d: Pick<WhopDelivery, "eventId" | "hotelId" | "stage">): WhopEventRequest {
  return {
    account_id: companyId,
    event_name: whopEventName(d.stage),
    event_id: d.eventId,
    action_source: "system_generated",
    user: { external_id: whopExternalId(secret, d.hotelId) },
  };
}

export type WhopErrorCode = "timeout" | "network" | "unauthorized" | "rate_limited" | "rejected" | "server_error";

export interface WhopDelivery {
  eventId: string;
  hotelId: string;
  stage: PipelineStage;
  createdAt: string;
  /** dropped: the stage it reports was never saved, so it is not sent. */
  status: "pending" | "delivered" | "failed" | "dropped";
  attempts: number;
  nextAttemptAt: string;
  /** Held by a drain that is sending it until then. */
  leaseUntil?: string;
  lastError?: WhopErrorCode;
  lastStatus?: number;
  /** When it became delivered, failed or dropped; pruning counts from here. */
  doneAt?: string;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Delivered and dropped entries are kept a week, failed ones a month, then deleted. `reported` keeps idempotency. */
const KEEP_DONE_MS = 7 * DAY;
const KEEP_FAILED_MS = 30 * DAY;
/** An entry whose stage write never landed is dropped after this long. */
const UNCONFIRMED_DROP_MS = DAY;
/** Wait after n failed attempts: 15 min, 30 min, 1 h, ... at most 12 h (the drain runs hourly anyway). */
export const backoffMs = (attempts: number) => Math.min(15 * MINUTE * 2 ** Math.max(0, attempts - 1), 12 * 60 * MINUTE);

/**
 * Queues one event. Idempotent: an existing entry is left as it is (a dropped one is revived, since its stage is being
 * saved now). Throws on a storage error; the caller then does not save the stage either.
 */
export async function enqueueWhop(deps: Deps, hotelId: string, stage: PipelineStage, eventId: string): Promise<void> {
  const now = deps.now().toISOString();
  const key = API_KEYS.whopOutbox(eventId);
  const fresh: WhopDelivery = { eventId, hotelId, stage, createdAt: now, status: "pending", attempts: 0, nextAttemptAt: now };
  const store = conditional(deps.store);
  if (await store.setIfAbsent(key, fresh)) return;
  const found = await store.getVersioned<WhopDelivery>(key);
  if (found?.value.status === "dropped") await store.setIfVersion(key, fresh, found.version);
}

/** The state a signed-in member may see for one event: no codes, statuses or ids. */
export async function whopStateOf(deps: Deps, eventId: string): Promise<WhopDeliveryState | undefined> {
  const d = await deps.store.get<WhopDelivery>(API_KEYS.whopOutbox(eventId));
  if (!d) return undefined;
  return d.status === "delivered" ? "delivered" : d.status === "pending" ? "queued" : "failed";
}

function classify(error: unknown, { WhopError, WhopTimeoutError }: Pick<WhopSdk, "WhopError" | "WhopTimeoutError">): { code: WhopErrorCode; status?: number } {
  if (error instanceof WhopTimeoutError) return { code: "timeout" };
  if (error instanceof WhopError) {
    const status = error.statusCode;
    if (status === undefined) return { code: "network" };
    if (status === 401 || status === 403) return { code: "unauthorized", status };
    if (status === 429) return { code: "rate_limited", status };
    if (status === 408) return { code: "timeout", status };
    if (status >= 500) return { code: "server_error", status };
    return { code: "rejected", status };
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return { code: "timeout" };
  return { code: "network" };
}

/** Worth another try: everything but a request Whop refused as such (a 409 may be a transient conflict). */
const retryable = ({ code, status }: { code: WhopErrorCode; status?: number }) => code !== "rejected" || status === 409;

/** The pipeline record says the stage this entry reports was saved (lib/pipeline.ts `reported`). */
async function confirmed(deps: Deps, d: WhopDelivery): Promise<boolean> {
  const record = await deps.store.get<{ reported?: string[] }>(API_KEYS.pipeline(NAPPR_WORKSPACE, d.hotelId));
  return record?.reported?.includes(d.stage) === true;
}

function prunable(d: WhopDelivery, now: number): boolean {
  if (!d.doneAt) return false;
  const age = now - Date.parse(d.doneAt);
  return d.status === "failed" ? age > KEEP_FAILED_MS : d.status !== "pending" && age > KEEP_DONE_MS;
}

export interface DrainOptions {
  /** Wall-clock budget for the whole drain, in ms. */
  budgetMs: number;
  /** Longest single send; an attempt is started only when this and a save still fit in the budget. */
  attemptTimeoutMs?: number;
  /** Wall clock for the budget (tests pass a fake one). Store timestamps use deps.now(). */
  clock?: () => number;
}

export interface DrainResult {
  delivered: number;
  retrying: number;
  failed: number;
  dropped: number;
  pruned: number;
  /** Due entries left queued because the budget ran out. */
  left: number;
}

/** Room kept after a send for saving its result. */
const SAVE_MARGIN_MS = 1_500;

/**
 * Sends due events, oldest first, until the budget would be exceeded; the rest stay queued for the next drain. Run by
 * the scheduled whop-drain function. Never throws for one entry's failure.
 */
export async function drainWhop(deps: Deps, { budgetMs, attemptTimeoutMs = 8_000, clock = Date.now }: DrainOptions): Promise<DrainResult> {
  const result: DrainResult = { delivered: 0, retrying: 0, failed: 0, dropped: 0, pruned: 0, left: 0 };
  const whop = deps.whop;
  const secret = deps.config.sessionSecret;
  if (!whop || !secret) return result;
  const deadline = clock() + budgetMs;
  const remaining = () => deadline - clock();
  const now = deps.now();
  const nowIso = now.toISOString();

  const due: WhopDelivery[] = [];
  const keys = await deps.store.list(API_KEYS.whopOutboxPrefix);
  for (let i = 0; i < keys.length && remaining() > SAVE_MARGIN_MS; i += 20) {
    const batch = await Promise.all(keys.slice(i, i + 20).map((key) => deps.store.get<WhopDelivery>(key)));
    for (const d of batch) {
      if (!d) continue;
      if (prunable(d, now.getTime())) {
        await deps.store.delete(API_KEYS.whopOutbox(d.eventId));
        result.pruned += 1;
      } else if (d.status === "pending" && d.nextAttemptAt <= nowIso && !(d.leaseUntil && d.leaseUntil > nowIso)) {
        due.push(d);
      }
    }
  }
  // Oldest first; one lead's steps queued in the same instant go in funnel order.
  due.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || PIPELINE_STAGES.indexOf(a.stage) - PIPELINE_STAGES.indexOf(b.stage));

  for (let i = 0; i < due.length; i++) {
    if (remaining() < attemptTimeoutMs + SAVE_MARGIN_MS) {
      result.left = due.length - i;
      break;
    }
    try {
      const outcome = await attempt(deps, whop, secret, due[i].eventId, Math.min(attemptTimeoutMs, remaining() - SAVE_MARGIN_MS));
      if (outcome) result[outcome] += 1;
    } catch (error) {
      // A storage error on one entry: it stays queued (its lease expires) and the drain goes on.
      console.error(`[whop] event ${due[i].eventId.slice(0, 16)} not attempted: ${error instanceof Error ? error.name : "unknown error"}`);
    }
  }
  return result;
}

/** One claimed attempt at one entry. null: skipped (claimed elsewhere, no longer due, or its stage not saved yet). */
async function attempt(
  deps: Deps,
  whop: Whop,
  secret: string,
  eventId: string,
  timeoutMs: number,
): Promise<"delivered" | "retrying" | "failed" | "dropped" | null> {
  const key = API_KEYS.whopOutbox(eventId);
  const now = deps.now();
  const nowIso = now.toISOString();
  const store = conditional(deps.store);
  const found = await store.getVersioned<WhopDelivery>(key);
  if (!found) return null;
  const d = found.value;
  if (d.status !== "pending" || d.nextAttemptAt > nowIso || (d.leaseUntil && d.leaseUntil > nowIso)) return null;

  if (!(await confirmed(deps, d))) {
    if (now.getTime() - Date.parse(d.createdAt) < UNCONFIRMED_DROP_MS) return null; // the stage write may still land
    const dropped: WhopDelivery = { ...d, status: "dropped", doneAt: nowIso };
    return (await store.setIfVersion(key, dropped, found.version)) ? "dropped" : null;
  }

  // Claim: the attempt counts now, so a crash mid-send still uses one up; the lease outlives the send.
  const claimed: WhopDelivery = { ...d, attempts: d.attempts + 1, leaseUntil: new Date(now.getTime() + timeoutMs + 2 * MINUTE).toISOString() };
  if (!(await store.setIfVersion(key, claimed, found.version))) return null;
  delete claimed.leaseUntil;

  try {
    await whop.send(whopRequest(whop.companyId, secret, d), { idempotencyKey: d.eventId, timeoutMs });
    const done: WhopDelivery = { ...claimed, status: "delivered", doneAt: deps.now().toISOString() };
    delete done.lastError;
    delete done.lastStatus;
    await deps.store.set(key, done);
    return "delivered";
  } catch (error) {
    const failure = classify(error, await loadSdk());
    const giveUp = !retryable(failure) || claimed.attempts >= whop.maxAttempts;
    const at = deps.now();
    const next: WhopDelivery = {
      ...claimed,
      lastError: failure.code,
      ...(failure.status !== undefined ? { lastStatus: failure.status } : {}),
      ...(giveUp ? { status: "failed" as const, doneAt: at.toISOString() } : { nextAttemptAt: new Date(at.getTime() + backoffMs(claimed.attempts)).toISOString() }),
    };
    await deps.store.set(key, next);
    console.error(
      `[whop] event ${eventId.slice(0, 16)} attempt ${claimed.attempts}/${whop.maxAttempts}: ${failure.code}` +
        `${failure.status !== undefined ? ` (HTTP ${failure.status})` : ""}, ${giveUp ? "gave up" : "will retry"}`,
    );
    return giveUp ? "failed" : "retrying";
  }
}
