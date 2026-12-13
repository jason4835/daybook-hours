/**
 * The overnight step on its own, for scripts/overnight.ts: read tonight's rates for a dataset's best leads, put them
 * on its hotels, and log the step as a run of its own so the Runs page shows the calls it made. The full crawl runs
 * the same reading as its "overnight" step (engine/pipeline.ts).
 */
import { randomUUID } from "node:crypto";
import { TONIGHT_MAX_DAYS_APART, TONIGHT_MAX_LEADS } from "../shared/constants";
import type { OvernightRate, Run, RunStep, StringCall } from "../shared/types";
import { localDate, readTonight, tonightDetail, withOvernight } from "./pipeline";
import { StringBudgetError, StringKeyRequiredError, type Dataset, type StringClient } from "./types";

const KEEP_RUNS = 20;

function daysApart(a: string, b: string): number {
  return Math.abs(Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000));
}

/**
 * The dataset with `rates` on its hotels (in the snapshot and on every lead), and `run` first among its runs. A
 * hotel's earlier rate stays when this reading has none for it and its night is still close enough to compare.
 */
export function datasetWithTonight(dataset: Dataset, rates: ReadonlyMap<string, OvernightRate>, date: string, run: Run): Dataset {
  const merged = new Map<string, OvernightRate>();
  for (const h of dataset.snapshot.hotels) {
    if (h.overnight && daysApart(h.overnight.date, date) <= TONIGHT_MAX_DAYS_APART) merged.set(h.id, h.overnight);
  }
  for (const [id, rate] of rates) merged.set(id, rate);
  const hotels = withOvernight(dataset.snapshot.hotels, merged);
  const byId = new Map(hotels.map((h) => [h.id, h]));
  return {
    ...dataset,
    snapshot: { ...dataset.snapshot, hotels },
    leads: dataset.leads.map((l) => ({ ...l, hotel: byId.get(l.id) ?? withOvernight([l.hotel], merged)[0] })),
    runs: [run, ...dataset.runs].slice(0, KEEP_RUNS),
  };
}

/**
 * What scripts/overnight.ts does with its flags. With neither --dry-run nor --write it does nothing: the step spends
 * String credits, and writing replaces the dataset the app serves (seed/seed.json by default), so both are the
 * user's choice. Undefined means print the usage and stop before reading the key or calling anything.
 */
export function overnightScriptMode(flags: { write?: boolean; dryRun?: boolean }): "write" | "dry-run" | undefined {
  if (flags.write === flags.dryRun) return undefined;
  return flags.write ? "write" : "dry-run";
}

export interface TonightRunOptions {
  /** Night to price (check-in, New York). Default: today in New York. */
  date?: string;
  max?: number;
  now?: () => Date;
}

/** Runs the overnight step alone against `dataset`. Never throws for a missing key or budget: the step says why. */
export async function runTonightOnly(string: StringClient, dataset: Dataset, opts: TonightRunOptions = {}): Promise<{ dataset: Dataset; run: Run }> {
  const now = opts.now ?? (() => new Date());
  const started = now();
  const date = opts.date ?? localDate(started);
  const step: RunStep = {
    id: "overnight",
    label: "Tonight’s overnight rate on Google Hotels for the top leads",
    source: "google",
    status: "running",
    startedAt: started.toISOString(),
    calls: [],
  };
  const unsubscribe = string.onCall((call: StringCall) => step.calls.push(call));
  let rates = new Map<string, OvernightRate>();
  try {
    if (!string.hasKey) throw new StringKeyRequiredError("Google Hotels");
    const read = await readTonight(string, dataset.leads, date, started.toISOString(), opts.max ?? TONIGHT_MAX_LEADS);
    rates = read.rates;
    step.detail = tonightDetail(read, date);
    step.counts = { asked: read.asked, priced: read.rates.size, ownSite: [...read.rates.values()].filter((r) => r.ownSite).length };
    step.status = step.calls.length > 0 && step.calls.every((c) => !c.ok) ? "error" : "done";
    if (step.status === "error") step.error = `All ${step.calls.length} String calls failed`;
  } catch (err) {
    if (err instanceof StringKeyRequiredError || err instanceof StringBudgetError) {
      step.status = "skipped";
      step.skippedReason = err instanceof StringKeyRequiredError ? "Needs STRING_API_KEY" : "Credit budget used up";
    } else {
      step.status = "error";
      step.error = (err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 300);
    }
  } finally {
    unsubscribe();
  }
  step.endedAt = now().toISOString();
  const run: Run = {
    id: `run-${started.toISOString().replace(/[-:]/g, "").slice(0, 15)}-${randomUUID().slice(0, 4)}`,
    trigger: "cli",
    status: step.status === "error" ? "error" : "done",
    startedAt: started.toISOString(),
    endedAt: step.endedAt,
    keyless: !string.hasKey,
    steps: [step],
    totals: {
      calls: step.calls.length,
      cached: step.calls.filter((c) => c.cached).length,
      credits: step.calls.reduce((sum, c) => sum + (c.credits ?? 0), 0),
      listings: dataset.snapshot.listings.length,
      hotels: dataset.snapshot.hotels.length,
      leads: dataset.leads.length,
      alerts: 0,
    },
    ...(step.status === "error" ? { error: step.error } : {}),
  };
  // A failed reading changes nothing but the run log.
  return { dataset: datasetWithTonight(dataset, step.status === "done" ? rates : new Map(), date, run), run };
}
