/**
 * Lucy: Daybook's experimental sales development agent. This file is the contract between her engine
 * (`engine/lucy`, `engine/markets`), her API (`netlify/functions/lucy*.ts`) and her screen (`src/routes/Lucy.tsx`).
 *
 * How she works, and why:
 * - Plan, then execute. One planner call (Claude with a JSON schema, or the rule-based planner when Claude is not
 *   configured or its allowance is spent) turns a request into an ordered list of tool steps. The server then runs
 *   the steps one unit of work per request, so every request stays inside a function's time limit and the screen
 *   can show progress. A second, optional Claude call writes the closing note from the results.
 * - The plan is fixed before any step runs. Text read from the web (listings, search results) can therefore never
 *   change which tools run: it only ever appears in results.
 * - Steps hand hotels to each other through a working set: `find_prospects` fills it; `find_decision_makers` and
 *   `prepare_drafts` act on it.
 * - She never sends anything. Drafts land in the same approval queue as drafts written by hand.
 */
import type { LeadRow } from "./api";
import type { HourRange } from "./hours";
import type { ClockFinding, PlatformId } from "./types";

/**
 * A line of Lucy's hours answer: a clock finding (one hour's counts), or, first when she was asked for hours, a count
 * over those hours (no `hour`: hotels selling at least one hour of the stretch, worded as a stretch).
 */
export type HoursAnswer = ClockFinding | Omit<ClockFinding, "hour">;

// ---------------------------------------------------------------------------------------------
// Limits (one place, used by the API for validation and by the screen for hints)
// ---------------------------------------------------------------------------------------------

export const LUCY_LIMITS = {
  /** Characters in one request. */
  messageMax: 500,
  /** Turns kept in a conversation; the oldest are dropped. */
  turnsMax: 20,
  /** Steps in one plan. */
  stepsMax: 6,
  /** Hotels one `find_prospects` step may return. */
  prospectsMax: 100,
  /** Drafts one `prepare_drafts` step may prepare. */
  draftsMax: 100,
  /** Hotels one `find_decision_makers` step may look up (each spends paid search credits and up to 20 seconds). */
  lookupsMax: 5,
  /** Markets one `rank_markets` step may return. */
  marketsMax: 25,
} as const;

// ---------------------------------------------------------------------------------------------
// Markets
// ---------------------------------------------------------------------------------------------

/** A metropolitan market Lucy knows how to read. `id` is a URL-safe slug, e.g. "philadelphia". */
export interface MarketRef {
  id: string;
  /** "Philadelphia" */
  name: string;
  /** Two-letter state, e.g. "PA". */
  state: string;
  /** True for the one market the daily crawl covers in full (New York). */
  crawled: boolean;
}

/** How a figure or a list was obtained. Shown next to it, always. */
export type LucySource =
  /** Read through String during this step. */
  | "live"
  /** A page saved earlier, read from the bundle. */
  | "saved"
  /** Daybook's own dataset from the daily crawl. */
  | "dataset";

/** One row of the market ranking. Counts are listings on each site's public city page; null = not read. */
export interface MarketRow {
  market: MarketRef;
  /** Hotels listed by the day on each competitor's city page. */
  counts: Partial<Record<Exclude<PlatformId, "nappr" | "direct">, number | null>>;
  /** The most hotels any one competitor lists there: a floor for how many hotels sell day rooms in the market. */
  competitorHotels: number;
  /** Hotels on Nappr's public page for the market; null when that page was not read. */
  napprPublic: number | null;
  /** competitorHotels minus napprPublic (never below 0); null when napprPublic is null. */
  gap: number | null;
  /** One plain sentence from the counts above. Counts only: no demand or revenue claims. */
  text: string;
  source: LucySource;
  /** ISO date the pages were read. */
  readOn: string;
}

/** A hotel in a market the daily crawl does not cover: what the sites' public city pages say about it. */
export interface ProspectRow {
  /** Stable within one scan: slug of the name. */
  id: string;
  name: string;
  neighborhood?: string;
  stars?: number;
  rating?: number;
  reviewCount?: number;
  /** Where it sells day rooms, with what each listing shows. */
  listings: { platform: PlatformId; url?: string; fromPrice?: number; start?: string; end?: string }[];
  /** "unknown" when Nappr's page for the market could not be read. */
  onNappr: "yes" | "no" | "unknown";
  /** 0 to 100, from the listing evidence only (sites, hours, price, rating). Not the three-signal lead score. */
  score: number;
  /** Plain reasons behind the score, most important first. */
  reasons: string[];
}

