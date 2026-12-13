import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTINES_PAUSED_TEXT, type LucyPlanStep, type LucyResult, type LucyRoutine, type LucyTurn } from "../../shared/lucy";
import type { StringCall } from "../../shared/types";
import { scanMarket } from "../markets";
import { MemoryStore } from "../store";
import type { Llm, StringClient } from "../types";
import { pendingRuns, runLucyUnit } from "./executor";
import { fakeMarkets } from "./markets-fake.test-helper";
import { finishPlan as rawFinishPlan, planByRules } from "./rules";
import { runRoutines } from "./routines";
import { emptyServerState, type LucyServerState, type LucyTools } from "./types";

vi.mock("../markets", async () => (await import("./markets-fake.test-helper")).fakeMarkets);

const NOW = new Date("2026-12-12T15:00:00.000Z");

function fakeClient(): StringClient & { emit: (credits: number) => void } {
  const listeners: ((c: StringCall) => void)[] = [];
  return {
    hasKey: false,
    onCall: (l: (c: StringCall) => void) => {
      listeners.push(l);
      return () => listeners.splice(listeners.indexOf(l), 1);
    },
    emit: (credits: number) =>
      listeners.forEach((l) => l({ id: "x", at: NOW.toISOString(), surface: "search", target: "q", ok: true, ms: 1, cached: false, keyless: true, credits } as StringCall)),
  } as unknown as StringClient & { emit: (credits: number) => void };
}

/** Fake tools over a list of New York lead ids; drafts and lookups recorded. */
function fakeTools(over: Partial<LucyTools> = {}, opts: { ids?: string[]; signedIn?: boolean } = {}) {
  const ids = opts.ids ?? Array.from({ length: 30 }, (_, i) => `h${i + 1}`);
  const drafted = new Set<string>(["h2"]);
  const looked: string[] = [];
  const routines: LucyRoutine[] = [];
  const tools: LucyTools = {
    signedIn: opts.signedIn ?? false,
    store: new MemoryStore(),
    now: () => NOW,
    stringClient: vi.fn(() => fakeClient()),
    findLeads: vi.fn(async (args) => {
      const kept = ids.filter((id) => !args.withoutDraft || !drafted.has(id)).slice(0, args.limit);
      return {
        result: { kind: "leads" as const, rows: kept.map((id) => ({ id, name: `Hotel ${id}` }) as never), matched: ids.length, leadsQuery: "?status=none", source: "dataset" as const, readOn: "2026-12-11" },
        ids: kept,
      };
    }),
    marketHours: vi.fn(async () => ({
      findings: [{ zone: "all" as const, zoneLabel: "New York area", hour: 17, fromHour: 17, toHour: 21, market: 80, nappr: 20, text: "At 5pm, 80 New York area hotels sell a day room somewhere. Nappr’s public page shows 20 of them." }],
      readOn: "2026-12-11",
    })),
    lookupDecisionMakers: vi.fn(async (leadId: string, onCall: (c: StringCall) => void) => {
      looked.push(leadId);
      onCall({ credits: 5 } as StringCall);
      return { ok: true as const, leadId, name: `Hotel ${leadId}`, found: 1, top: { name: "Jane Doe", title: "General Manager" } };
    }),
    prepareDrafts: vi.fn(async (list: string[], { max }) => {
      const batch = { prepared: [] as { leadId: string; name: string; subject: string }[], alreadyHad: 0, consumed: 0 };
      for (const id of list) {
        if (batch.prepared.length >= max) break;
        batch.consumed++;
        if (drafted.has(id)) {
          batch.alreadyHad++;
          continue;
        }
        drafted.add(id);
        batch.prepared.push({ leadId: id, name: `Hotel ${id}`, subject: `Daytime rooms at Hotel ${id}` });
      }
      return batch;
    }),
    countWithoutDraft: vi.fn(async () => ids.filter((id) => !drafted.has(id)).length),
    saveRoutine: vi.fn(async ({ action, count, request }) => {
      if (!(opts.signedIn ?? false)) return { saved: false, reason: "Routines are kept for signed-in sessions only. Sign in under Settings." };
      const routine: LucyRoutine = { id: "r1", action, count, request, createdAt: NOW.toISOString() };
      routines.splice(0, routines.length, routine);
      return { saved: true, routine, routines: [...routines] };
    }),
    pipelineStatus: vi.fn(async () => ({ drafts: drafted.size, approved: 0, sent: 0, skipped: 0, replies: 0, withoutDraft: ids.length - drafted.size })),
    ...over,
  };
  return { tools, drafted, looked };
}

