import { describe, expect, it, vi } from "vitest";
import { LUCY_LIMITS, type LucyPlan } from "../../shared/lucy";
import { fakeMarkets } from "./markets-fake.test-helper";
import { finishPlan as rawFinishPlan, parseCount, parseHours, planByRules as rawPlanByRules } from "./rules";
import type { PlanContext } from "./types";

const planByRules = (message: string, ctx: PlanContext = {}) => rawPlanByRules(message, { markets: fakeMarkets, ...ctx });

const tools = (plan: LucyPlan) => plan.steps.map((s) => s.tool);
const args = (plan: LucyPlan) => plan.steps.map((s) => s.args);
const NY_WS = { workingSet: { market: "new-york", size: 12 }, previousRequest: "Find the top 12 prospects in New York" };

describe("parseCount", () => {
  it.each([
    ["prepare 100 outreach emails", 100],
    ["find the top 20 prospects", 20],
    ["twenty hotels", 20],
    ["twenty-five drafts", 25],
    ["a hundred emails", 100],
    ["two hundred emails", 200],
    ["a dozen hotels", 12],
    ["find prospects", null],
  ])("%s -> %s", (text, n) => expect(parseCount(text)).toBe(n));
});

describe("parseHours", () => {
  it.each([
    ["hotels selling after 5pm", { fromHour: 17, toHour: 24 }],
    ["from 5pm to 9pm", { fromHour: 17, toHour: 21 }],
    ["between 5 and 9pm", { fromHour: 17, toHour: 21 }],
    ["10 to 2pm", { fromHour: 10, toHour: 14 }],
    ["17:00-21:00", { fromHour: 17, toHour: 21 }],
    ["before 10am", { fromHour: 6, toHour: 10 }],
    ["noon to 3pm", { fromHour: 12, toHour: 15 }],
    ["in the evening", { fromHour: 17, toHour: 22 }],
    ["morning hours", { fromHour: 6, toHour: 12 }],
    ["late night", { fromHour: 20, toHour: 24 }],
    ["top 20 hotels", null],
  ])("%s", (text, hours) => expect(parseHours(text).hours).toEqual(hours));

  it("keeps the hour's digits out of the count", () => {
    expect(parseCount(parseHours("20 hotels after 5pm").rest)).toBe(20);
  });
});

describe("planByRules: the suggested prompts", () => {
  it("Book me meetings: the full play, and a limit on sending and calendars", () => {
    const plan = planByRules("Book me meetings");
    expect(tools(plan)).toEqual(["find_prospects", "find_decision_makers", "prepare_drafts"]);
    expect(args(plan)).toEqual([{ market: "new-york", withoutDraft: true, limit: 20 }, { top: 3 }, { count: 20 }]);
    expect(plan.limits.join(" ")).toMatch(/can’t send email or see a calendar/);
  });

  it("Prepare 100 outreach emails every morning: a routine first, then the batch now", () => {
    const plan = planByRules("Prepare 100 outreach emails every morning");
    expect(tools(plan)).toEqual(["schedule_routine", "find_prospects", "prepare_drafts"]);
    expect(args(plan)).toEqual([
      { action: "prepare_drafts", count: 100 },
      { market: "new-york", withoutDraft: true, limit: 100 },
      { count: 100 },
    ]);
    expect(plan.understanding).toMatch(/100 outreach drafts.*each morning/);
  });

  it("Find the top 20 prospects in Philadelphia: a market scan", () => {
    const plan = planByRules("Find the top 20 prospects in Philadelphia");
    expect(plan.steps).toEqual([
      { id: "s1", tool: "find_prospects", args: { market: "philadelphia", limit: 20 }, title: "Find the top 20 hotels in Philadelphia" },
    ]);
  });

  it("What are the best markets to target in the US for our outreach?: a ranking, no drafts", () => {
    const plan = planByRules("What are the best markets to target in the US for our outreach?");
    expect(tools(plan)).toEqual(["rank_markets"]);
    expect(args(plan)).toEqual([{ limit: 10 }]);
  });

  it("Which hotels sell evening hours that Nappr doesn’t show?: the hours and the hotels", () => {
    const plan = planByRules("Which hotels sell evening hours that Nappr doesn’t show?");
    expect(tools(plan)).toEqual(["market_hours", "find_prospects"]);
    expect(args(plan)).toEqual([
      { hours: { fromHour: 17, toHour: 22 } },
      { market: "new-york", hours: { fromHour: 17, toHour: 22 }, limit: 20 },
    ]);
    expect(plan.steps.map((s) => s.title)).toEqual([
      "Count New York hotels that sell a day room from 5pm to 10pm",
      "Find the 20 best New York hotels selling 5pm to 10pm where Nappr’s page doesn’t",
    ]);
  });
});

