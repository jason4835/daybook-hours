import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildBrief, KEYS, runPipeline } from "../../../engine";
import type { RunResponse, RunsResponse, StartRunResponse } from "../../../shared/api";
import { SCHEDULE } from "../../../shared/constants";
import type { Run } from "../../../shared/types";
import { crawl, config as crawlConfig } from "../crawl-background";
import { emptyDataset } from "../lib/empty";
import { contact, smallDataset } from "./builders";
import { startDailyCrawl, config as dailyConfig } from "../cron-daily";
import { rebuildWeeklyBrief, config as weeklyConfig } from "../cron-weekly";
import { config as replyConfig } from "../day-sheet-reply";
import { config as draftConfig } from "../lead-draft";
import { config as enrichConfig } from "../lead-enrich";
import { config as sessionConfig } from "../session";
import { INTERNAL_HEADER, internalToken } from "../lib/deps";
import { nextCronRun, weekWindow } from "../lib/time";
import { handle as runs } from "../runs";
import { handle as session } from "../session";
import { PASSCODE, jsonInit, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

beforeEach(() => vi.clearAllMocks());

async function startRun(deps = testDeps(), ip = "192.0.2.80") {
  const visitor = new Visitor(deps, ip);
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return { visitor, res: await visitor.call(runs, "/api/runs", { method: "POST" }) };
}

const crawlRequest = (token: string | null, runId: string) =>
  new Request("http://localhost/.netlify/functions/crawl-background", {
    method: "POST",
    headers: token ? { [INTERNAL_HEADER]: token } : {},
    body: JSON.stringify({ runId }),
  });

describe("POST /api/runs", () => {
  it("needs the passcode", async () => {
    const deps = testDeps();
    expect((await new Visitor(deps).call(runs, "/api/runs", { method: "POST" })).status).toBe(401);
    expect(deps.startCrawl).not.toHaveBeenCalled();
  });

  it("queues a run, hands it to the background function and answers 202", async () => {
    const deps = testDeps();
    const { visitor, res } = await startRun(deps);
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as StartRunResponse;
    expect(deps.startCrawl).toHaveBeenCalledWith(runId, "http://localhost");
    expect(deps.store.data.get(KEYS.run(runId))).toMatchObject({ status: "queued", trigger: "manual", keyless: true });

    const list = (await (await visitor.call(runs, "/api/runs")).json()) as RunsResponse;
    expect(list).toMatchObject({ canRun: true, runs: [{ id: runId, status: "queued" }] });
    expect(list.schedule).toMatchObject({ daily: SCHEDULE.dailyLabel, nextDailyAt: "2026-12-12T11:00:00.000Z" });
    const one = (await (await visitor.call(runs, `/api/runs/${runId}`, {}, { id: runId })).json()) as RunResponse;
    expect(one.run.id).toBe(runId);

    expect((await visitor.call(runs, "/api/runs", { method: "POST" })).status).toBe(409);
  });

  it("marks the run failed when the background function cannot be reached", async () => {
    const deps = testDeps({ startCrawl: vi.fn(async () => Promise.reject(new Error("crawl-background answered 500"))) });
    const { res } = await startRun(deps, "192.0.2.81");
    expect(res.status).toBe(500);
    const [run] = [...deps.store.data.values()] as Run[];
    expect(run).toMatchObject({ status: "error", error: "crawl-background answered 500" });
  });

  it("404s an unknown run", async () => {
    expect((await new Visitor(testDeps()).call(runs, "/api/runs/x", {}, { id: "x" })).status).toBe(404);
  });
});

describe("crawl-background", () => {
  it("is a background function", () => {
    expect(crawlConfig.background).toBe(true);
  });

  it("ignores calls without the internal token", async () => {
    const deps = testDeps();
    const { res } = await startRun(deps, "192.0.2.82");
    const { runId } = (await res.json()) as StartRunResponse;
    await crawl(crawlRequest(null, runId), deps);
    await crawl(crawlRequest("guess", runId), deps);
    expect(runPipeline).not.toHaveBeenCalled();
    expect(deps.store.data.get(KEYS.run(runId))).toMatchObject({ status: "queued" });
  });

  it("runs the pipeline for a queued run and persists its progress", async () => {
    const deps = testDeps();
    const { res } = await startRun(deps, "192.0.2.83");
    const { runId } = (await res.json()) as StartRunResponse;
    await crawl(crawlRequest(internalToken(deps.config), runId), deps);
    expect(vi.mocked(runPipeline).mock.calls[0][0]).toMatchObject({ trigger: "manual", runId });
    expect(deps.store.data.get(KEYS.run(runId))).toMatchObject({ status: "done", steps: [{ id: "dayuse" }] });

    await crawl(crawlRequest(internalToken(deps.config), runId), deps);
    expect(runPipeline).toHaveBeenCalledTimes(1);
  });

  it("bundles the seed it primes from", () => {
    expect(crawlConfig.includedFiles).toContain("../../seed/seed.json");
  });

  it("primes an empty store from the seed before the pipeline runs", async () => {
    const deps = testDeps();
    const { res } = await startRun(deps, "192.0.2.85");
    const { runId } = (await res.json()) as StartRunResponse;
    let seenByPipeline: unknown[] = [];
    vi.mocked(runPipeline).mockImplementationOnce(async () => {
      seenByPipeline = [
        deps.store.data.get(KEYS.dataset),
        deps.store.data.get(KEYS.snapshot("2026-12-11")),
        deps.store.data.get(KEYS.contacts("aliz")),
        deps.store.data.has(KEYS.contacts("hilton-midtown")),
      ];
      return smallDataset();
    });
    await crawl(crawlRequest(internalToken(deps.config), runId), deps);
    const seed = smallDataset();
    expect(seenByPipeline).toEqual([seed, seed.snapshot, [contact], false]);
  });

  it("leaves a store that already has a dataset untouched", async () => {
    const deps = testDeps();
    const live = emptyDataset("2026-12-10T11:00:00.000Z");
    await deps.store.set(KEYS.dataset, live);
    const { res } = await startRun(deps, "192.0.2.86");
    const { runId } = (await res.json()) as StartRunResponse;
    const before = new Set(deps.store.data.keys());
    vi.mocked(runPipeline).mockImplementationOnce(async () => {
      expect(deps.store.data.get(KEYS.dataset)).toEqual(live);
      expect([...deps.store.data.keys()].filter((k) => !before.has(k) && !k.startsWith("runs/"))).toEqual([]);
      return smallDataset();
    });
    await crawl(crawlRequest(internalToken(deps.config), runId), deps);
    expect(runPipeline).toHaveBeenCalledTimes(1);
  });

  it("does not overwrite contacts already stored when priming", async () => {
    const deps = testDeps();
    const mine = [{ ...contact, id: "c-mine", name: "Kim Lee" }];
    await deps.store.set(KEYS.contacts("aliz"), mine);
    const { res } = await startRun(deps, "192.0.2.87");
    const { runId } = (await res.json()) as StartRunResponse;
    await crawl(crawlRequest(internalToken(deps.config), runId), deps);
    expect(deps.store.data.get(KEYS.contacts("aliz"))).toEqual(mine);
    expect(deps.store.data.get(KEYS.dataset)).toEqual(smallDataset());
  });

  it("records a pipeline crash on the run", async () => {
    vi.mocked(runPipeline).mockRejectedValueOnce(new Error("boom"));
    const deps = testDeps();
    const { res } = await startRun(deps, "192.0.2.84");
    const { runId } = (await res.json()) as StartRunResponse;
    await crawl(crawlRequest(internalToken(deps.config), runId), deps);
    expect(deps.store.data.get(KEYS.run(runId))).toMatchObject({ status: "error", error: "boom" });
  });
});

describe("scheduled functions", () => {
  it("run on the shared schedule", () => {
    expect(dailyConfig.schedule).toBe(SCHEDULE.daily);
    expect(weeklyConfig.schedule).toBe(SCHEDULE.weekly);
  });

  it("daily queues a crawl, or skips while one is running", async () => {
    const deps = testDeps();
    await startDailyCrawl(deps, "https://daybook.example");
    expect(deps.startCrawl).toHaveBeenCalledWith(expect.any(String), "https://daybook.example");
    expect([...deps.store.data.values()]).toMatchObject([{ trigger: "daily", status: "queued" }]);
    await startDailyCrawl(deps, "https://daybook.example");
    expect(deps.startCrawl).toHaveBeenCalledTimes(1);
  });

  it("daily queues nothing while DAYBOOK_DAILY_CRAWL is 0", async () => {
    const deps = testDeps();
    vi.spyOn(console, "log").mockImplementationOnce(() => {});
    await startDailyCrawl(deps, "https://daybook.example", { DAYBOOK_DAILY_CRAWL: "0" });
    expect(deps.startCrawl).not.toHaveBeenCalled();
    expect(deps.store.data.size).toBe(0);
  });

  it("weekly rebuilds the brief from last week's alerts", async () => {
    const deps = testDeps({ now: () => new Date("2026-12-14T12:00:00.000Z") });
    const brief = await rebuildWeeklyBrief(deps);
    expect(brief.weekOf).toBe("2026-12-14");
    expect(vi.mocked(buildBrief).mock.calls[0][0].alerts.map((a) => a.id)).toEqual(["a1"]);
    expect(deps.store.data.has(KEYS.brief("2026-12-14"))).toBe(true);
  });

  it("computes week windows and next runs in the right time zones", () => {
    // Sunday 11pm in New York is already Monday in UTC.
    expect(weekWindow(new Date("2026-12-14T04:00:00.000Z"))).toEqual({ weekOf: "2026-12-07", since: "2026-11-30" });
    expect(nextCronRun("0 12 * * 1", new Date("2026-12-11T15:00:00.000Z"))).toBe("2026-12-14T12:00:00.000Z");
    expect(nextCronRun("0 11 * * *", new Date("2026-12-11T10:59:00.000Z"))).toBe("2026-12-11T11:00:00.000Z");
    expect(nextCronRun("0 11 * * *", new Date("2026-12-11T11:00:00.000Z"))).toBe("2026-12-12T11:00:00.000Z");
  });
});

describe("rate limits", () => {
  it("are set on the endpoints that spend String credits or model tokens", () => {
    for (const config of [enrichConfig, draftConfig]) {
      expect(config.rateLimit).toMatchObject({ windowSize: 60, aggregateBy: ["ip", "domain"] });
    }
  });

  it("is set on the session route, sized for a venue sharing one address (passcode attempts are counted in Blobs)", () => {
    expect(sessionConfig.rateLimit).toEqual({ windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] });
  });

  it("is tight on public day-sheet replies, so one visitor cannot fill a hotel's sheet", () => {
    expect(replyConfig.rateLimit).toEqual({ windowLimit: 3, windowSize: 60, aggregateBy: ["ip", "domain"] });
  });
});

describe("a run recorded with the old score wording (#65)", () => {
  it("says a first crawl has nothing to compare yet instead of 0 alerts against no earlier snapshot", async () => {
    const { withCurrentWording } = await import("../lib/runs");
    const step = (detail: string) => ({ id: "score", label: "Score", status: "done", calls: [], detail }) as unknown as Run["steps"][number];
    const run = { id: "r", steps: [step("288 leads (40 tier A), 0 alerts against no earlier snapshot")] } as unknown as Run;
    expect(withCurrentWording(run).steps[0].detail).toBe("288 leads (40 tier A); nothing to compare yet");
    const compared = { id: "r", steps: [step("288 leads (40 tier A), 3 alerts against 2026-12-11")] } as unknown as Run;
    expect(withCurrentWording(compared)).toBe(compared);
  });
});