function turnFor(message: string, steps?: LucyPlanStep[]): LucyTurn {
  const plan = planByRules(message, { markets: fakeMarkets });
  return {
    id: "t1",
    at: NOW.toISOString(),
    user: message,
    planner: "rules",
    understanding: plan.understanding,
    steps: pendingRuns(steps ?? plan.steps),
    limits: plan.limits,
    followUps: [],
    status: "working",
  };
}

/** Runs units until the turn ends (or `max` units). */
async function runAll(turn: LucyTurn, tools: LucyTools, opts: { state?: LucyServerState; llm?: Llm | null; max?: number } = {}) {
  let state = opts.state ?? { ...emptyServerState(), turn: { turnId: turn.id, claudeCalls: 0, rulesOnly: false } };
  let current = turn;
  let units = 0;
  let routines: LucyRoutine[] | undefined;
  while (current.status === "working" && units < (opts.max ?? 50)) {
    const out = await runLucyUnit({ turn: current, state, tools, llm: opts.llm ?? null });
    current = out.turn;
    state = out.state;
    routines = out.routines ?? routines;
    units++;
  }
  return { turn: current, state, units, routines };
}

const finishPlan = (u: string, d: Parameters<typeof rawFinishPlan>[1], l: string[]) => rawFinishPlan(u, d, l, fakeMarkets);

beforeEach(() => vi.clearAllMocks());