describe("default step titles", () => {
  const title = (message: string, ctx: PlanContext = {}) => planByRules(message, ctx).steps.map((s) => s.title);

  it("read as one clause, with counts that read well at 1", () => {
    expect(title("hotels not on nappr from 5pm to 10pm")).toContain("Find the 20 best New York hotels not on Nappr’s page that sell 5pm to 10pm");
    expect(title("Prepare 100 outreach emails every morning")).toEqual([
      "Set up a morning routine: 100 drafts after each crawl",
      "Pick the 100 best leads to write to",
      "Prepare 100 drafts for your approval",
    ]);
    expect(title("find the top 1 prospect in Chicago")).toEqual(["Find the top hotel in Chicago"]);
    expect(title("rank 1 market")).toEqual(["Rank the top US market"]);
    expect(title("when should we sell? which hours")).toEqual(["Find the hours of the New York day where Nappr’s page shows the smallest share"]);
  });
});

describe("planByRules: variations", () => {
  /** Request, tools, arguments and, for some, how the understanding starts. */
  const table: [string, string[], unknown[], RegExp?][] = [
    ["find twenty prospects in philly", ["find_prospects"], [{ market: "philadelphia", limit: 20 }]],
    ["top 15 hotels in Chicago", ["find_prospects"], [{ market: "chicago", limit: 15 }]],
    ["Find the top 30 leads in NYC", ["find_prospects"], [{ market: "new-york", limit: 30 }]],
    ["hotels not on nappr", ["find_prospects"], [{ market: "new-york", segment: "net_new", limit: 20 }]],
    ["which hotels could we convert to direct?", ["find_prospects"], [{ market: "new-york", segment: "convert_direct", limit: 20 }]],
    ["prospects selling rooms after 5pm", ["market_hours", "find_prospects"], [{ hours: { fromHour: 17, toHour: 24 } }, { market: "new-york", hours: { fromHour: 17, toHour: 24 }, limit: 20 }]],
    ["hotels from 5pm to 9pm", ["market_hours", "find_prospects"], [{ hours: { fromHour: 17, toHour: 21 } }, { market: "new-york", hours: { fromHour: 17, toHour: 21 }, limit: 20 }]],
    ["when should we sell? which hours", ["market_hours"], [{}]],
    ["write 30 emails", ["find_prospects", "prepare_drafts"], [{ market: "new-york", withoutDraft: true, limit: 30 }, { count: 30 }]],
    ["draft outreach daily", ["schedule_routine", "find_prospects", "prepare_drafts"], [{ action: "prepare_drafts", count: 20 }, { market: "new-york", withoutDraft: true, limit: 20 }, { count: 20 }]],
    ["prepare 500 drafts", ["find_prospects", "prepare_drafts"], [{ market: "new-york", withoutDraft: true, limit: LUCY_LIMITS.prospectsMax }, { count: LUCY_LIMITS.draftsMax }]],
    ["find the GMs of the top 5 hotels", ["find_prospects", "find_decision_makers"], [{ market: "new-york", limit: 5 }, { top: 5 }]],
    ["who are the decision-makers at the top 20 hotels", ["find_prospects", "find_decision_makers"], [{ market: "new-york", limit: 20 }, { top: LUCY_LIMITS.lookupsMax }]],
    ["rank 40 markets", ["rank_markets"], [{ limit: LUCY_LIMITS.marketsMax }]],
    ["where should we expand next?", ["rank_markets"], [{ limit: 10 }]],
    // A question about drafts is not a request to write them.
    ["how many drafts are waiting for approval?", ["pipeline_status"], [{}]],
    ["what's the pipeline status", ["pipeline_status"], [{}]],
    // A place she doesn't know: an unknown market only when the request is about her work.
    ["find prospects in Boise", [], [], /^I don’t know the market “Boise” yet\. I can find prospects/],
    ["what’s the weather in Lisbon?", [], [], /^That’s outside what I do here\. I can find prospects/],
  ];
  it.each(table)("%s", (message, expectedTools, expectedArgs, understanding) => {
    const plan = planByRules(message);
    expect(tools(plan)).toEqual(expectedTools);
    expect(args(plan)).toEqual(expectedArgs);
    expect(plan.steps.length).toBeLessThanOrEqual(LUCY_LIMITS.stepsMax);
    if (understanding) expect(plan.understanding).toMatch(understanding);
  });

  it("caps decision-maker lookups across the whole plan", () => {
    const plan = rawFinishPlan(
      "x",
      [
        { tool: "find_prospects", args: { market: "new-york", limit: 20 } },
        { tool: "find_decision_makers", args: { top: 5 } },
        { tool: "find_decision_makers", args: { top: 5 } },
      ],
      [],
    );
    expect(plan.steps.map((s) => s.tool)).toEqual(["find_prospects", "find_decision_makers"]);
    expect(plan.limits).toEqual(["I look up decision-makers for at most 5 hotels per request."]);
    // Within the cap, nothing changes and nothing is said.
    expect(planByRules("find the GMs of the top 5 hotels").limits).toEqual([]);
  });

  it("says when a number was above its limit", () => {
    expect(planByRules("prepare 500 drafts").limits.join(" ")).toMatch(/at most 100/);
    expect(planByRules("look up contacts for the top 20 hotels").limits.join(" ")).toMatch(/at most 5/);
  });
});

