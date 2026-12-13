import { randomBytes } from "node:crypto";
import { KEYS, type Dataset } from "../../../engine";
import type { Run, RunTrigger } from "../../../shared/types";
import type { Deps } from "./deps";
import type { StaffMask } from "./data";
import { conflict } from "./http";
import { hideSuppliers } from "./suppliers";

const RECENT_RUNS = 20;
/** A queued or running crawl older than the background function's 15 minute limit is dead, not busy. */
const STALE_AFTER_MS = 16 * 60 * 1000;

/** Sortable by start time, so the newest runs are the last keys of a prefix listing. */
export function newRunId(now: Date): string {
  return `${now.toISOString().replace(/[-:.]/g, "")}-${randomBytes(3).toString("hex")}`;
}

/** Runs from Blobs plus the ones that came with the dataset (the seed's own run), newest first. */
export async function recentRuns(deps: Deps, dataset: Dataset): Promise<Run[]> {
  const keys = (await deps.store.list(KEYS.runsPrefix)).slice(-RECENT_RUNS);
  const stored = (await Promise.all(keys.map((key) => deps.store.get<Run>(key)))).filter((run): run is Run => !!run);
  const byId = new Map<string, Run>();
  for (const run of [...dataset.runs, ...stored]) byId.set(run.id, run);
  return [...byId.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, RECENT_RUNS);
}

/**
 * A run as a guest may read it. String Browser's watch and replay links open the live and recorded crawl sessions
 * (and a session id is enough to build them), so they go; step details, errors and call targets are free text that can
 * name a decision-maker or carry a Nappr hotel link, so they are masked as the leads are.
 */
export function guestRun(run: Run, mask: StaffMask, showSuppliers: boolean): Run {
  const shaped: Run = {
    ...run,
    steps: run.steps.map(({ watchUrl: _watch, replayUrl: _replay, ...step }) => ({
      ...step,
      calls: step.calls.map(({ sessionId: _session, watchUrl: _w, replayUrl: _r, ...call }) => call),
    })),
  };
  const masked = mask(shaped);
  return showSuppliers ? masked : hideSuppliers(masked);
}

export async function findRun(deps: Deps, dataset: Dataset, id: string): Promise<Run | null> {
  const run = (await deps.store.get<Run>(KEYS.run(id))) ?? dataset.runs.find((r) => r.id === id) ?? null;
  return run ? withCurrentWording(run) : null;
}

/**
 * Runs recorded before the score step's wording changed (the bundled dataset's among them) said "0 alerts against no
 * earlier snapshot". Shown as the step says it now, in line with Today: a crawl with no earlier snapshot has nothing to compare yet.
 */
export function withCurrentWording(run: Run): Run {
  const OLD = /, 0 alerts against no earlier snapshot$/;
  if (!run.steps?.some((st) => st.id === "score" && st.detail && OLD.test(st.detail))) return run;
  return {
    ...run,
    steps: run.steps.map((st) => (st.id === "score" && st.detail ? { ...st, detail: st.detail.replace(OLD, "; nothing to compare yet") } : st)),
  };
}

function isActive(run: Run, now: Date): boolean {
  return (
    (run.status === "queued" || run.status === "running") &&
    now.getTime() - Date.parse(run.startedAt) < STALE_AFTER_MS
  );
}

/**
 * Saves a queued run and hands it to the background function, unless a crawl is already under way (409). Marks the
 * run failed if the hand-off does not happen.
 */
export async function queueCrawl(deps: Deps, dataset: Dataset, trigger: RunTrigger, origin: string): Promise<Run> {
  const now = deps.now();
  const [latest] = await recentRuns(deps, dataset);
  if (latest && isActive(latest, now)) throw conflict(`A crawl is already ${latest.status}.`, "run_in_progress");
  const run: Run = {
    id: newRunId(now),
    trigger,
    status: "queued",
    startedAt: now.toISOString(),
    keyless: !deps.config.stringApiKey,
    steps: [],
    totals: { calls: 0, cached: 0, credits: 0, listings: 0, hotels: 0, leads: 0, alerts: 0 },
  };
  await deps.store.set(KEYS.run(run.id), run);
  try {
    await deps.startCrawl(run.id, origin);
  } catch (error) {
    const failed: Run = {
      ...run,
      status: "error",
      endedAt: deps.now().toISOString(),
      error: error instanceof Error ? error.message : "Could not start the background crawl",
    };
    await deps.store.set(KEYS.run(run.id), failed);
    throw error;
  }
  return run;
}
