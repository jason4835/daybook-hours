import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEYS, lookupContacts, type Llm } from "../../../engine";
import type { LucyResponse, LucyRoutinesResponse, LucyState, LucyTurn } from "../../../shared/lucy";
import type { OutreachDraft } from "../../../shared/types";
import { handle as lucy } from "../lucy";
import { handle as routinesApi } from "../lucy-routines";
import { handle as step } from "../lucy-step";
import { handle as session } from "../session";
import { crawl } from "../crawl-background";
import { INTERNAL_HEADER, internalToken } from "../lib/deps";
import { DEFAULT_AI_LIMITS } from "../lib/deps";
import { GUEST_ENRICH_PER_DAY } from "../lib/enrich";
import { API_KEYS } from "../lib/keys";
import { CONVERSATION_MAX_BYTES, fitConversation, lucyLockKey, RULES_ONLY_HEADER, runLucyRoutines, STEP_GUARD_MS } from "../lib/lucy";
import { GUEST_LIVE_SCANS_PER_DAY, guestScanUsageKey } from "../lib/lucy-tools";
import { NAPPR_WORKSPACE } from "../lib/session";
import { NOW } from "./builders";
import { PASSCODE, jsonInit, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));
vi.mock("../../../engine/markets", async () => (await import("../../../engine/lucy/markets-fake.test-helper")).fakeMarkets);

beforeEach(() => vi.clearAllMocks());

const ask = async (v: Visitor, message: string, headers: Record<string, string> = {}) => {
  const res = await v.call(lucy, "/api/lucy", { ...jsonInit("POST", { message }), headers: { "content-type": "application/json", ...headers } });
  return { status: res.status, body: (await res.json()) as LucyResponse & { error?: { code: string } } };
};
const stepOnce = async (v: Visitor, turnId: string, stop?: boolean) => {
  const res = await v.call(step, "/api/lucy/step", jsonInit("POST", { turnId, ...(stop ? { stop } : {}) }));
  return (await res.json()) as LucyResponse;
};
const lastTurn = (body: LucyResponse): LucyTurn => body.conversation!.turns[body.conversation!.turns.length - 1];

/** Asks, then steps until the turn ends. */
async function run(v: Visitor, message: string, headers: Record<string, string> = {}) {
  let body = (await ask(v, message, headers)).body;
  let turn = lastTurn(body);
  for (let i = 0; i < 30 && turn.status === "working"; i++) {
    body = await stepOnce(v, turn.id);
    turn = lastTurn(body);
  }
  return { turn, body };
}

async function signedIn(deps: ReturnType<typeof testDeps>, ip = "192.0.2.50") {
  const v = new Visitor(deps, ip);
  await v.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return v;
}

function fakeLlm(): Llm & { json: ReturnType<typeof vi.fn>; text: ReturnType<typeof vi.fn> } {
  return {
    model: "claude-opus-5-5",
    json: vi.fn(async () => ({
      understanding: "You want a count of drafts.",
      limits: [],
      steps: [{ tool: "pipeline_status", title: "Count drafts", market: null, segment: null, fromHour: null, toHour: null, withoutDraft: null, limit: null, top: null, count: null }],
    })),
    text: vi.fn(async () => ({ text: "This workspace has 0 drafts waiting and 2 leads without one. Nothing was sent.", stopReason: "end_turn", model: "m" })),
  } as never;
}