// ---------------------------------------------------------------------------------------------
// Tools and plans
// ---------------------------------------------------------------------------------------------

export type LucyToolName =
  | "find_prospects"
  | "rank_markets"
  | "market_hours"
  | "find_decision_makers"
  | "prepare_drafts"
  | "schedule_routine"
  | "pipeline_status";

export interface LucyToolArgs {
  /** Rank hotels worth a direct deal in one market and make them the working set. */
  find_prospects: {
    /** Market id (see `MarketRef.id`). "new-york" reads Daybook's dataset; any other market is scanned through String. */
    market: string;
    /** New York only. "net_new": not on Nappr. "convert_direct": on Nappr through an aggregator. Default "any". */
    segment?: "net_new" | "convert_direct" | "any";
    /** New York only: keep hotels that sell a day room in this stretch on some site and not on Nappr. */
    hours?: HourRange;
    /** New York only: keep hotels that have no outreach draft yet. */
    withoutDraft?: boolean;
    limit: number;
  };
  /** Rank United States markets by how many hotels sell day rooms there against how many Nappr shows. */
  rank_markets: { limit: number };
  /** The hours of the New York day where Nappr's share of the hotels selling a day room falls furthest below its best hour's. */
  market_hours: { hours?: HourRange };
  /** Look up general managers and sales directors for the first `top` hotels of the working set. New York only. */
  find_decision_makers: { top: number };
  /** Prepare outreach drafts for the first `count` hotels of the working set that have none. New York only. */
  prepare_drafts: { count: number };
  /** Save a standing instruction that runs after each morning's crawl. Signed-in sessions only. */
  schedule_routine: { action: "prepare_drafts"; count: number };
  /** Count drafts, approvals, sent emails and replies in this workspace. */
  pipeline_status: Record<string, never>;
}

export type LucyPlanStep = {
  [T in LucyToolName]: {
    /** "s1", "s2", … in plan order. */
    id: string;
    tool: T;
    args: LucyToolArgs[T];
    /** What the step does, in plain words, e.g. "Rank the top 20 hotels in Philadelphia". Shown in the work log. */
    title: string;
  };
}[LucyToolName];

/** What the planner returns. Claude's planner is held to this shape with a JSON schema. */
export interface LucyPlan {
  /** One sentence restating the request as Lucy understood it. */
  understanding: string;
  steps: LucyPlanStep[];
  /** Parts of the request she cannot do, each as one plain sentence ("I can’t send email: you approve and send."). */
  limits: string[];
}

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

export type LucyResult =
  | {
      kind: "leads";
      /**
       * New York leads from the dataset, best first. Rendered with the Leads list's own row. At most 25 of them are
       * stored (the first rows of the `total` the step kept), so a conversation stays small.
       */
      rows: LeadRow[];
      /** Hotels that matched before `limit` was applied. */
      matched: number;
      /**
       * Hotels the step kept after `limit` was applied (its working set). Absent in results stored before this field
       * existed: read it as `rows.length`. When it is larger than `rows.length`, only the first rows are here
       * ("the first 25 of 100"); `leadsQuery` opens them all.
       */
      total?: number;
      /** Query string for the Leads screen that shows the same selection, e.g. "?segment=net_new&hours=17-21". */
      leadsQuery: string;
      source: "dataset";
      readOn: string;
    }
  | {
      kind: "prospects";
      market: MarketRef;
      rows: ProspectRow[];
      /** Hotels found before `limit` was applied. */
      matched: number;
      /** Sites whose city page was read, and how. */
      sites: { platform: PlatformId; source: LucySource; hotels: number }[];
      /** Sites that could not be read, each with the reason in plain words. */
      unread: { platform: PlatformId; reason: string }[];
      readOn: string;
      /**
       * Present when String's allowance (or the scan's credits) stopped live reading: one plain sentence saying so and
       * the date of the saved pages read instead, e.g. "String’s allowance for today was used up, so I read the pages
       * saved on Dec 10, 2026."
       */
      savedBecause?: string;
    }
  | { kind: "markets"; rows: MarketRow[]; readOn: string }
  | { kind: "hours"; findings: HoursAnswer[]; readOn: string }
  | {
      kind: "contacts";
      looked: { leadId: string; name: string; found: number; top?: { name: string; title: string } }[];
      /** Hotels left out because an allowance ran out, with the reason. */
      skipped: number;
      skippedReason?: string;
    }
  | {
      kind: "drafts";
      prepared: number;
      /** Working-set hotels that already had a draft and were left alone. */
      alreadyHad: number;
      /** New York leads that still have no draft after this step. */
      remaining: number;
      /** How the drafts were written. Batches use the template; a person can ask Claude to rewrite any one of them. */
      writtenBy: "template";
      /** The first few, for the work log. */
      sample: { leadId: string; name: string; subject: string }[];
    }
  /** `paused`: the daily crawl is paused (DAYBOOK_DAILY_CRAWL=0), so the saved routine does not run until it is back on. */
  | { kind: "routine"; saved: boolean; routine?: LucyRoutine; reason?: string; paused?: boolean }
  | { kind: "pipeline"; drafts: number; approved: number; sent: number; skipped: number; replies: number; withoutDraft: number };

