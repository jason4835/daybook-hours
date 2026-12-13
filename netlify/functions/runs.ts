import type { Config } from "@netlify/functions";
import type { RunResponse, RunsResponse, StartRunResponse } from "../../shared/api";
import { SCHEDULE } from "../../shared/constants";
import { netlify, type ApiHandler } from "./lib/app";
import { loadDataset, loadStaffMask } from "./lib/data";
import { allowMethods, json, notFound, unauthorized } from "./lib/http";
import { runSummary } from "./lib/rows";
import { nextCronRun } from "./lib/time";
import { findRun, guestRun, queueCrawl, recentRuns } from "./lib/runs";
import { advanceAll, summarize } from "./lib/followups";

export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "GET", "POST");
  const { dataset } = await loadDataset(deps);

  if (req.method === "POST") {
    if (params.id) throw notFound();
    if (!session.signedIn) throw unauthorized("Sign in with the passcode to start a crawl.");
    const run = await queueCrawl(deps, dataset, "manual", new URL(req.url).origin);
    return json<StartRunResponse>({ runId: run.id }, { status: 202 });
  }

  if (params.id) {
    const run = await findRun(deps, dataset, params.id);
    if (!run) throw notFound(`No run with id “${params.id}”.`);
    if (session.signedIn) return json<RunResponse>({ run });
    return json<RunResponse>({ run: guestRun(run, await loadStaffMask(deps, session), Boolean(deps.config.publicSuppliers)) });
  }

  const now = deps.now();
  const [deploy, followUps] = await Promise.all([
    deps.deployStatus ? deps.deployStatus() : null,
    session.signedIn ? advanceAll(deps).then((records) => summarize(records, deps.config.followUpDemo === true)) : undefined,
  ]);
  return json<RunsResponse>({
    runs: (await recentRuns(deps, dataset)).map(runSummary),
    schedule: {
      daily: SCHEDULE.dailyLabel,
      weekly: SCHEDULE.weeklyLabel,
      nextDailyAt: nextCronRun(SCHEDULE.daily, now),
      nextWeeklyAt: nextCronRun(SCHEDULE.weekly, now),
      dailyPaused: !!deps.config.dailyCrawlPaused,
    },
    canRun: session.signedIn,
    deploy,
    ...(followUps ? { followUps } : {}),
  });
};

export default netlify(handle);

export const config: Config = {
  path: ["/api/runs", "/api/runs/:id"],
  // The Runs page polls every 2 to 4 seconds while a crawl is under way, well under this.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