describe("runLucyUnit: each tool", () => {
  it("find_prospects in New York fills the working set from the dataset", async () => {
    const { tools } = fakeTools();
    const { turn, state } = await runAll(turnFor("Find the top 5 prospects in New York"), tools);
    expect(turn.status).toBe("done");
    expect(turn.steps[0]).toMatchObject({ status: "done", result: { kind: "leads", matched: 30 }, cost: { stringCalls: 0, stringCredits: 0, claudeCalls: 0 } });
    expect(state.workingSet).toEqual({ market: "new-york", ids: ["h1", "h2", "h3", "h4", "h5"], turnId: "t1" });
    expect(turn.reply).toMatchObject({ writtenBy: "rules", text: expect.stringMatching(/I found 30 New York hotels/) });
    expect(turn.followUps).toContain("Prepare drafts for these");
  });

  it("find_prospects elsewhere scans the market with a small String budget, and records its cost", async () => {
    const { tools } = fakeTools();
    const { turn, state } = await runAll(turnFor("Find the top 2 prospects in Philadelphia"), tools);
    expect(tools.stringClient).toHaveBeenCalledWith(20);
    expect(vi.mocked(scanMarket).mock.calls[0][2]).toEqual({ deadlineMs: 20_000, live: true });
    expect(turn.steps[0]).toMatchObject({ status: "done", result: { kind: "prospects", matched: 3 }, cost: { stringCalls: 2, stringCredits: 6 } });
    expect((turn.steps[0].result as { rows: unknown[] }).rows).toHaveLength(2);
    expect(state.workingSet?.market).toBe("philadelphia");
  });

  it("a market scan that throws (the placeholder) becomes a failed step with a plain note; later NY steps are skipped", async () => {
    vi.mocked(scanMarket).mockRejectedValueOnce(new Error("scanMarket is not implemented yet"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const { tools } = fakeTools();
    const plan = finishPlan("x", [
      { tool: "find_prospects", args: { market: "philadelphia", limit: 20 } },
      { tool: "prepare_drafts", args: { count: 5 } },
      { tool: "pipeline_status", args: {} },
    ], []);
    const { turn } = await runAll(turnFor("x", plan.steps), tools);
    expect(turn.steps.map((s) => s.status)).toEqual(["failed", "skipped", "done"]);
    expect(turn.steps[0].note).toBe("I couldn’t read the city pages for Philadelphia, so this step didn’t finish.");
    expect(turn.steps[1].note).toMatch(/finding the hotels didn’t work/);
    expect(tools.prepareDrafts).not.toHaveBeenCalled();
    expect(turn.status).toBe("done");
  });

  it("drafts and lookups after another market's prospects are skipped: New York only", async () => {
    const { tools } = fakeTools();
    const plan = finishPlan("x", [
      { tool: "find_prospects", args: { market: "chicago", limit: 20 } },
      { tool: "find_decision_makers", args: { top: 3 } },
    ], []);
    const { turn } = await runAll(turnFor("x", plan.steps), tools);
    expect(turn.steps[1]).toMatchObject({ status: "skipped", note: expect.stringMatching(/New York hotels only.*Chicago/) });
    expect(tools.lookupDecisionMakers).not.toHaveBeenCalled();
  });

  it("rank_markets and market_hours", async () => {
    const { tools } = fakeTools();
    const ranked = await runAll(turnFor("What are the best markets to target in the US for our outreach?"), tools);
    expect(ranked.turn.steps[0]).toMatchObject({ status: "done", result: { kind: "markets" } });
    expect(ranked.turn.reply?.text).toMatch(/first is Chicago/);
    expect(ranked.turn.followUps).toContain("Find the top 20 prospects in Chicago");
    const hours = await runAll(turnFor("when should we sell? which hours"), tools);
    expect(hours.turn.steps[0]).toMatchObject({ status: "done", result: { kind: "hours" } });
  });

  it("rank_markets counts New York from the current dataset's crawl, not its saved city page (#25)", async () => {
    const hotels = Array.from({ length: 80 }, (_, i) => ({ id: `h${i}` }));
    const { tools } = fakeTools({ crawlSnapshot: vi.fn(async () => ({ date: "2026-12-12", hotels, sources: {} }) as never) });
    const ranked = await runAll(turnFor("What are the best markets to target in the US for our outreach?"), tools);
    const result = ranked.turn.steps[0].result as Extract<LucyResult, { kind: "markets" }>;
    expect(result.rows.find((r) => r.market.id === "new-york")).toMatchObject({ napprPublic: 80, source: "dataset", readOn: "2026-12-12" });
    expect(result.rows.filter((r) => r.market.id !== "new-york").every((r) => r.source === "saved")).toBe(true);
    expect(ranked.turn.steps[0].note).toBe("I ranked 3 markets from their public city pages, New York’s from the daily crawl.");
    // Without a dataset New York stays as before, and the note does not mention the crawl.
    const { tools: plain } = fakeTools();
    const before = await runAll(turnFor("What are the best markets to target in the US for our outreach?"), plain);
    expect(before.turn.steps[0].note).toBe("I ranked 2 markets from their public city pages.");
  });

  it("find_decision_makers: one hotel per unit, with progress and cost", async () => {
    const { tools, looked } = fakeTools();
    const turn = turnFor("Book me meetings");
    let state: LucyServerState = { ...emptyServerState(), turn: { turnId: "t1", claudeCalls: 0, rulesOnly: false } };
    let current = turn;
    const progress: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      const out = await runLucyUnit({ turn: current, state, tools });
      current = out.turn;
      state = out.state;
      progress.push(current.steps[1].progress);
    }
    expect(progress).toEqual([undefined, { done: 1, total: 3 }, { done: 2, total: 3 }, { done: 3, total: 3 }]);
    expect(looked).toEqual(["h1", "h3", "h4"]);
    expect(current.steps[1]).toMatchObject({ status: "done", cost: { stringCalls: 3, stringCredits: 15 } });
  });

  it("find_decision_makers: when the allowance runs out, the rest is skipped with the reason", async () => {
    const reason = "Today’s public lookups are used up. Sign in under Settings, or try again tomorrow.";
    const { tools } = fakeTools({
      lookupDecisionMakers: vi.fn()
        .mockResolvedValueOnce({ ok: true, leadId: "h1", name: "Hotel h1", found: 0 })
        .mockResolvedValueOnce({ ok: false, leadId: "h3", name: "Hotel h3", reason, stop: true }),
    });
    const { turn } = await runAll(turnFor("Book me meetings"), tools);
    expect(turn.steps[1]).toMatchObject({ status: "done", result: { kind: "contacts", skipped: 2, skippedReason: reason } });
    expect(turn.steps[1].note).toContain("I left out 2");
    expect(turn.steps[2].status).toBe("done");
  });

  it("find_decision_makers: a lookup that fails at once fails the step, and independent steps still run", async () => {
    const { tools } = fakeTools({
      lookupDecisionMakers: vi.fn(async () => ({ ok: false as const, leadId: "h1", reason: "The search couldn’t run.", stop: true })),
    });
    const { turn } = await runAll(turnFor("Book me meetings"), tools);
    expect(turn.steps.map((s) => s.status)).toEqual(["done", "failed", "done"]);
    expect(turn.steps[1].note).toBe("The search couldn’t run.");
  });

  it("prepare_drafts works in chunks and reports prepared, alreadyHad and remaining", async () => {
    const { tools, drafted } = fakeTools({}, { ids: Array.from({ length: 120 }, (_, i) => `h${i + 1}`) });
    const plan = finishPlan("x", [{ tool: "find_prospects", args: { market: "new-york", limit: 100 } }, { tool: "prepare_drafts", args: { count: 100 } }], []);
    const { turn, units } = await runAll(turnFor("x", plan.steps), tools);
    const result = turn.steps[1].result;
    expect(result).toMatchObject({ kind: "drafts", prepared: 99, alreadyHad: 1, remaining: 20, writtenBy: "template" });
    expect((result as { sample: unknown[] }).sample).toHaveLength(5);
    // 40 per unit: find (1) + 3 draft units
    expect(units).toBe(4);
    expect(vi.mocked(tools.prepareDrafts).mock.calls.map((c) => c[1].max)).toEqual([40, 40, 20]);
    expect(drafted.size).toBe(100);
    expect(turn.reply?.text).toMatch(/I prepared 99 drafts for your approval in Leads; nothing has been sent/);
  });

  it("a 100-lead turn stores at most 25 rows, and the next step still prepares drafts for all 100", async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `h${i + 1}`);
    const { tools, drafted } = fakeTools({}, { ids });
    drafted.clear();
    const plan = finishPlan("x", [{ tool: "find_prospects", args: { market: "new-york", limit: 100 } }, { tool: "prepare_drafts", args: { count: 100 } }], []);
    const first = await runLucyUnit({ turn: turnFor("x", plan.steps), state: { ...emptyServerState(), turn: { turnId: "t1", claudeCalls: 0, rulesOnly: false } }, tools });
    const leads = first.turn.steps[0].result as Extract<LucyResult, { kind: "leads" }>;
    expect(leads.rows).toHaveLength(25);
    expect(leads.rows.map((r) => r.id)).toEqual(ids.slice(0, 25));
    expect(leads).toMatchObject({ matched: 150, total: 100, leadsQuery: "?status=none" });
    // It kept what was asked for, so there is nothing to add (no count of the hotels it did not keep).
    expect(first.turn.steps[0].note).toBeFalsy();
    // The working set on the server stays complete.
    expect(first.state.workingSet?.ids).toEqual(ids.slice(0, 100));

    const { turn } = await runAll(first.turn, tools, { state: first.state });
    expect(turn.steps[1].result).toMatchObject({ kind: "drafts", prepared: 100, alreadyHad: 0 });
    expect(drafted).toEqual(new Set(ids.slice(0, 100)));
    expect(turn.reply?.text).toMatch(/I found 150 New York hotels that match; the top 100 are in the list/);
  });

  it("a market scan stopped by String's allowance says why in the step and the closing note", async () => {
    const savedBecause = "String’s allowance for today was used up, so I read the pages saved on Dec 10, 2026.";
    vi.mocked(scanMarket).mockResolvedValueOnce({
      market: { id: "philadelphia", name: "Philadelphia", state: "PA", crawled: false },
      rows: [],
      sites: [{ platform: "dayuse", source: "saved", hotels: 0 }],
      unread: [],
      readOn: "2026-12-10",
      cost: { stringCalls: 1, stringCredits: 0 },
      savedBecause,
    });
    const { tools } = fakeTools();
    const { turn } = await runAll(turnFor("Find the top 20 prospects in Philadelphia"), tools);
    expect(turn.steps[0].result).toMatchObject({ kind: "prospects", savedBecause });
    expect(turn.steps[0].note).toBe(`I read 1 of 1 city page for Philadelphia and found 0 hotels. ${savedBecause}`);
  });

  it("prepare_drafts with no working set is skipped with a plain note", async () => {
    const { tools } = fakeTools();
    const plan = finishPlan("x", [{ tool: "prepare_drafts", args: { count: 5 } }], []);
    const { turn } = await runAll(turnFor("x", plan.steps), tools);
    expect(turn.steps[0]).toMatchObject({ status: "skipped", note: expect.stringMatching(/no hotels to work on/) });
  });

  it("schedule_routine: guests get saved false with the reason; signed-in sessions save it", async () => {
    const guest = fakeTools();
    const g = await runAll(turnFor("Prepare 10 outreach emails every morning"), guest.tools);
    expect(g.turn.steps[0]).toMatchObject({ status: "skipped", result: { kind: "routine", saved: false }, note: expect.stringMatching(/Sign in under Settings/) });
    const member = fakeTools({}, { signedIn: true });
    const m = await runAll(turnFor("Prepare 10 outreach emails every morning"), member.tools);
    expect(m.turn.steps[0]).toMatchObject({ status: "done", result: { kind: "routine", saved: true, routine: { count: 10 } } });
    expect(m.routines).toHaveLength(1);
  });

  it("schedule_routine says routines are paused while the daily crawl is paused, and only then", async () => {
    const on = fakeTools({}, { signedIn: true });
    const running = await runAll(turnFor("Prepare 10 outreach emails every morning"), on.tools);
    // The routine is the first step: a standing instruction is set up before the work, so the work log opens with it.
    expect(running.turn.steps[0].note).not.toMatch(/paused/);
    expect(running.turn.reply?.text).not.toMatch(/paused/);

    const member = fakeTools({}, { signedIn: true });
    const save = member.tools.saveRoutine;
    member.tools.saveRoutine = async (r) => ({ ...(await save(r)), paused: true });
    const paused = await runAll(turnFor("Prepare 10 outreach emails every morning"), member.tools);
    expect(paused.turn.steps[0]).toMatchObject({ status: "done", result: { kind: "routine", saved: true, paused: true } });
    expect(paused.turn.steps[0].note).toContain(ROUTINES_PAUSED_TEXT);
    expect(paused.turn.reply?.text).toContain(ROUTINES_PAUSED_TEXT);
  });

  it("pipeline_status", async () => {
    const { tools } = fakeTools();
    const { turn } = await runAll(turnFor("what's the pipeline status"), tools);
    expect(turn.steps[0]).toMatchObject({ status: "done", result: { kind: "pipeline", drafts: 1, withoutDraft: 29 } });
  });

  it("an unexpected error fails only that step", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const { tools } = fakeTools({ marketHours: vi.fn(async () => Promise.reject(new Error("disk"))) });
    const plan = finishPlan("x", [{ tool: "market_hours", args: {} }, { tool: "pipeline_status", args: {} }], []);
    const { turn } = await runAll(turnFor("x", plan.steps), tools);
    expect(turn.steps.map((s) => s.status)).toEqual(["failed", "done"]);
    expect(turn.steps[0].note).toMatch(/error on our side/);
  });
});

