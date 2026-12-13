import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetedLlm, lookupContacts, type Llm, type LlmJsonRequest } from "../../../engine";
import type { LeadDetail, SessionInfo } from "../../../shared/api";
import type { OutreachDraft } from "../../../shared/types";
import { aiCallerFor } from "../crawl-background";
import { handle as draft } from "../lead-draft";
import { handle as enrich } from "../lead-enrich";
import { AI_WINDOW_DAYS, budgetedClaude, logAiUsage, reserveAiCall, type AiUsage } from "../lib/ai-budget";
import { DEFAULT_AI_LIMITS, readConfig, type AiCaller, type Deps } from "../lib/deps";
import { API_KEYS } from "../lib/keys";
import { handle as session } from "../session";
import { NOW } from "./builders";
import { jsonInit, parseSse, PASSCODE, testDeps, Visitor } from "./fakes";

// The API's engine stand-ins, except the real draftOutreach: these tests are about when the model is called at all.
vi.mock("../../../engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../engine")>();
  return { ...actual, ...(await import("./engine-fake")).fakeEngine, draftOutreach: actual.draftOutreach };
});

const TODAY = "2026-12-11"; // NOW's UTC date
const daysBefore = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString().slice(0, 10);
const usage = (deps: ReturnType<typeof testDeps>) => deps.store.data.get(API_KEYS.aiUsage) as AiUsage | undefined;
const withLimits = (limits: Partial<Deps["config"]>) => testDeps({ config: { ...testDeps().config, ...limits } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("reserveAiCall", () => {
  it("counts each kind of caller in the day's total and its own counter", async () => {
    const deps = testDeps();
    for (const who of ["guest", "member", "system"] as AiCaller[]) expect(await reserveAiCall(deps, who)).toBe(true);
    expect(usage(deps)).toEqual({ days: { [TODAY]: { total: 3, guest: 1, system: 1 } } });
  });

  it("stops guests at the guest allowance while members and the system go on", async () => {
    const deps = withLimits({ aiGuestCallsPerDay: 2 });
    expect(await reserveAiCall(deps, "guest")).toBe(true);
    expect(await reserveAiCall(deps, "guest")).toBe(true);
    expect(await reserveAiCall(deps, "guest")).toBe(false);
    expect(await reserveAiCall(deps, "member")).toBe(true);
    expect(await reserveAiCall(deps, "system")).toBe(true);
    expect(usage(deps)?.days[TODAY]).toEqual({ total: 4, guest: 2, system: 1 });
  });

  it("stops scheduled work at the system allowance while members go on", async () => {
    const deps = withLimits({ aiSystemCallsPerDay: 1 });
    expect(await reserveAiCall(deps, "system")).toBe(true);
    expect(await reserveAiCall(deps, "system")).toBe(false);
    expect(await reserveAiCall(deps, "member")).toBe(true);
    expect(await reserveAiCall(deps, "guest")).toBe(true);
    expect(usage(deps)?.days[TODAY]).toEqual({ total: 3, guest: 1, system: 1 });
  });

  it("gives guests and the system a fresh allowance on the next UTC day", async () => {
    const deps = withLimits({ aiGuestCallsPerDay: 1, aiSystemCallsPerDay: 1 });
    await deps.store.set<AiUsage>(API_KEYS.aiUsage, { days: { [daysBefore(1)]: { total: 2, guest: 1, system: 1 } } });
    expect(await reserveAiCall(deps, "guest")).toBe(true);
    expect(await reserveAiCall(deps, "system")).toBe(true);
  });

  it("refuses everyone, members included, once the 31-day total reaches the cap", async () => {
    const deps = withLimits({ aiCallsPer31Days: 5 });
    await deps.store.set<AiUsage>(API_KEYS.aiUsage, {
      days: { [daysBefore(3)]: { total: 3, guest: 0, system: 0 }, [TODAY]: { total: 1, guest: 0, system: 0 } },
    });
    expect(await reserveAiCall(deps, "member")).toBe(true); // 4 used before this call: under the cap
    for (const who of ["member", "guest", "system"] as AiCaller[]) expect(await reserveAiCall(deps, who)).toBe(false);
    expect(usage(deps)?.days[TODAY].total).toBe(2);
  });

  it("counts the day 30 days back (the window's first day) and prunes the day before it", async () => {
    const deps = withLimits({ aiCallsPer31Days: 10 });
    const first = daysBefore(AI_WINDOW_DAYS - 1);
    const pruned = daysBefore(AI_WINDOW_DAYS);
    await deps.store.set<AiUsage>(API_KEYS.aiUsage, {
      days: { [first]: { total: 9, guest: 0, system: 0 }, [pruned]: { total: 50, guest: 0, system: 0 } },
    });
    // 9 inside the window (the 50 outside it no longer count): exactly one call left.
    expect(await reserveAiCall(deps, "member")).toBe(true);
    expect(usage(deps)?.days).toEqual({ [first]: { total: 9, guest: 0, system: 0 }, [TODAY]: { total: 1, guest: 0, system: 0 } });
    expect(await reserveAiCall(deps, "member")).toBe(false);

    // A day later the first day has left the window too: its 9 no longer count, and it is pruned on the next write.
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    deps.now = () => tomorrow;
    expect(await reserveAiCall(deps, "member")).toBe(true);
    expect(Object.keys(usage(deps)!.days).sort()).toEqual([TODAY, tomorrow.toISOString().slice(0, 10)]);
  });

  it("a total cap of 0 refuses every call and writes nothing", async () => {
    const deps = withLimits({ aiCallsPer31Days: 0 });
    for (const who of ["member", "guest", "system"] as AiCaller[]) expect(await reserveAiCall(deps, who)).toBe(false);
    expect(usage(deps)).toBeUndefined();
  });

  it("a guest cap of 0 refuses every guest call only", async () => {
    const deps = withLimits({ aiGuestCallsPerDay: 0 });
    expect(await reserveAiCall(deps, "guest")).toBe(false);
    expect(await reserveAiCall(deps, "member")).toBe(true);
  });

  it("stops guests at their own 31-day ceiling while members and the system go on", async () => {
    const deps = withLimits({ aiCallsPer31Days: 30, aiGuestCallsPer31Days: 10 });
    await deps.store.set<AiUsage>(API_KEYS.aiUsage, {
      days: { [daysBefore(2)]: { total: 6, guest: 4, system: 0 }, [daysBefore(1)]: { total: 7, guest: 4, system: 1 } },
    });
    expect(await reserveAiCall(deps, "guest")).toBe(true);
    expect(await reserveAiCall(deps, "guest")).toBe(true); // 10 guest calls in the window now
    expect(await reserveAiCall(deps, "guest")).toBe(false);
    expect(await reserveAiCall(deps, "member")).toBe(true);
    expect(await reserveAiCall(deps, "system")).toBe(true);
    expect(usage(deps)?.days[TODAY]).toEqual({ total: 4, guest: 2, system: 1 });
  });

  it("with the defaults, guests coming every day for a month leave members and the system two thirds of the total", async () => {
    const deps = testDeps();
    let guestCalls = 0;
    for (let day = 0; day < AI_WINDOW_DAYS; day++) {
      deps.now = () => new Date(NOW.getTime() + day * 86_400_000);
      for (let i = 0; i < DEFAULT_AI_LIMITS.aiGuestCallsPerDay; i++) if (await reserveAiCall(deps, "guest")) guestCalls += 1;
    }
    expect(guestCalls).toBe(DEFAULT_AI_LIMITS.aiGuestCallsPer31Days);
    // The daily crawl's two calls, then signed-in people take the rest.
    expect(await reserveAiCall(deps, "system")).toBe(true);
    expect(await reserveAiCall(deps, "system")).toBe(true);
    let memberCalls = 0;
    while (await reserveAiCall(deps, "member")) memberCalls += 1;
    expect(2 + memberCalls).toBe(DEFAULT_AI_LIMITS.aiCallsPer31Days - DEFAULT_AI_LIMITS.aiGuestCallsPer31Days);
  });

  it("35 guest calls reserved in parallel get exactly the guests' 4 for the day", async () => {
    const deps = testDeps();
    const results = await Promise.all(Array.from({ length: 35 }, () => reserveAiCall(deps, "guest")));
    expect(results.filter(Boolean)).toHaveLength(DEFAULT_AI_LIMITS.aiGuestCallsPerDay);
    expect(usage(deps)?.days[TODAY]).toEqual({ total: 4, guest: 4, system: 0 });
  });

  it("many calls in parallel never pass the 31-day total, and every one granted is counted", async () => {
    const deps = withLimits({ aiCallsPer31Days: 12, aiGuestCallsPerDay: 100, aiGuestCallsPer31Days: 5 });
    const callers: AiCaller[] = Array.from({ length: 60 }, (_, i) => (["guest", "member", "system"] as const)[i % 3]);
    const results = await Promise.all(callers.map((who) => reserveAiCall(deps, who)));
    const granted = callers.filter((_, i) => results[i]);
    const day = usage(deps)!.days[TODAY];
    expect(granted.length).toBeLessThanOrEqual(12);
    expect(granted.filter((who) => who === "guest").length).toBeLessThanOrEqual(5);
    expect(granted.filter((who) => who === "system").length).toBeLessThanOrEqual(DEFAULT_AI_LIMITS.aiSystemCallsPerDay);
    expect(day).toEqual({
      total: granted.length,
      guest: granted.filter((who) => who === "guest").length,
      system: granted.filter((who) => who === "system").length,
    });
  });
});

describe("AI budget config", () => {
  it("reads the four limits, falling back to the defaults for unset, invalid or negative values", () => {
    expect(readConfig({}, false)).toMatchObject(DEFAULT_AI_LIMITS);
    expect(DEFAULT_AI_LIMITS).toEqual({ aiCallsPer31Days: 30, aiGuestCallsPerDay: 4, aiGuestCallsPer31Days: 10, aiSystemCallsPerDay: 2 });
    expect(
      readConfig(
        {
          DAYBOOK_AI_CALLS_PER_31_DAYS: "0",
          DAYBOOK_AI_GUEST_CALLS_PER_DAY: " 7 ",
          DAYBOOK_AI_GUEST_CALLS_PER_31_DAYS: "3",
          DAYBOOK_AI_SYSTEM_CALLS_PER_DAY: "12",
        },
        false,
      ),
    ).toMatchObject({ aiCallsPer31Days: 0, aiGuestCallsPerDay: 7, aiGuestCallsPer31Days: 3, aiSystemCallsPerDay: 12 });
    for (const bad of ["-1", "abc", "2.5", "1e3", ""]) {
      const names = ["CALLS_PER_31_DAYS", "GUEST_CALLS_PER_DAY", "GUEST_CALLS_PER_31_DAYS", "SYSTEM_CALLS_PER_DAY"];
      expect(readConfig(Object.fromEntries(names.map((n) => [`DAYBOOK_AI_${n}`, bad])), false)).toMatchObject(DEFAULT_AI_LIMITS);
    }
  });

  it("gives guests a third of the total over 31 days unless their own ceiling is set", () => {
    expect(readConfig({ DAYBOOK_AI_CALLS_PER_31_DAYS: "300" }, false)).toMatchObject({ aiCallsPer31Days: 300, aiGuestCallsPer31Days: 100 });
    expect(readConfig({ DAYBOOK_AI_CALLS_PER_31_DAYS: "100", DAYBOOK_AI_GUEST_CALLS_PER_31_DAYS: "0" }, false)).toMatchObject({
      aiGuestCallsPer31Days: 0,
    });
  });
});

describe("budgetedClaude", () => {
  it("is null with no credentials, and nothing is reserved", () => {
    const deps = testDeps();
    expect(budgetedClaude(deps, "guest", {})).toBeNull();
    expect(budgetedClaude(deps, "system", { ANTHROPIC_API_KEY: "" })).toBeNull();
    expect(usage(deps)).toBeUndefined();
  });

  it("with credentials, reserves nothing until a call is made", () => {
    const deps = testDeps();
    expect(budgetedClaude(deps, "member", { ANTHROPIC_API_KEY: "test-key-not-real" })?.model).toBeTruthy();
    expect(usage(deps)).toBeUndefined();
  });

  it("refuses without reaching the model when the budget is spent", async () => {
    const deps = withLimits({ aiCallsPer31Days: 0 });
    const llm = budgetedClaude(deps, "member", { ANTHROPIC_API_KEY: "test-key-not-real" })!;
    // A real call would fail here (no network, fake key); null means the model was never called.
    expect(await llm.json({ system: "s", prompt: "p", schema: {} })).toBeNull();
  });

  it("logs one 'AI call:' line with the model, the token counts and who asked", () => {
    logAiUsage("guest")({ model: "claude-test", inputTokens: 1200, outputTokens: 340 });
    expect(console.log).toHaveBeenCalledWith("AI call: model=claude-test input_tokens=1200 output_tokens=340 for=guest");
  });
});

describe("crawl trigger mapping", () => {
  it("bills manual runs to the member and every other trigger to the system", () => {
    expect(aiCallerFor("manual")).toBe("member");
    expect(aiCallerFor("daily")).toBe("system");
    expect(aiCallerFor("cli")).toBe("system");
    expect(aiCallerFor("seed")).toBe("system");
  });
});

/** A model stand-in that sends back the template draft from its prompt, which passes the draft rules. */
function fakeModel() {
  const json = vi.fn(async (req: LlmJsonRequest) => {
    const [, reference] = req.prompt.split("\nSubject: ");
    const at = reference.indexOf("\n\n");
    return { subject: reference.slice(0, at), body: reference.slice(at + 2), linkedinNote: "Open to a short note on daytime rooms?" };
  });
  const model: Llm = { model: "claude-test", text: vi.fn(), json: json as Llm["json"] };
  return { model, json };
}

/** Test deps whose `llm` is the real budget around a fake model, as productionDeps wires it. */
function budgetDeps(limits: Partial<Deps["config"]> = {}) {
  const deps = withLimits(limits);
  const { model, json } = fakeModel();
  const asked: AiCaller[] = [];
  deps.llm = (who) => {
    asked.push(who);
    return budgetedLlm(model, () => reserveAiCall(deps, who));
  };
  return { deps, json, asked };
}

const signIn = async (visitor: Visitor) => {
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
};

describe("POST /api/leads/:id/draft under the AI budget", () => {
  const writeDraft = async (visitor: Visitor) => {
    const events = parseSse(await (await visitor.call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), { id: "aliz" })).text());
    expect(events.at(-1)?.event).toBe("done");
    return (events.at(-1)?.data as { outreach: OutreachDraft }).outreach;
  };

  it("gives a guest the template once the guest allowance is spent, while a signed-in session still gets the model", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { deps, json, asked } = budgetDeps({ aiGuestCallsPerDay: 1 });
    const guest = new Visitor(deps);

    expect(await writeDraft(guest)).toMatchObject({ generatedBy: "claude", model: "claude-test" });
    expect(json).toHaveBeenCalledTimes(1);

    const refused = await writeDraft(new Visitor(deps, "198.51.100.20"));
    expect(refused).toMatchObject({ generatedBy: "template", status: "draft" });
    expect(json).toHaveBeenCalledTimes(1);

    const member = await signIn(new Visitor(deps, "198.51.100.21"));
    expect(await writeDraft(member)).toMatchObject({ generatedBy: "claude" });
    expect(json).toHaveBeenCalledTimes(2);

    expect(asked).toEqual(["guest", "guest", "member"]);
    expect(usage(deps)?.days[TODAY]).toEqual({ total: 2, guest: 1, system: 0 });
  });

  it("gives everyone the template when the total cap is 0, without an error event", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error");
    const { deps, json } = budgetDeps({ aiCallsPer31Days: 0 });
    expect(await writeDraft(await signIn(new Visitor(deps)))).toMatchObject({ generatedBy: "template" });
    expect(json).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("POST /api/leads/:id/enrich under the AI budget", () => {
  it("still returns the contacts found when the budget refuses the model", async () => {
    const { deps, json, asked } = budgetDeps({ aiGuestCallsPerDay: 0 });
    const res = await new Visitor(deps).call(enrich, "/api/leads/aliz/enrich", { method: "POST" }, { id: "aliz" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as LeadDetail).lead.contacts.map((c) => c.name)).toContain("Sam R."); // a guest sees staff masked
    expect(asked).toEqual(["guest"]);
    // The client handed to the contact finder refuses without calling the model.
    const llm = vi.mocked(lookupContacts).mock.calls[0][1].llm!;
    expect(await llm.json({ system: "s", prompt: "p", schema: {} })).toBeNull();
    expect(json).not.toHaveBeenCalled();
  });

  it("asks for the member budget when signed in", async () => {
    const { deps, asked } = budgetDeps();
    const member = await signIn(new Visitor(deps));
    expect((await member.call(enrich, "/api/leads/aliz/enrich", { method: "POST" }, { id: "aliz" })).status).toBe(200);
    expect(asked).toEqual(["member"]);
  });
});

describe("session info", () => {
  it("reports whether Claude is configured without reserving anything", async () => {
    const llm = vi.fn(() => null);
    const deps = testDeps({ llm, llmConfigured: () => true });
    const info = (await (await new Visitor(deps).call(session, "/api/session")).json()) as SessionInfo;
    expect(info.llm).toBe(true);
    expect(llm).not.toHaveBeenCalled();
    expect(usage(deps)).toBeUndefined();
  });
});
