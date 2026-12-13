/**
 * The executor: runs the next unit of work of a turn and returns the updated turn. A unit is one whole step for the
 * quick tools, one hotel for decision-maker lookups and one chunk for drafts, so every request stays well inside a
 * function's time limit. The plan was fixed before any step ran: nothing read here can add or change a step.
 */
import {
  LUCY_LIMITS,
  ROUTINES_PAUSED_TEXT,
  type LucyCost,
  type LucyResult,
  type LucyRoutine,
  type LucyStepRun,
  type LucyTurn,
  type MarketRef,
} from "../../shared/lucy";
import type { StringCall } from "../../shared/types";
import { loadMarkets, marketsApi, NEW_YORK } from "./markets";
import type { Llm } from "../types";
import { closingNote, followUpsFor } from "./reply";
import { plural } from "./text";
import { MAX_CLAUDE_CALLS_PER_TURN, type LucyServerState, type LucyTools } from "./types";

/** String credits one market scan may spend. */
export const SCAN_CREDITS = 20;
/** A market scan returns with what it has by then. */
export const SCAN_DEADLINE_MS = 20_000;
/**
 * Drafts per unit of work, and the time after which a unit stops taking more. Building a day sheet and a template
 * draft costs about 0.4 ms of CPU per lead (measured on the seed, 269 hotels); the store read and write per draft
 * dominate, so the unit is bounded by time as well as by count.
 */
export const DRAFTS_PER_UNIT = 40;
export const DRAFTS_UNIT_DEADLINE_MS = 12_000;
/**
 * Lead rows a `leads` result keeps in the stored conversation, which every step call reads and rewrites and
 * GET /api/lucy returns whole. `total` and `leadsQuery` stand for the rest; the working set keeps every id.
 * (A `prospects` result keeps at most the number asked for; a `drafts` sample at most 5.)
 */
export const LEAD_ROWS_STORED = 25;

const zeroCost = (): LucyCost => ({ stringCalls: 0, stringCredits: 0, claudeCalls: 0 });

export interface UnitInput {
  turn: LucyTurn;
  state: LucyServerState;
  tools: LucyTools;
  /** Claude for the closing note (budgeted), or null. The turn's own limit on Claude calls is enforced here. */
  llm?: Llm | null;
  /** End the turn where it is. */
  stop?: boolean;
  /**
   * Saves the server state as it stands. Called before any Claude call the unit makes, with the call already counted,
   * so a call that never returns (the function killed mid-call) still counts against the turn's limit. If it throws,
   * the call is not made.
   */
  saveState?: (state: LucyServerState) => Promise<void>;
}

export interface UnitOutput {
  turn: LucyTurn;
  state: LucyServerState;
  /** Present when a step changed the routines. */
  routines?: LucyRoutine[];
}

const isOpen = (run: LucyStepRun) => run.status === "pending" || run.status === "running";

async function marketById(id: string): Promise<MarketRef | null> {
  if (id === NEW_YORK.id) return NEW_YORK;
  const api = await marketsApi();
  return api.listMarkets().find((m) => m.id === id) ?? api.resolveMarket(id);
}

function end(run: LucyStepRun, status: "done" | "failed" | "skipped", note: string, now: Date): void {
  run.status = status;
  run.note = note;
  run.endedAt = now.toISOString();
}

/** Counts every String call a client makes into `cost`. Fakes without `onCall` are tolerated. */
function meter(cost: LucyCost): (call: StringCall) => void {
  return (call) => {
    cost.stringCalls += 1;
    cost.stringCredits += call.credits ?? 0;
  };
}

/** Why a step that acts on the working set cannot run, or null when it can. */
async function workingSetProblem(turn: LucyTurn, index: number, state: LucyServerState): Promise<string | null> {
  const finder = turn.steps
    .slice(0, index)
    .reverse()
    .find((s) => s.step.tool === "find_prospects");
  if (finder && finder.status !== "done") return "I skipped this because finding the hotels didn’t work.";
  const ws = state.workingSet;
  if (finder?.result?.kind === "prospects" || (ws && ws.market !== NEW_YORK.id)) {
    const where = finder?.result?.kind === "prospects" ? finder.result.market.name : ((await marketById(ws?.market ?? ""))?.name ?? "another market");
    return `I skipped this: drafts and decision-maker lookups work for New York hotels only, and these hotels are in ${where}.`;
  }
  if (!ws || ws.ids.length === 0) return "There were no hotels to work on, so I skipped this. Ask me to find prospects first.";
  return null;
}