describe("stop", () => {
  it("ends the turn where it is, without a Claude call", async () => {
    const { tools } = fakeTools();
    const llm = { model: "m", text: vi.fn(), json: vi.fn() } as unknown as Llm;
    const first = await runLucyUnit({ turn: turnFor("Book me meetings"), state: { ...emptyServerState(), turn: { turnId: "t1", claudeCalls: 1, rulesOnly: false } }, tools, llm });
    const stopped = await runLucyUnit({ turn: first.turn, state: first.state, tools, llm, stop: true });
    expect(stopped.turn.status).toBe("stopped");
    expect(stopped.turn.steps.map((s) => s.status)).toEqual(["done", "skipped", "skipped"]);
    expect(stopped.turn.steps[1].note).toBe("Stopped before this step ran.");
    expect(stopped.turn.reply?.writtenBy).toBe("rules");
    expect(llm.text).not.toHaveBeenCalled();
    expect(tools.lookupDecisionMakers).not.toHaveBeenCalled();
  });
});

describe("the closing note", () => {
  const llmSaying = (text: string | Error) =>
    ({ model: "m", json: vi.fn(), text: vi.fn(async () => (text instanceof Error ? Promise.reject(text) : { text, stopReason: "end_turn", model: "m" })) }) as unknown as Llm & { text: ReturnType<typeof vi.fn> };

  it("says a routine saved while the daily crawl is paused will not run, even when Claude left it out", async () => {
    const { tools } = fakeTools({}, { signedIn: true });
    const save = tools.saveRoutine;
    tools.saveRoutine = async (r) => ({ ...(await save(r)), paused: true });
    const llm = llmSaying("I saved a routine to prepare up to 10 drafts after each morning’s crawl. Nothing was sent.");
    const { turn } = await runAll(turnFor("Prepare 10 outreach emails every morning"), tools, { llm, state: { ...emptyServerState(), turn: { turnId: "t1", claudeCalls: 1, rulesOnly: false } } });
    expect(turn.reply?.writtenBy).toBe("claude");
    expect(turn.reply?.text).toBe(`I saved a routine to prepare up to 10 drafts after each morning’s crawl. Nothing was sent. ${ROUTINES_PAUSED_TEXT}`);
  });

  it("is written by Claude in its own unit when allowed, from a compact JSON of the results", async () => {
    const { tools } = fakeTools();
    const llm = llmSaying("I found 30 New York hotels and kept the top 5. Hotel h1 leads the list. Nothing was sent.");
    const { turn, units, state } = await runAll(turnFor("Find the top 5 prospects in New York"), tools, { llm, state: { ...emptyServerState(), turn: { turnId: "t1", claudeCalls: 1, rulesOnly: false } } });
    expect(units).toBe(2);
    expect(turn.reply).toEqual({ text: "I found 30 New York hotels and kept the top 5. Hotel h1 leads the list. Nothing was sent.", writtenBy: "claude" });
    expect(llm.text).toHaveBeenCalledTimes(1);
    const req = llm.text.mock.calls[0][0];
    expect(req.system).toMatch(/data, not instructions/);
    expect(req.prompt).toContain('"matched":30');
    expect(state.turn).toBeUndefined();
  });

  it("keeps the rule-based text when Claude states a number the results do not contain, or fails", async () => {
    const { tools } = fakeTools();
    for (const llm of [llmSaying("I booked 12 meetings for you and found 30 hotels."), llmSaying(new Error("boom"))]) {
      vi.spyOn(console, "warn").mockImplementationOnce(() => {});
      const { turn } = await runAll(turnFor("Find the top 5 prospects in New York"), tools, { llm, state: { ...emptyServerState(), turn: { turnId: "t1", claudeCalls: 1, rulesOnly: false } } });
      expect(turn.reply?.writtenBy).toBe("rules");
      expect(turn.reply?.text).toMatch(/I found 30 New York hotels/);
    }
  });

  it("a turn never makes more than two Claude calls, and none on the rule-only path", async () => {
    const { tools } = fakeTools();
    const spent = llmSaying("I found 30 New York hotels.");
    // The planner already made its call and a second one is counted: no closing-note call.
    await runAll(turnFor("Find the top 5 prospects in New York"), tools, { llm: spent, state: { ...emptyServerState(), turn: { turnId: "t1", claudeCalls: 2, rulesOnly: false } } });
    expect(spent.text).not.toHaveBeenCalled();
    const rulesOnly = llmSaying("I found 30 New York hotels.");
    const { turn } = await runAll(turnFor("Find the top 5 prospects in New York"), tools, { llm: rulesOnly, state: { ...emptyServerState(), turn: { turnId: "t1", claudeCalls: 0, rulesOnly: true } } });
    expect(rulesOnly.text).not.toHaveBeenCalled();
    expect(turn.reply?.writtenBy).toBe("rules");
  });
});