describe("planByRules: the working set of the previous turn", () => {
  it("draft emails for those: acts on the working set, no new search", () => {
    const plan = planByRules("draft emails for those", NY_WS);
    expect(tools(plan)).toEqual(["prepare_drafts"]);
    expect(args(plan)).toEqual([{ count: 12 }]);
  });

  it("look up the decision-makers for them", () => {
    const plan = planByRules("look up the decision-makers for them", NY_WS);
    expect(tools(plan)).toEqual(["find_decision_makers"]);
  });

  it("without a working set, 'those' finds hotels first", () => {
    expect(tools(planByRules("draft emails for those"))).toEqual(["find_prospects", "prepare_drafts"]);
  });

  it("a request with its own selection searches again", () => {
    expect(tools(planByRules("draft emails for hotels not on nappr", NY_WS))).toEqual(["find_prospects", "prepare_drafts"]);
  });
});

describe("planByRules: meetings after an earlier turn", () => {
  it("finds fresh hotels unless the request points at the previous ones", () => {
    expect(tools(planByRules("Book me meetings", NY_WS))).toEqual(["find_prospects", "find_decision_makers", "prepare_drafts"]);
    expect(tools(planByRules("book meetings with those", NY_WS))).toEqual(["find_decision_makers", "prepare_drafts"]);
  });
});

describe("planByRules: markets it does not know", () => {
  it("says so instead of planning New York", () => {
    const plan = planByRules("Find the top 20 prospects in Boise");
    expect(plan.steps).toEqual([]);
    expect(plan.understanding).toMatch(/^I don’t know the market “Boise” yet\./);
  });

  it("without the markets module, only New York is known", () => {
    expect(rawPlanByRules("Find the top 20 prospects in Philadelphia").understanding).toMatch(/“Philadelphia”/);
    expect(tools(rawPlanByRules("Find the top 20 prospects in New York"))).toEqual(["find_prospects"]);
    expect(tools(rawPlanByRules("Prepare 100 outreach emails in the morning"))).toContain("prepare_drafts");
  });
});

describe("planByRules: limits and unplaceable requests", () => {
  it("send: drafts plus a limit", () => {
    const plan = planByRules("send 10 emails to hotels in New York");
    expect(tools(plan)).toEqual(["find_prospects", "prepare_drafts"]);
    expect(plan.limits.join(" ")).toMatch(/can’t send email/);
  });

  it("call: no steps, a limit, and what she can do", () => {
    const plan = planByRules("call the GM of the Hilton");
    expect(plan.limits.join(" ")).toMatch(/can’t make phone calls/);
  });

  it("drafts in another market: New York only", () => {
    const plan = planByRules("prepare emails for the top 20 hotels in Philadelphia");
    expect(tools(plan)).toEqual(["find_prospects"]);
    expect(args(plan)).toEqual([{ market: "philadelphia", limit: 20 }]);
    expect(plan.limits.join(" ")).toMatch(/New York hotels only/);
  });

  it("a routine for something other than drafts says so", () => {
    const plan = planByRules("find prospects every morning");
    expect(tools(plan)).toEqual(["find_prospects"]);
    expect(plan.limits.join(" ")).toMatch(/only thing I can repeat/);
  });

  it.each(["hello there", "what's the weather like?", ""])("%j gets no steps and what she can do", (message) => {
    const plan = planByRules(message);
    expect(plan.steps).toEqual([]);
    expect(plan.understanding).toMatch(/I can find prospects/);
  });

  it("writes plain copy: typographic apostrophes, no exclamation marks, never 'unsold' or 'empty'", () => {
    for (const message of ["Book me meetings", "Prepare 100 outreach emails every morning", "hello", "hotels in the evening", "send emails"]) {
      const plan = planByRules(message);
      const text = [plan.understanding, ...plan.limits, ...plan.steps.map((s) => s.title)].join(" ");
      expect(text).not.toMatch(/'|!|unsold|empty/i);
    }
  });
});

describe("planByRules: a question about who to reach out to", () => {
  it("finds the hotels and drafts nothing", () => {
    expect(tools(planByRules("what are the top 3 hotels in new york for us to reach out to"))).toEqual(["find_prospects"]);
    expect(tools(planByRules("reach out to the top 3 hotels in new york"))).toEqual(["find_prospects", "prepare_drafts"]);
  });
});

describe("planByRules: a city typed in lowercase", () => {
  it("says it doesn't know the market instead of planning New York", () => {
    const plan = planByRules("what are the top 3 hotels in boise for us to reach out to");
    expect(plan.steps).toEqual([]);
    expect(plan.understanding).toMatch(/^I don’t know the market “Boise” yet\./);
  });
  it("keeps New York areas and ordinary phrases as New York", () => {
    expect(tools(planByRules("top 5 hotels in midtown"))).toEqual(["find_prospects"]);
    expect(tools(planByRules("prepare 20 drafts every morning in bulk"))).toContain("prepare_drafts");
    expect(tools(planByRules("find leads in new york"))).toEqual(["find_prospects"]);
  });
});
