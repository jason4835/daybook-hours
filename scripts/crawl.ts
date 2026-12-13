/**
 * npm run crawl -- [--sources dayuse,daybreak] [--max-contacts N] [--max-details N] [--max-direct N]
 *                  [--budget CREDITS] [--offline] [--fallback]
 *
 * Runs the pipeline against the local store (.local-store/) and prints one line per step.
 * --offline  never touch the network: String answers come from the cache or fail.
 * --fallback when a stealth-browser step cannot run, use the public pages saved in fixtures/.
 */
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { PLATFORMS } from "../shared/constants";
import type { PlatformId, RunStep } from "../shared/types";
import { createEmailFinder } from "../engine/contacts/finder";
import { createLlm } from "../engine/llm";
import { runPipeline } from "../engine/pipeline";
import { parseNapprProviders } from "../engine/resolve";

/** A saved public page from fixtures/, or undefined (with a plain note) when it is not there: they are not redistributed. */
function savedPage(name: string): string | undefined {
  const path = `fixtures/${name}`;
  if (existsSync(path)) return readFileSync(path, "utf8");
  console.warn(`No saved page at ${path}; a browser step that cannot run live is skipped and says so.`);
  return undefined;
}
import { FileStore } from "../engine/store";
import { createStringClient } from "../engine/string/client";
import type { PipelineOptions } from "../engine/types";

const FIXTURES_CAPTURED_AT = "2026-12-11";

/** KEY=value lines; # comments; optional quotes. Variables already set in the environment win. */
function loadEnv(file: string): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^(["'])(.*)\1$/, "$2");
    if (process.env[m[1]] === undefined && value !== "") process.env[m[1]] = value;
  }
}

function count(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a whole number`);
  return n;
}

function platforms(value: string | undefined): PlatformId[] | undefined {
  if (value === undefined) return undefined;
  const ids = value.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = ids.filter((id) => !(id in PLATFORMS));
  if (unknown.length) throw new Error(`Unknown source: ${unknown.join(", ")}. Known: ${Object.keys(PLATFORMS).join(", ")}`);
  return ids as PlatformId[];
}

function row(step: RunStep): string {
  const ms = step.startedAt && step.endedAt ? Date.parse(step.endedAt) - Date.parse(step.startedAt) : 0;
  const note = step.error ?? step.skippedReason ?? step.detail ?? "";
  return [
    step.label.padEnd(44),
    step.status.padEnd(8),
    String(step.calls.length).padStart(5),
    String(step.calls.filter((c) => c.cached).length).padStart(7),
    String(ms).padStart(7),
    `  ${note}`,
  ].join(" ");
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      sources: { type: "string" },
      "max-contacts": { type: "string" },
      "max-details": { type: "string" },
      "max-direct": { type: "string" },
      budget: { type: "string" },
      offline: { type: "boolean", default: false },
      fallback: { type: "boolean", default: false },
    },
  });
  loadEnv(".env");

  const store = new FileStore(".local-store");
  const apiKey = process.env.STRING_API_KEY || undefined;
  const string = createStringClient({
    apiKey,
    store,
    offline: values.offline,
    budgetCredits: count("budget", values.budget),
  });
  const llm = (() => {
    try {
      return createLlm(process.env);
    } catch {
      return null;
    }
  })();

  const opts: PipelineOptions = {
    trigger: "cli",
    sources: platforms(values.sources),
    maxContactLookups: count("max-contacts", values["max-contacts"]),
    maxDetailFetches: count("max-details", values["max-details"]),
    maxDirectChecks: count("max-direct", values["max-direct"]),
    napprProviders: parseNapprProviders(process.env.DAYBOOK_NAPPR_PROVIDERS),
    fallbackHtml: values.fallback
      ? {
          capturedAt: FIXTURES_CAPTURED_AT,
          hotelsbyday: savedPage("hotelsbyday-all.html"),
          byhours: savedPage("byhours-listing.html"),
          byhoursData: savedPage("byhours-search.json"),
          nappr: savedPage("nappr-listing.html"),
        }
      : undefined,
  };

  console.log(`String: ${apiKey ? "API key" : "keyless"}${values.offline ? ", offline" : ""}. Store: .local-store/`);
  console.log(["Step".padEnd(44), "Status".padEnd(8), "Calls", " Cached", "     ms", "  Detail"].join(" "));
  const printed = new Set<string>();
  const dataset = await runPipeline(opts, {
    store,
    string,
    llm,
    emailFinder: createEmailFinder(process.env),
    onProgress: (_run, step) => {
      if (step.status === "running" && step.watchUrl && !printed.has(step.watchUrl)) {
        printed.add(step.watchUrl);
        console.log(`  live view: ${step.watchUrl}`);
      } else if (step.status !== "running" && step.status !== "pending" && !printed.has(step.id)) {
        printed.add(step.id);
        console.log(row(step));
      }
    },
  });

  const run = dataset.runs[0];
  for (const step of run.steps) if (step.replayUrl) console.log(`Replay of "${step.label}": ${step.replayUrl}`);
  const t = run.totals;
  console.log(
    `\n${run.status} in ${Math.round((Date.parse(run.endedAt ?? run.startedAt) - Date.parse(run.startedAt)) / 1000)} s: ` +
      `${t.calls} String calls (${t.cached} cached, ${t.credits} credits), ${t.listings} listings, ${t.hotels} hotels, ` +
      `${t.leads} leads, ${t.alerts} alerts. Run ${run.id}.`,
  );
  if (run.status === "error") process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