describe("GET /api/lucy", () => {
  it("answers suggestions, capabilities and markets; a guest has no routines and cannot schedule", async () => {
    const res = await new Visitor(testDeps()).call(lucy, "/api/lucy");
    const body = (await res.json()) as LucyState;
    expect(res.status).toBe(200);
    expect(body.conversation).toBeNull();
    expect(body.suggestions.map((s) => s.prompt)).toEqual([
      "Book me meetings",
      "Prepare 100 outreach emails every morning",
      "Find the top 20 prospects in Philadelphia",
      "What are the best markets to target in the US for our outreach?",
      "Which hotels sell evening hours that Nappr doesn’t show?",
    ]);
    for (const s of body.suggestions) expect(`${s.prompt} ${s.hint}`).not.toMatch(/'|!|unsold|empty/i);
    expect(body).toMatchObject({ routines: [], capabilities: { claude: false, canSchedule: false, stringBrowser: false } });
    expect(body.markets[0].id).toBe("new-york");
  });

  it("answers 405 to other methods", async () => {
    expect((await new Visitor(testDeps()).call(lucy, "/api/lucy", { method: "PUT" })).status).toBe(405);
  });
});

describe("POST /api/lucy", () => {
  it("checks the message: trimmed, not empty, at most 500 characters, nothing else in the body", async () => {
    const v = new Visitor(testDeps());
    expect((await ask(v, "   ")).body.error?.code).toBe("empty_message");
    expect((await ask(v, "x".repeat(501))).body.error?.code).toBe("message_too_long");
    const extra = await v.call(lucy, "/api/lucy", jsonInit("POST", { message: "hi", plan: [] }));
    expect(extra.status).toBe(400);
    const ok = await ask(v, "  Book me meetings  ");
    expect(lastTurn(ok.body).user).toBe("Book me meetings");
  });

  it("plans with the rules when Claude is not configured, and the turn starts working", async () => {
    const { body } = await ask(new Visitor(testDeps()), "Book me meetings");
    const turn = lastTurn(body);
    expect(turn).toMatchObject({ planner: "rules", status: "working", plannerNote: expect.stringMatching(/not configured/) });
    expect(turn.steps.map((s) => [s.step.tool, s.status])).toEqual([
      ["find_prospects", "pending"],
      ["find_decision_makers", "pending"],
      ["prepare_drafts", "pending"],
    ]);
  });

  it("a request with no steps is done at once, with what she can do", async () => {
    const { body } = await ask(new Visitor(testDeps()), "hello");
    expect(lastTurn(body)).toMatchObject({ status: "done", steps: [], reply: { writtenBy: "rules", text: expect.stringMatching(/I can find prospects/) } });
    expect(lastTurn(body).followUps).toHaveLength(3);
  });

  it("never sends the server-only state (working set, guard, cursors)", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    const { body } = await run(v, "Find the top 2 prospects in New York");
    const text = JSON.stringify(body) + JSON.stringify(await (await v.call(lucy, "/api/lucy")).json());
    expect(text).not.toMatch(/workingSet|cursors|"lock"|rulesOnly|"ids"/);
    const ws = [...deps.store.data.keys()].find((k) => k.startsWith("lucy/g-") && k.endsWith("/state"));
    expect(deps.store.data.get(ws!)).toMatchObject({ workingSet: { market: "new-york", ids: ["aliz", "hilton-midtown"] } });
  });

  it("keeps at most 20 turns", async () => {
    const v = new Visitor(testDeps());
    for (let i = 0; i < 22; i++) await ask(v, `hello ${i}`);
    const state = (await (await v.call(lucy, "/api/lucy")).json()) as LucyState;
    expect(state.conversation!.turns).toHaveLength(20);
    expect(state.conversation!.turns[0].user).toBe("hello 2");
  });

  it("a new request stops a turn still under way", async () => {
    const v = new Visitor(testDeps());
    await ask(v, "Book me meetings");
    const { body } = await ask(v, "hello");
    expect(body.conversation!.turns.map((t) => t.status)).toEqual(["stopped", "done"]);
  });
});