async function runStep(input: UnitInput, turn: LucyTurn, index: number, state: LucyServerState): Promise<LucyRoutine[] | undefined> {
  const { tools } = input;
  const run = turn.steps[index];
  const now = () => tools.now();
  run.status = "running";
  run.startedAt ??= now().toISOString();
  const step = run.step;
  const cursorKey = `${turn.id}/${step.id}`;

  if (step.tool === "find_decision_makers" || step.tool === "prepare_drafts") {
    const problem = await workingSetProblem(turn, index, state);
    if (problem) {
      end(run, "skipped", problem, now());
      return;
    }
  }

  try {
    switch (step.tool) {
      case "find_prospects": {
        const a = step.args;
        const limit = Math.min(a.limit, LUCY_LIMITS.prospectsMax);
        if (a.market === NEW_YORK.id) {
          const { result, ids } = await tools.findLeads({
            segment: a.segment ?? "any",
            hours: a.hours,
            withoutDraft: a.withoutDraft,
            limit,
          });
          // The conversation keeps the first rows only; the working set keeps every hotel kept, for the next steps.
          const total = result.rows.length;
          run.result = { ...result, rows: result.rows.slice(0, LEAD_ROWS_STORED), total };
          state.workingSet = { market: NEW_YORK.id, ids, turnId: turn.id };
          end(
            run,
            "done",
            // Only what differs from what was asked: no match, or fewer than asked for.
            result.matched === 0 ? "No lead matched." : total < limit ? `Only ${plural(total, "lead", "leads")} matched, so I kept ${total === 1 ? "it" : "all of them"}.` : "",
            now(),
          );
          return;
        }
        const market = await marketById(a.market);
        if (!market) {
          end(run, "failed", "I don’t know that market yet.", now());
          return;
        }
        const client = tools.stringClient(SCAN_CREDITS);
        const observed = zeroCost();
        const off = typeof client.onCall === "function" ? client.onCall(meter(observed)) : () => {};
        // A counted live scan is taken before the scan starts (it can run for 20 seconds) and given back only if it
        // spent nothing, a failed one included: credits spent before a failure were still spent.
        let reserved = false;
        try {
          const { scanMarket } = await loadMarkets();
          reserved = tools.liveScans ? await tools.liveScans.reserve() : false;
          const live = tools.liveScans ? reserved : true;
          const scan = await scanMarket(market, { string: client, store: tools.store, now: tools.now }, { deadlineMs: SCAN_DEADLINE_MS, live });
          if (reserved && Math.max(observed.stringCredits, scan.cost?.stringCredits ?? 0) === 0) {
            reserved = false;
            await tools.liveScans?.release();
          }
          run.cost.stringCalls += Math.max(observed.stringCalls, scan.cost?.stringCalls ?? 0);
          run.cost.stringCredits += Math.max(observed.stringCredits, scan.cost?.stringCredits ?? 0);
          const rows = scan.rows.slice(0, limit);
          const result: LucyResult = {
            kind: "prospects",
            market: scan.market,
            rows,
            matched: scan.rows.length,
            sites: scan.sites,
            unread: scan.unread,
            readOn: scan.readOn,
            ...(scan.savedBecause ? { savedBecause: scan.savedBecause } : {}),
          };
          run.result = result;
          state.workingSet = { market: market.id, ids: rows.map((r) => r.id), turnId: turn.id };
          const pages = scan.sites.length + scan.unread.length;
          end(
            run,
            "done",
            `I read ${scan.sites.length} of ${plural(pages, "city page", "city pages")} for ${market.name} and found ${plural(scan.rows.length, "hotel", "hotels")}.${scan.savedBecause ? ` ${scan.savedBecause}` : ""}`,
            now(),
          );
        } catch (error) {
          run.cost.stringCalls += observed.stringCalls;
          run.cost.stringCredits += observed.stringCredits;
          if (reserved && observed.stringCredits === 0) await tools.liveScans?.release();
          console.error(`Lucy: market scan for ${market.id} failed:`, error instanceof Error ? error.message : String(error));
          end(run, "failed", `I couldn’t read the city pages for ${market.name}, so this step didn’t finish.`, now());
        } finally {
          off();
        }
        return;
      }

      case "rank_markets": {
        try {
          const { crawlCounts, rankMarkets } = await loadMarkets();
          // New York from the daily crawl, as Today, Leads and Radar count it; the other cities from their city pages.
          const crawl = await tools.crawlSnapshot?.().catch(() => null);
          const { rows, readOn } = await rankMarkets(Math.min(step.args.limit, LUCY_LIMITS.marketsMax), crawl ? crawlCounts(crawl) : null);
          run.result = { kind: "markets", rows, readOn };
          const fromCrawl = rows.some((r) => r.source === "dataset") ? ", New York’s from the daily crawl" : "";
          end(run, "done", `I ranked ${plural(rows.length, "market", "markets")} from their public city pages${fromCrawl}.`, now());
        } catch (error) {
          console.error("Lucy: market ranking failed:", error instanceof Error ? error.message : String(error));
          end(run, "failed", "I couldn’t rank the markets right now.", now());
        }
        return;
      }

      case "market_hours": {
        const { findings, readOn } = await tools.marketHours(step.args.hours);
        run.result = { kind: "hours", findings, readOn };
        // Each clock finding is one hour; a count for hours she was asked about has none.
        const hours = findings.filter((f) => "hour" in f).length;
        const note = hours > 0 ? `I found ${plural(hours, "hour", "hours")} to point out.` : findings.length > 0 ? "I counted the hours you asked about." : "I found no hour to point out.";
        end(run, "done", note, now());
        return;
      }

      case "find_decision_makers": {
        const ws = state.workingSet!;
        let cursor = state.cursors[cursorKey];
        if (!cursor) {
          cursor = { queue: ws.ids.slice(0, Math.min(step.args.top, LUCY_LIMITS.lookupsMax)), pos: 0 };
          state.cursors[cursorKey] = cursor;
          run.result = { kind: "contacts", looked: [], skipped: 0 };
          run.progress = { done: 0, total: cursor.queue.length };
        }
        const result = run.result as Extract<LucyResult, { kind: "contacts" }>;
        const leadId = cursor.queue[cursor.pos];
        const outcome = await tools.lookupDecisionMakers(leadId, meter(run.cost));
        cursor.pos += 1;
        if (outcome.ok) {
          result.looked.push({ leadId, name: outcome.name, found: outcome.found, ...(outcome.top ? { top: outcome.top } : {}) });
        } else if (outcome.stop) {
          result.skipped = cursor.queue.length - cursor.pos + 1;
          result.skippedReason = outcome.reason;
          cursor.pos = cursor.queue.length;
        }
        run.progress = { done: Math.min(cursor.pos, cursor.queue.length), total: cursor.queue.length };
        if (cursor.pos >= cursor.queue.length) {
          delete state.cursors[cursorKey];
          if (result.looked.length === 0 && result.skippedReason) end(run, "failed", result.skippedReason, now());
          else {
            const left = result.skipped > 0 ? ` I left out ${result.skipped}: ${result.skippedReason}` : "";
            end(run, "done", `I looked up ${result.looked.length} of ${plural(cursor.queue.length, "hotel", "hotels")}.${left}`, now());
          }
        }
        return;
      }

      case "prepare_drafts": {
        const ws = state.workingSet!;
        const count = Math.min(step.args.count, LUCY_LIMITS.draftsMax);
        let cursor = state.cursors[cursorKey];
        if (!cursor) {
          cursor = { queue: [...ws.ids], pos: 0 };
          state.cursors[cursorKey] = cursor;
          run.result = { kind: "drafts", prepared: 0, alreadyHad: 0, remaining: 0, writtenBy: "template", sample: [] };
          run.progress = { done: 0, total: Math.min(count, cursor.queue.length) };
        }
        const result = run.result as Extract<LucyResult, { kind: "drafts" }>;
        const batch = await tools.prepareDrafts(cursor.queue.slice(cursor.pos), {
          max: Math.min(count - result.prepared, DRAFTS_PER_UNIT),
          deadlineMs: DRAFTS_UNIT_DEADLINE_MS,
        });
        cursor.pos += Math.max(batch.consumed, 0);
        result.prepared += batch.prepared.length;
        result.alreadyHad += batch.alreadyHad;
        for (const d of batch.prepared) if (result.sample.length < 5) result.sample.push(d);
        run.progress = { done: result.prepared, total: Math.min(count, cursor.queue.length) };
        const finished = result.prepared >= count || cursor.pos >= cursor.queue.length || batch.consumed === 0;
        if (finished) {
          delete state.cursors[cursorKey];
          result.remaining = await tools.countWithoutDraft();
          const had = result.alreadyHad > 0 ? `; ${plural(result.alreadyHad, "hotel already had one", "hotels already had one")}` : "";
          end(run, "done", `I prepared ${plural(result.prepared, "draft", "drafts")} for your approval${had}.`, now());
        }
        return;
      }

      case "schedule_routine": {
        const saved = await tools.saveRoutine({ action: "prepare_drafts", count: Math.min(step.args.count, LUCY_LIMITS.draftsMax), request: turn.user });
        run.result = {
          kind: "routine",
          saved: saved.saved,
          ...(saved.routine ? { routine: saved.routine } : {}),
          ...(saved.reason ? { reason: saved.reason } : {}),
          ...(saved.paused ? { paused: true } : {}),
        };
        if (saved.saved && saved.routine) {
          const paused = saved.paused ? ` ${ROUTINES_PAUSED_TEXT}` : "";
          end(run, "done", `I saved a routine to prepare up to ${plural(saved.routine.count, "draft", "drafts")} after each morning’s crawl.${paused}`, now());
        } else {
          end(run, "skipped", saved.reason ?? "I couldn’t save the routine.", now());
        }
        return saved.routines;
      }

      case "pipeline_status": {
        const counts = await tools.pipelineStatus();
        run.result = { kind: "pipeline", ...counts };
        end(run, "done", "I counted this workspace’s drafts, approvals and replies.", now());
        return;
      }
    }
  } catch (error) {
    delete state.cursors[cursorKey];
    console.error(`Lucy: step ${step.tool} failed:`, error instanceof Error ? error.message : String(error));
    end(run, "failed", "This step ran into an error on our side and didn’t finish.", now());
  }
  return undefined;
}