export type LucyStepStatus = "pending" | "running" | "done" | "failed" | "skipped";

/** What a step spent. Zero for steps that only read the dataset. */
export interface LucyCost {
  stringCalls: number;
  stringCredits: number;
  claudeCalls: number;
}

export interface LucyStepRun {
  step: LucyPlanStep;
  status: LucyStepStatus;
  /** Present while a multi-part step is under way: parts finished and parts in all. */
  progress?: { done: number; total: number };
  /** One plain sentence on what happened, or why it failed or was skipped. */
  note?: string;
  cost: LucyCost;
  result?: LucyResult;
  startedAt?: string;
  endedAt?: string;
}

// ---------------------------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------------------------

/** Who planned a turn or wrote its closing note. */
export type LucyAuthor = "claude" | "rules";

export interface LucyTurn {
  id: string;
  at: string;
  /** The request as typed. */
  user: string;
  planner: LucyAuthor;
  /** Why the rule-based planner was used, when it was ("Claude is not configured here." / "Today’s Claude allowance is used up."). */
  plannerNote?: string;
  understanding: string;
  steps: LucyStepRun[];
  limits: string[];
  /** Present once every step has ended. Plain text: never rendered as HTML or Markdown. */
  reply?: { text: string; writtenBy: LucyAuthor };
  /** Suggested next requests, at most three. */
  followUps: string[];
  status: "working" | "done" | "failed" | "stopped";
}

export interface LucyConversation {
  id: string;
  turns: LucyTurn[];
  updatedAt: string;
}

/** Said wherever standing instructions are listed or saved while DAYBOOK_DAILY_CRAWL=0 pauses the daily crawl. */
export const ROUTINES_PAUSED_TEXT = "Standing instructions are paused while the daily crawl is paused, because they run after each morning’s crawl.";

/** A standing instruction. Stored for the signed-in workspace only and run after each morning's crawl. */
export interface LucyRoutine {
  id: string;
  action: "prepare_drafts";
  count: number;
  /** The request that created it, as typed. */
  request: string;
  createdAt: string;
  lastRun?: { at: string; prepared: number; remaining: number };
}

export interface LucySuggestion {
  /** The text placed in the composer and sent. */
  prompt: string;
  /** What will happen, in a few words. */
  hint: string;
}

// ---------------------------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------------------------

/** GET /api/lucy */
export interface LucyState {
  conversation: LucyConversation | null;
  suggestions: LucySuggestion[];
  /** Empty for guests. */
  routines: LucyRoutine[];
  capabilities: {
    /** Claude is configured here (its allowance may still be spent). */
    claude: boolean;
    /** This session may save standing instructions. */
    canSchedule: boolean;
    /** String has an API key here, so browser-only sites can be read live. */
    stringBrowser: boolean;
  };
  /** Markets `find_prospects` accepts. */
  markets: MarketRef[];
}

/** POST /api/lucy : plans the request and returns the conversation with the new turn "working". */
export interface LucyAskRequest {
  message: string;
}

/**
 * POST /api/lucy/step : runs the next unit of work of the turn (at most about 20 seconds) and returns the
 * conversation. The screen calls it again while the turn is "working".
 */
export interface LucyStepRequest {
  turnId: string;
  /** True to end the turn where it is: remaining steps become "skipped" and the turn "stopped". */
  stop?: boolean;
}

/** Answer of POST /api/lucy, POST /api/lucy/step and DELETE /api/lucy (which starts a new conversation). */
export interface LucyResponse {
  conversation: LucyConversation | null;
  /** Present when a step changed them. */
  routines?: LucyRoutine[];
}

/** DELETE /api/lucy/routines/:id answers with the routines that remain. */
export interface LucyRoutinesResponse {
  routines: LucyRoutine[];
}
