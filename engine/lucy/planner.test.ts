import { describe, expect, it, vi } from "vitest";
import { LUCY_LIMITS } from "../../shared/lucy";
import { LlmBudgetError } from "../llm";
import type { Llm, LlmJsonRequest } from "../types";
import { fakeMarkets } from "./markets-fake.test-helper";
import { normalisePlan as rawNormalise, PLAN_SCHEMA, planTurn as rawPlanTurn } from "./planner";
import type { PlanContext } from "./types";

vi.mock("../markets", async () => (await import("./markets-fake.test-helper")).fakeMarkets);

const step = (over: Record<string, unknown>) => ({
  tool: "find_prospects",
  title: "Find hotels",
  market: null,
  segment: null,
  fromHour: null,
  toHour: null,
  withoutDraft: null,
  limit: null,
  top: null,
  count: null,
  ...over,
});

function fakeLlm(json: (req: LlmJsonRequest) => Promise<unknown>): Llm & { json: ReturnType<typeof vi.fn> } {
  return { model: "claude-opus-5-5", text: vi.fn(), json: vi.fn(json) } as unknown as Llm & { json: ReturnType<typeof vi.fn> };
}

describe("PLAN_SCHEMA", () => {
  it("keeps to what structured outputs accept", () => {
    const text = JSON.stringify(PLAN_SCHEMA);
    for (const banned of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "multipleOf", "pattern"]) {
      expect(text).not.toContain(`"${banned}"`);
    }
    const objects: Record<string, unknown>[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node && typeof node === "object") {
        const o = node as Record<string, unknown>;
        if (o.type === "object") objects.push(o);
        Object.values(o).forEach(walk);
      }
    };
    walk(PLAN_SCHEMA);
    expect(objects.length).toBe(2);
    for (const o of objects) {
      expect(o.additionalProperties).toBe(false);
      expect([...(o.required as string[])].sort()).toEqual(Object.keys(o.properties as object).sort());
    }
  });
});

const normalisePlan = (raw: unknown) => rawNormalise(raw, fakeMarkets);
const planTurn = (m: string, ctx: PlanContext, llm: Parameters<typeof rawPlanTurn>[2]) => rawPlanTurn(m, { markets: fakeMarkets, ...ctx }, llm);

describe("planTurn", () => {
  it("uses Claude's plan when it validates, normalised", async () => {
    const llm = fakeLlm(async () => ({
      understanding: "You want the top 20 hotels in Philadelphia!",
      limits: [],
      steps: [step({ market: "Philadelphia", limit: 20, title: "Rank Philadelphia hotels" })],
    }));
    const out = await planTurn("find the top 20 prospects in philadelphia", { workingSet: { market: "new-york", size: 4 }, previousRequest: "Book me meetings" }, llm);
    expect(out.planner).toBe("claude");
    expect(out.plannerNote).toBeUndefined();
    expect(out.plan.understanding).toBe("You want the top 20 hotels in Philadelphia.");
    expect(out.plan.steps).toEqual([{ id: "s1", tool: "find_prospects", args: { market: "philadelphia", limit: 20 }, title: "Rank Philadelphia hotels" }]);
    expect(llm.json).toHaveBeenCalledTimes(1);
    const req = llm.json.mock.calls[0][0] as LlmJsonRequest;
    // The request goes in as delimited data, with the previous request and the working set's size.
    expect(req.prompt).toContain("<request>\nfind the top 20 prospects in philadelphia\n</request>");
    expect(req.prompt).toContain("<previous_request>\nBook me meetings\n</previous_request>");
    expect(req.prompt).toContain("4 hotels in market new-york");
    expect(req.system).toContain("- philadelphia: Philadelphia, PA");
    expect(req.system).toMatch(/never plan to/);
    expect(req.schema).toBe(PLAN_SCHEMA);
    // About 20 seconds and no automatic retries, so a slow call ends inside the function's time limit.
    expect(req).toMatchObject({ timeoutMs: 20_000, maxRetries: 0 });
  });

  it("falls back to the rules when the plan does not validate", async () => {
    const out = await planTurn("Book me meetings", {}, fakeLlm(async () => ({ steps: "lots" })));
    expect(out.planner).toBe("rules");
    expect(out.plannerNote).toMatch(/didn’t pass my checks/);
    expect(out.plan.steps.map((s) => s.tool)).toEqual(["find_prospects", "find_decision_makers", "prepare_drafts"]);
  });

  it("falls back when the allowance refuses (null from the budgeted client, or LlmBudgetError)", async () => {
    const empty = await planTurn("Book me meetings", {}, fakeLlm(async () => null));
    expect(empty).toMatchObject({ planner: "rules", plannerNote: expect.stringMatching(/allowance may be used up/) });
    const refused = await planTurn("Book me meetings", {}, fakeLlm(async () => Promise.reject(new LlmBudgetError())));
    expect(refused).toMatchObject({ planner: "rules", plannerNote: expect.stringMatching(/allowance is used up/) });
  });

  it("falls back when the call fails, and never retries", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const llm = fakeLlm(async () => Promise.reject(new Error("socket hang up")));
    const out = await planTurn("Book me meetings", {}, llm);
    expect(out).toMatchObject({ planner: "rules", plannerNote: expect.stringMatching(/failed/) });
    expect(llm.json).toHaveBeenCalledTimes(1);
  });

  it("uses the rules when Claude is not configured", async () => {
    const out = await planTurn("Book me meetings", {}, null);
    expect(out).toMatchObject({ planner: "rules", plannerNote: expect.stringMatching(/not configured/) });
  });
});