/** Whether this turn may still make a Claude call (never more than two per turn, never on the rule-only path). */
export function claudeAllowed(turnId: string, state: LucyServerState): boolean {
  const meta = state.turn;
  return Boolean(meta && meta.turnId === turnId && !meta.rulesOnly && meta.claudeCalls < MAX_CLAUDE_CALLS_PER_TURN);
}

async function finish(input: UnitInput, turn: LucyTurn, state: LucyServerState, useClaude: boolean): Promise<void> {
  const llm = useClaude && claudeAllowed(turn.id, state) ? (input.llm ?? null) : null;
  turn.reply = await closingNote(turn, llm, async () => {
    if (state.turn?.turnId === turn.id) state.turn.claudeCalls += 1;
    await input.saveState?.(structuredClone(state));
  });
  turn.followUps = followUpsFor(turn, { signedIn: input.tools.signedIn });
  if (turn.status === "working") turn.status = turn.steps.length > 0 && turn.steps.every((s) => s.status === "failed") ? "failed" : "done";
  for (const key of Object.keys(state.cursors)) if (key.startsWith(`${turn.id}/`)) delete state.cursors[key];
  if (state.turn?.turnId === turn.id) delete state.turn;
}

/** Runs the next unit of work of `turn`. Pure with respect to its inputs: returns copies. */
export async function runLucyUnit(input: UnitInput): Promise<UnitOutput> {
  const turn = structuredClone(input.turn);
  const state = structuredClone(input.state);
  if (turn.status !== "working") return { turn, state };

  if (input.stop) {
    const now = input.tools.now();
    for (const run of turn.steps) {
      if (!isOpen(run)) continue;
      const partly = run.status === "running" && run.progress ? `I stopped part-way, with ${run.progress.done} of ${run.progress.total} done.` : "Stopped before this step ran.";
      end(run, "skipped", partly, now);
    }
    turn.status = "stopped";
    // Stopping never spends a Claude call.
    await finish(input, turn, state, false);
    return { turn, state };
  }

  const index = turn.steps.findIndex(isOpen);
  if (index === -1) {
    await finish(input, turn, state, true);
    return { turn, state };
  }

  const routines = await runStep(input, turn, index, state);
  // Without Claude the closing note is instant, so it is written in the same unit as the last step.
  if (!turn.steps.some(isOpen) && !(input.llm && claudeAllowed(turn.id, state))) await finish(input, turn, state, false);
  return { turn, state, ...(routines ? { routines } : {}) };
}

/** A new turn's step runs, all pending. */
export function pendingRuns(steps: LucyTurn["steps"][number]["step"][]): LucyStepRun[] {
  return steps.map((step) => ({ step, status: "pending", cost: zeroCost() }));
}
