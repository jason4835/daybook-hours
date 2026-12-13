import type { MarketsApi } from "./markets";
/**
 * Lucy's engine-side seams. The planner and the executor live here; everything that touches Daybook's data (the leads
 * view, outreach records, contact lookups, routines) is reached through `LucyTools`, which the API implements with the
 * same functions its own endpoints use. That keeps privacy shaping, allowances and storage in one place.
 */
import type { LucyResult, LucyRoutine, MarketRef } from "../../shared/lucy";
import type { HourRange } from "../../shared/hours";
import type { Snapshot, StringCall } from "../../shared/types";
import type { HoursAnswer } from "../../shared/lucy";
import type { Store, StringClient } from "../types";

/** Hotels handed from one step to the next. Server-only: never sent to the browser. */
export interface WorkingSet {
  /** Market id ("new-york" for dataset leads). */
  market: string;
  ids: string[];
  /** The turn that filled it. */
  turnId: string;
}

/** Progress of a step that runs over several units of work. */
export interface StepCursor {
  /** Lead ids the step walks, in order. */
  queue: string[];
  /** Position in `queue`. */
  pos: number;
}

/** Server-only state of a conversation: kept under its own key so it never reaches the browser. */
export interface LucyServerState {
  workingSet: WorkingSet | null;
  /** Keyed by `${turnId}/${stepId}`; removed when the turn ends. */
  cursors: Record<string, StepCursor>;
  /** Set while a step request is running a unit of this turn (the step guard). */
  lock?: { turnId: string; since: string; token: string };
  /**
   * The turn under way: Claude calls it has made (planner and closing note, at most `MAX_CLAUDE_CALLS_PER_TURN`), and
   * whether it must stay on the rule-based path (no Claude at all).
   */
  turn?: { turnId: string; claudeCalls: number; rulesOnly: boolean };
}

/** A turn never makes more than this many Claude calls: one plan and one closing note, never retried. */
export const MAX_CLAUDE_CALLS_PER_TURN = 2;

/**
 * Every Claude call Lucy makes (plan, closing note) gives up after this long and is never retried by the SDK, so it
 * ends well inside a function's time limit.
 */
export const LUCY_CLAUDE_CALL = { timeoutMs: 20_000, maxRetries: 0 } as const;

export const emptyServerState = (): LucyServerState => ({ workingSet: null, cursors: {} });

/** What the planners know besides the request. */
export interface PlanContext {
  /** The previous turn's request, as typed. */
  previousRequest?: string;
  /** The working set left by earlier turns. */
  workingSet?: { market: string; size: number } | null;
  signedIn?: boolean;
  /** Market names and ids (from `marketsApi()`); New York alone when absent. */
  markets?: MarketsApi;
}

type ResultOf<K extends LucyResult["kind"]> = Extract<LucyResult, { kind: K }>;

export interface FindLeadsArgs {
  segment: "net_new" | "convert_direct" | "any";
  hours?: HourRange;
  withoutDraft?: boolean;
  limit: number;
}

export type LookupOutcome =
  | { ok: true; leadId: string; name: string; found: number; top?: { name: string; title: string } }
  /** `stop`: the allowance or the search itself failed, so the rest of the step is skipped with `reason`. */
  | { ok: false; leadId: string; name?: string; reason: string; stop: boolean };

export interface DraftBatch {
  prepared: { leadId: string; name: string; subject: string }[];
  /** Hotels that already had an outreach record of any status and were left alone. */
  alreadyHad: number;
  /** Ids of `ids` walked in this batch (prepared, already had, or not a lead any more). */
  consumed: number;
}

/** Everything the executor may do to Daybook's data. Implemented by the API (netlify/functions/lib/lucy-tools.ts). */
export interface LucyTools {
  readonly signedIn: boolean;
  readonly store: Store;
  now(): Date;
  /** A String client with its own credit budget. */
  stringClient(budgetCredits: number): StringClient;
  /**
   * The guests' daily allowance of live market scans; absent for sessions that are not counted (signed in).
   * `reserve` takes one scan before it starts (false: read saved pages only); `release` gives it back when the scan
   * spent no String credits after all. Reserving first means parallel scans cannot all pass the check on one count.
   */
  liveScans?: { reserve(): Promise<boolean>; release(): Promise<void> };
  /** New York leads as the Leads API serves them to this session (supplier shaping included). */
  findLeads(args: FindLeadsArgs): Promise<{ result: ResultOf<"leads">; ids: string[] }>;
  /** The market clock's findings for this session's view; with `hours`, first the count for those hours. */
  marketHours(hours?: HourRange): Promise<{ findings: HoursAnswer[]; readOn: string }>;
  /**
   * The current dataset's crawl (public listings only), so the market ranking can count New York as Today, Leads and
   * Radar do. Absent or null: New York comes from its saved city pages like every other market.
   */
  crawlSnapshot?(): Promise<Pick<Snapshot, "date" | "hotels" | "sources"> | null>;
  /** One decision-maker lookup, under the same allowance, budget and deadline as POST /api/leads/:id/enrich. */
  lookupDecisionMakers(leadId: string, onCall: (call: StringCall) => void): Promise<LookupOutcome>;
  /** Template drafts for `ids` in order, until `max` are prepared, the ids run out or `deadlineMs` passes. */
  prepareDrafts(ids: string[], opts: { max: number; deadlineMs: number }): Promise<DraftBatch>;
  /** New York leads with no outreach record in this workspace. */
  countWithoutDraft(): Promise<number>;
  /** Saves (or replaces) the routine for its action. Guests get `saved: false`. */
  saveRoutine(routine: { action: "prepare_drafts"; count: number; request: string }): Promise<{
    saved: boolean;
    routine?: LucyRoutine;
    reason?: string;
    routines?: LucyRoutine[];
    /** The daily crawl is paused, so the routine will not run until it is back on. */
    paused?: boolean;
  }>;
  pipelineStatus(): Promise<Omit<ResultOf<"pipeline">, "kind">>;
}

export type { MarketRef };