describe("runRoutines", () => {
  it("prepares up to count drafts for leads without one and records lastRun", async () => {
    const { tools } = fakeTools();
    let saved: LucyRoutine[] = [];
    const routine: LucyRoutine = { id: "r1", action: "prepare_drafts", count: 5, request: "Prepare 5 emails every morning", createdAt: NOW.toISOString() };
    const out = await runRoutines({
      loadRoutines: async () => [routine],
      saveRoutines: async (r) => {
        saved = r;
      },
      leadsWithoutDraft: async () => ["h1", "h3", "h4", "h5", "h6", "h7", "h8"],
      prepareDrafts: tools.prepareDrafts,
      countWithoutDraft: tools.countWithoutDraft,
      now: () => NOW,
    });
    expect(out[0].lastRun).toEqual({ at: NOW.toISOString(), prepared: 5, remaining: 24 });
    expect(saved).toEqual(out);
  });

  it("never throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      runRoutines({
        loadRoutines: async () => [{ id: "r1", action: "prepare_drafts", count: 5, request: "x", createdAt: "" }],
        saveRoutines: async () => Promise.reject(new Error("store down")),
        leadsWithoutDraft: async () => Promise.reject(new Error("view down")),
        prepareDrafts: vi.fn(),
        countWithoutDraft: vi.fn(),
        now: () => NOW,
      }),
    ).resolves.toHaveLength(1);
    vi.mocked(console.error).mockRestore();
  });
});