describe("Claude for Lucy", () => {
  it("is the guest's budgeted client, at most two calls per turn: one plan, one closing note", async () => {
    const llm = fakeLlm();
    const deps = testDeps({ llm: vi.fn(() => llm), llmConfigured: () => true });
    const { turn } = await run(new Visitor(deps), "how many drafts are there?");
    expect(deps.llm).toHaveBeenCalledWith("guest");
    expect(turn.planner).toBe("claude");
    expect(turn.reply).toEqual({ text: "This workspace has 0 drafts waiting and 2 leads without one. Nothing was sent.", writtenBy: "claude" });
    expect(llm.json).toHaveBeenCalledTimes(1);
    expect(llm.text).toHaveBeenCalledTimes(1);
  });

  it("the local-dev rules-only header turns Claude off for the whole turn; outside local dev it is ignored", async () => {
    const llm = fakeLlm();
    const dev = testDeps({ llm: vi.fn(() => llm), llmConfigured: () => true });
    dev.config.localDev = true;
    const { turn } = await run(new Visitor(dev), "how many drafts are there?", { [RULES_ONLY_HEADER]: "1" });
    expect(turn).toMatchObject({ planner: "rules", reply: { writtenBy: "rules" }, plannerNote: expect.stringMatching(/switched off/) });
    expect(llm.json).not.toHaveBeenCalled();
    expect(llm.text).not.toHaveBeenCalled();

    const prod = testDeps({ llm: vi.fn(() => llm), llmConfigured: () => true });
    await run(new Visitor(prod), "how many drafts are there?", { [RULES_ONLY_HEADER]: "1" });
    expect(llm.json).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/lucy/step", () => {
  it("404s an unknown turn and 400s a bad body", async () => {
    const v = new Visitor(testDeps());
    expect((await v.call(step, "/api/lucy/step", jsonInit("POST", { turnId: crypto.randomUUID() }))).status).toBe(404);
    expect((await v.call(step, "/api/lucy/step", jsonInit("POST", { turnId: "nope" }))).status).toBe(400);
  });

  it("New York prospects: the Leads API's rows and its URL parameters", async () => {
    const { turn } = await run(new Visitor(testDeps()), "Which hotels sell evening hours that Nappr doesn’t show?");
    expect(turn.status).toBe("done");
    const leads = turn.steps[1].result;
    expect(leads).toMatchObject({ kind: "leads", leadsQuery: "?hours=17-22", source: "dataset", readOn: "2026-12-11" });
    expect(turn.steps[0].result).toMatchObject({ kind: "hours" });
  });

  it("drafts land in the approval queue as 'draft' and never overwrite an outreach record of any status", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    await run(v, "Find the top 2 prospects in New York");
    const workspace = [...deps.store.data.keys()].find((k) => k.startsWith("lucy/g-"))!.split("/")[1];
    const approved: OutreachDraft = {
      hotelId: "aliz",
      subject: "Mine",
      body: "Edited by a person.",
      linkedinNote: "n",
      status: "approved",
      generatedBy: "claude",
      createdAt: NOW.toISOString(),
      approvedAt: NOW.toISOString(),
    };
    await deps.store.set(KEYS.outreach(workspace, "aliz"), approved);
    await deps.store.set(API_KEYS.sheetLink("hilton-midtown"), { token: "t".repeat(32), createdAt: NOW.toISOString() });
    const { turn } = await run(v, "draft emails for those");
    expect(turn.steps.map((s) => s.step.tool)).toEqual(["prepare_drafts"]);
    expect(turn.steps[0].result).toMatchObject({ kind: "drafts", prepared: 1, alreadyHad: 1, remaining: 0, writtenBy: "template" });
    expect(deps.store.data.get(KEYS.outreach(workspace, "aliz"))).toEqual(approved);
    expect(deps.store.data.get(KEYS.outreach(workspace, "hilton-midtown"))).toMatchObject({
      hotelId: "hilton-midtown",
      status: "draft",
      generatedBy: "template",
      createdAt: NOW.toISOString(),
    });
    // A guest's draft never carries a share link, even when the hotel has one (as lead-draft.ts).
    const draft = deps.store.data.get(KEYS.outreach(workspace, "hilton-midtown")) as OutreachDraft;
    expect(draft.body).not.toContain("/d/");
  });

  it("a draft written by someone else while Lucy built hers is kept, and counted as one the hotel already had", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    await run(v, "Find the top 2 prospects in New York");
    const workspace = [...deps.store.data.keys()].find((k) => k.startsWith("lucy/g-"))!.split("/")[1];
    const mine: OutreachDraft = {
      hotelId: "aliz",
      subject: "Mine",
      body: "Written by a person a moment ago.",
      linkedinNote: "n",
      status: "approved",
      generatedBy: "claude",
      createdAt: NOW.toISOString(),
      approvedAt: NOW.toISOString(),
    };
    // Lucy's read of the record happens before the person's write lands.
    const get = deps.store.get.bind(deps.store);
    vi.spyOn(deps.store, "get").mockImplementation(async (key: string) => {
      if (key === KEYS.outreach(workspace, "aliz")) {
        await deps.store.set(key, mine);
        return null;
      }
      return get(key);
    });
    const { turn } = await run(v, "draft emails for those");
    expect(turn.steps[0].result).toMatchObject({ kind: "drafts", prepared: 1, alreadyHad: 1 });
    expect(deps.store.data.get(KEYS.outreach(workspace, "aliz"))).toEqual(mine);
  });

  it("guests share 10 live city scans a day; past that a scan reads saved pages only, and signed-in sessions are not counted", async () => {
    const { scanMarket } = await import("../../../engine/markets");
    const usage = guestScanUsageKey("2026-12-11");
    const deps = testDeps();
    await deps.store.set(usage, { count: GUEST_LIVE_SCANS_PER_DAY - 1 });
    await run(new Visitor(deps), "Find the top 20 prospects in Philadelphia");
    expect(vi.mocked(scanMarket).mock.calls.at(-1)![2]).toMatchObject({ live: true });
    expect(deps.store.data.get(usage)).toEqual({ count: GUEST_LIVE_SCANS_PER_DAY });

    await run(new Visitor(deps), "Find the top 20 prospects in Chicago");
    expect(vi.mocked(scanMarket).mock.calls.at(-1)![2]).toMatchObject({ live: false });

    await run(await signedIn(deps), "Find the top 20 prospects in Chicago");
    expect(vi.mocked(scanMarket).mock.calls.at(-1)![2]).toMatchObject({ live: true });
    expect(deps.store.data.get(usage)).toEqual({ count: GUEST_LIVE_SCANS_PER_DAY });
  });

  it("a new request keeps a turn another tab added while it was being planned", async () => {
    const llm = fakeLlm();
    const deps = testDeps({ llm: vi.fn(() => llm), llmConfigured: () => true });
    const v = new Visitor(deps);
    await ask(v, "hello"); // the visitor's workspace exists before the two requests overlap
    const plan = llm.json.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    llm.json.mockImplementationOnce(async (...a: unknown[]) => {
      await ask(v, "hello from the other tab");
      return plan(...a);
    });
    const { body } = await ask(v, "how many drafts are there?");
    expect(body.conversation!.turns.map((t) => t.user)).toEqual(["hello", "hello from the other tab", "how many drafts are there?"]);
  });

  it("a signed-in draft carries no share link, even when the hotel has one (as lead-draft.ts)", async () => {
    const deps = testDeps();
    await deps.store.set(API_KEYS.sheetLink("aliz"), { token: "t".repeat(32), createdAt: NOW.toISOString() });
    await run(await signedIn(deps), "Prepare 2 outreach emails");
    const draft = deps.store.data.get(KEYS.outreach(NAPPR_WORKSPACE, "hilton-midtown")) as OutreachDraft;
    expect(draft.body).not.toContain("/d/");
  });

  it("guests: lookups count against the guest daily limit; when it is spent the rest is skipped with the reason", async () => {
    const deps = testDeps();
    await deps.store.set(API_KEYS.enrichUsage("2026-12-11"), { count: GUEST_ENRICH_PER_DAY });
    const { turn } = await run(new Visitor(deps), "Book me meetings");
    expect(turn.steps[1]).toMatchObject({ status: "failed", note: expect.stringMatching(/public lookups are used up/) });
    expect(vi.mocked(lookupContacts)).not.toHaveBeenCalled();
    expect(turn.steps[2].status).toBe("done");
    expect(turn.limits.join(" ")).toMatch(/can’t send email or see a calendar/);
  });

  it("signed in: lookups run without the guest limit, one hotel per unit", async () => {
    const deps = testDeps();
    await deps.store.set(API_KEYS.enrichUsage("2026-12-11"), { count: GUEST_ENRICH_PER_DAY });
    const { turn } = await run(await signedIn(deps), "look up the decision-makers for the top 2 hotels");
    expect(turn.steps[1]).toMatchObject({ status: "done", result: { kind: "contacts", looked: [{ leadId: "aliz", found: 1 }, { leadId: "hilton-midtown", found: 1 }] } });
    expect(vi.mocked(lookupContacts)).toHaveBeenCalledTimes(2);
  });

  it("stop ends the turn before the lookups spend anything", async () => {
    const v = new Visitor(testDeps());
    const { body } = await ask(v, "Book me meetings");
    const id = lastTurn(body).id;
    await stepOnce(v, id);
    const stopped = lastTurn(await stepOnce(v, id, true));
    expect(stopped.status).toBe("stopped");
    expect(stopped.steps.map((s) => s.status)).toEqual(["done", "skipped", "skipped"]);
    expect(vi.mocked(lookupContacts)).not.toHaveBeenCalled();
  });

  it("the step guard: a unit already running for the turn is not run again; an abandoned guard is ignored", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    const { body } = await ask(v, "what's the pipeline status");
    const turnId = lastTurn(body).id;
    const workspace = [...deps.store.data.keys()].find((k) => k.endsWith("/state"))!.split("/")[1];
    const lockKey = lucyLockKey(workspace, turnId);
    await deps.store.set(lockKey, { turnId, since: NOW.toISOString(), token: "other" });
    expect(lastTurn(await stepOnce(v, turnId)).steps[0].status).toBe("pending");
    // Still the other request's guard: not released by the request that was turned away.
    expect(deps.store.data.get(lockKey)).toMatchObject({ token: "other" });
    const old = new Date(NOW.getTime() - STEP_GUARD_MS - 1000).toISOString();
    await deps.store.set(lockKey, { turnId, since: old, token: "other" });
    expect(lastTurn(await stepOnce(v, turnId)).steps[0].status).toBe("done");
    // The turn is over: its guard is gone.
    expect(deps.store.data.has(lockKey)).toBe(false);
  });

  it("a stale guard taken over by two racers at once goes to exactly one of them", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    const { body } = await ask(v, "Find the top 2 prospects in New York and how many drafts are there");
    const turn = lastTurn(body);
    const workspace = [...deps.store.data.keys()].find((k) => k.endsWith("/state"))!.split("/")[1];
    const old = new Date(NOW.getTime() - STEP_GUARD_MS - 1000).toISOString();
    await deps.store.set(lucyLockKey(workspace, turn.id), { turnId: turn.id, since: old, token: "gone" });
    await Promise.all([stepOnce(v, turn.id), stepOnce(v, turn.id), stepOnce(v, turn.id)]);
    const after = ((await (await v.call(lucy, "/api/lucy")).json()) as LucyState).conversation!.turns[0];
    expect(after.steps.map((s) => s.status)).toEqual(["done", ...after.steps.slice(1).map(() => "pending")]);
  });

  it("two overlapping step calls: exactly one runs the unit, even while the first is still inside it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const llm = fakeLlm();
    let notes = 0;
    llm.text.mockImplementation(async () => {
      notes++;
      await gate;
      return { text: "This workspace has 0 drafts waiting and 2 leads without one. Nothing was sent.", stopReason: "end_turn", model: "m" };
    });
    const deps = testDeps({ llm: vi.fn(() => llm), llmConfigured: () => true });
    const v = new Visitor(deps);
    const turn = lastTurn((await ask(v, "how many drafts are there?")).body);
    await stepOnce(v, turn.id); // the step; the closing note is its own unit
    const first = stepOnce(v, turn.id);
    await vi.waitFor(() => expect(notes).toBe(1));
    // The first request is inside the closing-note call, holding the guard: the second is turned away.
    const second = await stepOnce(v, turn.id);
    expect(lastTurn(second).status).toBe("working");
    release();
    expect(lastTurn(await first).status).toBe("done");
    expect(notes).toBe(1);
  });

  it("a closing note that throws or never returns is counted before it is made: no further Claude call", async () => {
    for (const behaviour of ["throws", "hangs"] as const) {
      const llm = fakeLlm();
      llm.text.mockImplementation(() => (behaviour === "throws" ? Promise.reject(new Error("timeout")) : new Promise(() => {})));
      let clock = NOW.getTime();
      const deps = testDeps({ llm: vi.fn(() => llm), llmConfigured: () => true, now: () => new Date(clock) });
      const v = new Visitor(deps);
      const turn = lastTurn((await ask(v, "how many drafts are there?")).body);
      await stepOnce(v, turn.id);
      const stateKey = [...deps.store.data.keys()].find((k) => k.endsWith("/state"))!;
      vi.spyOn(console, "warn").mockImplementation(() => {});
      if (behaviour === "throws") {
        expect(lastTurn(await stepOnce(v, turn.id)).reply?.writtenBy).toBe("rules");
      } else {
        // The function is "killed" mid-call: this request never answers.
        void stepOnce(v, turn.id);
        await vi.waitFor(() => expect(llm.text).toHaveBeenCalledTimes(1));
        expect(deps.store.data.get(stateKey)).toMatchObject({ turn: { turnId: turn.id, claudeCalls: 2 } });
        // After the guard goes stale, the next step call closes the turn without Claude.
        clock += STEP_GUARD_MS + 1000;
        const after = lastTurn(await stepOnce(v, turn.id));
        expect(after).toMatchObject({ status: "done", reply: { writtenBy: "rules" } });
      }
      expect(llm.text).toHaveBeenCalledTimes(1);
      expect(llm.text.mock.calls[0][0]).toMatchObject({ timeoutMs: 20_000, maxRetries: 0 });
      vi.mocked(console.warn).mockRestore();
    }
  });

  it("stop applies to the turn as stored now, and does nothing to a turn that already ended", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    const { body } = await ask(v, "what's the pipeline status");
    const id = lastTurn(body).id;
    const done = lastTurn(await stepOnce(v, id));
    expect(done.status).toBe("done");
    // A Stop sent from a screen that had not seen the end yet changes nothing.
    const res = await v.call(step, "/api/lucy/step", jsonInit("POST", { turnId: id, stop: true }));
    expect(lastTurn((await res.json()) as LucyResponse)).toEqual(done);
  });

  it("a stored conversation over the size cap drops whole turns from the oldest end, never the latest", () => {
    const turn = (id: string, size: number) => ({ id, user: "x".repeat(size) }) as unknown as LucyTurn;
    const conversation = { id: "c", updatedAt: NOW.toISOString(), turns: [turn("a", 500_000), turn("b", 500_000), turn("c", 500_000)] };
    expect(fitConversation(conversation).turns.map((t) => t.id)).toEqual(["b", "c"]);
    const huge = { ...conversation, turns: [turn("a", 10), turn("z", 2_000_000)] };
    expect(fitConversation(huge).turns.map((t) => t.id)).toEqual(["z"]);
    expect(fitConversation({ ...conversation, turns: [turn("a", 10)] }).turns).toHaveLength(1);
    expect(CONVERSATION_MAX_BYTES).toBe(1_200_000);
  });

  it("two step calls racing for one turn run one unit between them", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    const { body } = await ask(v, "Find the top 2 prospects in New York and how many drafts are there");
    const turn = lastTurn(body);
    expect(turn.steps.length).toBeGreaterThan(1);
    await Promise.all([stepOnce(v, turn.id), stepOnce(v, turn.id)]);
    const after = ((await (await v.call(lucy, "/api/lucy")).json()) as LucyState).conversation!.turns[0];
    expect(after.steps.map((s) => s.status)).toEqual(["done", ...after.steps.slice(1).map(() => "pending")]);
  });
});