describe("normalisePlan", () => {
  it("clamps numbers, drops unknown tools and markets, caps steps", () => {
    const plan = normalisePlan({
      understanding: "Lots of work",
      limits: ["I can’t send email."],
      steps: [
        step({ market: "new-york", limit: 900, fromHour: 3, toHour: 30, segment: "net_new", withoutDraft: true }),
        step({ tool: "send_email", title: "Send them" }),
        step({ market: "Atlantis", title: "Atlantis" }),
        step({ tool: "find_decision_makers", top: 50 }),
        step({ tool: "prepare_drafts", count: 0 }),
        step({ tool: "schedule_routine", count: 1000 }),
        step({ tool: "rank_markets", limit: 99 }),
        step({ tool: "pipeline_status" }),
        step({ tool: "market_hours", fromHour: 22, toHour: 18 }),
      ],
    });
    expect(plan).not.toBeNull();
    expect(plan!.steps.map((s) => s.tool)).toEqual([
      "find_prospects",
      "find_decision_makers",
      "prepare_drafts",
      "schedule_routine",
      "rank_markets",
      "pipeline_status",
    ]);
    expect(plan!.steps.map((s) => s.args)).toEqual([
      { market: "new-york", segment: "net_new", hours: { fromHour: 6, toHour: 24 }, withoutDraft: true, limit: LUCY_LIMITS.prospectsMax },
      { top: LUCY_LIMITS.lookupsMax },
      { count: 1 },
      { action: "prepare_drafts", count: LUCY_LIMITS.draftsMax },
      { limit: LUCY_LIMITS.marketsMax },
      {},
    ]);
    expect(plan!.steps.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4", "s5", "s6"]);
    expect(plan!.limits).toContain("I don’t know the market “Atlantis” yet.");
  });

  it("drops New York-only filters from another market's search", () => {
    const plan = normalisePlan({ understanding: "x", limits: [], steps: [step({ market: "chicago", segment: "net_new", fromHour: 17, toHour: 21, withoutDraft: true, limit: 5 })] });
    expect(plan!.steps[0].args).toEqual({ market: "chicago", limit: 5 });
  });

  it("caps decision-maker lookups across the whole plan: later steps shrink or are dropped, and a limit says so", () => {
    const plan = normalisePlan({
      understanding: "x",
      limits: [],
      steps: [
        step({ market: "new-york", limit: 20 }),
        step({ tool: "find_decision_makers", title: "Look up the top 4", top: 4 }),
        step({ tool: "find_decision_makers", title: "Look up 3 more", top: 3 }),
        step({ tool: "find_decision_makers", title: "And 5 more", top: 5 }),
        step({ tool: "pipeline_status", title: "Count drafts" }),
      ],
    })!;
    expect(plan.steps.map((s) => [s.tool, s.args])).toEqual([
      ["find_prospects", { market: "new-york", limit: 20 }],
      ["find_decision_makers", { top: 4 }],
      ["find_decision_makers", { top: 1 }],
      ["pipeline_status", {}],
    ]);
    const total = plan.steps.reduce((n, s) => n + (s.tool === "find_decision_makers" ? s.args.top : 0), 0);
    expect(total).toBe(LUCY_LIMITS.lookupsMax);
    // Claude's title stays on the step it wrote; the shrunk one gets the default; the dropped one's goes with it.
    expect(plan.steps.map((s) => s.title)).toEqual(["Find hotels", "Look up the top 4", "Look up decision-makers for the top hotel", "Count drafts"]);
    expect(plan.limits).toEqual(["I look up decision-makers for at most 5 hotels per request."]);
  });

  it("cuts limits to four after its own sentences are in, keeping those", () => {
    const plan = normalisePlan({
      understanding: "x",
      limits: ["One.", "Two.", "Three.", "Four.", "Five."],
      steps: [step({ market: "atlantis", limit: 5 }), step({ tool: "pipeline_status", title: "Count" })],
    })!;
    expect(plan.limits).toEqual(["One.", "Two.", "Three.", "I don’t know the market “atlantis” yet."]);
  });

  it("accepts a plan with no steps, rejects one whose steps were all unusable", () => {
    expect(normalisePlan({ understanding: "I can’t do that.", limits: ["I can’t make phone calls."], steps: [] })?.steps).toEqual([]);
    expect(normalisePlan({ understanding: "x", limits: [], steps: [step({ tool: "send_email" })] })).toBeNull();
  });
});