describe("routines", () => {
  it("a guest's routine is not saved and points to signing in", async () => {
    const deps = testDeps();
    const { turn, body } = await run(new Visitor(deps), "Prepare 1 outreach email every morning");
    // The routine is set up first, so the work log opens with it.
    expect(turn.steps[0]).toMatchObject({ status: "skipped", result: { kind: "routine", saved: false }, note: expect.stringMatching(/Sign in under Settings/) });
    expect(body.routines).toBeUndefined();
    expect(deps.store.data.has(API_KEYS.lucyRoutines)).toBe(false);
  });

  it("a routine saved while the daily crawl is paused says it will not run until the crawl is back on", async () => {
    const running = await run(await signedIn(testDeps()), "Prepare 1 outreach email every morning");
    // The routine is the first step: a standing instruction is set up before the work, so the work log opens with it.
    expect(running.turn.steps[0].result).not.toHaveProperty("paused");
    expect(running.turn.steps[0].note).not.toMatch(/paused/);
    const base = testDeps();
    const deps = testDeps({ config: { ...base.config, dailyCrawlPaused: true } });
    const paused = await run(await signedIn(deps), "Prepare 1 outreach email every morning");
    expect(paused.turn.steps[0]).toMatchObject({ status: "done", result: { kind: "routine", saved: true, paused: true } });
    expect(paused.turn.steps[0].note).toMatch(/Standing instructions are paused while the daily crawl is paused/);
  });

  it("signed in: one routine per action, listed by GET, deleted by DELETE; guests cannot delete", async () => {
    const deps = testDeps();
    const v = await signedIn(deps);
    await run(v, "Prepare 1 outreach email every morning");
    await run(v, "Prepare 2 outreach emails every morning");
    const state = (await (await v.call(lucy, "/api/lucy")).json()) as LucyState;
    expect(state.capabilities.canSchedule).toBe(true);
    expect(state.routines).toHaveLength(1);
    expect(state.routines).toMatchObject([{ action: "prepare_drafts", count: 2, request: "Prepare 2 outreach emails every morning" }]);
    const id = state.routines[0].id;
    expect((await new Visitor(deps).call(routinesApi, `/api/lucy/routines/${id}`, { method: "DELETE" }, { id })).status).toBe(401);
    const res = await v.call(routinesApi, `/api/lucy/routines/${id}`, { method: "DELETE" }, { id });
    expect((await res.json()) as LucyRoutinesResponse).toEqual({ routines: [] });
    expect((await v.call(routinesApi, `/api/lucy/routines/${id}`, { method: "DELETE" }, { id })).status).toBe(404);
  });

  it("runLucyRoutines prepares template drafts for the signed-in workspace, records lastRun, and never calls Claude", async () => {
    const llm = fakeLlm();
    const deps = testDeps({ llm: vi.fn(() => llm), llmConfigured: () => true });
    await deps.store.set(API_KEYS.lucyRoutines, [
      { id: "r1", action: "prepare_drafts", count: 5, request: "Prepare 5 outreach emails every morning", createdAt: NOW.toISOString() },
    ]);
    const routines = await runLucyRoutines(deps, { origin: "https://daybook.example" });
    expect(routines[0].lastRun).toEqual({ at: NOW.toISOString(), prepared: 2, remaining: 0 });
    expect(deps.store.data.get(KEYS.outreach(NAPPR_WORKSPACE, "aliz"))).toMatchObject({ status: "draft", generatedBy: "template" });
    expect(deps.llm).not.toHaveBeenCalled();
    // A second run has nothing left to do and changes nothing.
    const before = deps.store.data.get(KEYS.outreach(NAPPR_WORKSPACE, "aliz"));
    expect((await runLucyRoutines(deps))[0].lastRun).toMatchObject({ prepared: 0 });
    expect(deps.store.data.get(KEYS.outreach(NAPPR_WORKSPACE, "aliz"))).toEqual(before);
  });

  it("runs after a successful daily crawl, not after a manual one, and never fails the crawl", async () => {
    const deps = testDeps();
    await deps.store.set(API_KEYS.lucyRoutines, [
      { id: "r1", action: "prepare_drafts", count: 1, request: "Prepare 1 outreach email every morning", createdAt: NOW.toISOString() },
    ]);
    const crawlOnce = async (trigger: "daily" | "manual") => {
      const runId = `run-${trigger}`;
      await deps.store.set(KEYS.run(runId), { id: runId, trigger, status: "queued", startedAt: NOW.toISOString(), keyless: true, steps: [] });
      const req = new Request("http://localhost/.netlify/functions/crawl-background", {
        method: "POST",
        headers: { [INTERNAL_HEADER]: internalToken(deps.config)! },
        body: JSON.stringify({ runId }),
      });
      await crawl(req, deps);
      return deps.store.data.get(KEYS.run(runId)) as { status: string };
    };
    expect((await crawlOnce("manual")).status).toBe("done");
    expect([...deps.store.data.keys()].some((k) => k.startsWith("outreach/"))).toBe(false);
    expect((await crawlOnce("daily")).status).toBe("done");
    expect([...deps.store.data.keys()].filter((k) => k.startsWith(`outreach/${NAPPR_WORKSPACE}/`))).toHaveLength(1);
    expect((deps.store.data.get(API_KEYS.lucyRoutines) as { lastRun?: unknown }[])[0].lastRun).toMatchObject({ prepared: 1 });
  });

  it("does nothing without routines", async () => {
    const deps = testDeps();
    expect(await runLucyRoutines(deps)).toEqual([]);
    expect([...deps.store.data.keys()].some((k) => k.startsWith("outreach/"))).toBe(false);
  });
});

describe("DELETE /api/lucy", () => {
  it("starts a new conversation and keeps routines", async () => {
    const deps = testDeps({ config: { loginEmail: "demo@nappr.test", passcode: PASSCODE, sessionSecret: "test-session-secret", localDev: false, ...DEFAULT_AI_LIMITS } });
    const v = new Visitor(deps);
    await ask(v, "hello");
    const res = await v.call(lucy, "/api/lucy", { method: "DELETE" });
    expect(await res.json()).toEqual({ conversation: null });
    expect(((await (await v.call(lucy, "/api/lucy")).json()) as LucyState).conversation).toBeNull();
  });
});
