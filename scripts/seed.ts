/**
 * npm run seed [-- --max-contacts N --max-details N --max-direct N --budget CREDITS]
 *
 * --budget caps the String credits this run may spend (as in scripts/crawl.ts). `--budget 0` rebuilds from today's
 * cache only: anything not cached is passed over or skipped, never fetched.
 *
 * Runs the full pipeline against String (keyless unless STRING_API_KEY is in .env or the environment) with a local
 * FileStore, using the public pages saved in fixtures/ wherever the stealth browser cannot run, and writes the
 * resulting public dataset to seed/seed.json, which the functions serve until the first crawl on the deployment.
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createEmailFinder, createLlm, createStringClient, FileStore, KEYS, parseNapprProviders, runPipeline, type Dataset, type Store } from "../engine";
import { publishHold } from "../engine/pipeline";

const FALLBACK_CAPTURED_AT = "2026-12-11";

/** Minimal .env reader: KEY=value lines, optional quotes, # comments. Values never leave this process. */
async function readDotEnv(path: string): Promise<Record<string, string>> {
  if (!existsSync(path)) return {};
  const env: Record<string, string> = {};
  for (const line of (await readFile(path, "utf8")).split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trimStart().startsWith("#")) continue;
    const [, key, raw] = match;
    env[key] = /^(["']).*\1$/.test(raw) ? raw.slice(1, -1) : raw.replace(/\s+#.*$/, "");
  }
  return env;
}

/** The seed is public: the pipeline must never read or write the client's private inventory while making it. */
function publicOnly(store: Store): Store {
  const guard = (key: string) => {
    if (key.startsWith(KEYS.inventoryPrivate)) throw new Error("seed: the pipeline touched the private inventory key");
  };
  return {
    get: (key) => (guard(key), store.get(key)),
    set: (key, value) => (guard(key), store.set(key, value)),
    list: (prefix) => (guard(prefix), store.list(prefix)),
    delete: (key) => (guard(key), store.delete(key)),
  };
}

function assertPublic(dataset: Dataset): void {
  const modes = [dataset.snapshot.inventoryMode, dataset.radar.inventoryMode, dataset.inventory?.mode ?? "demo"];
  if (modes.some((mode) => mode !== "demo")) throw new Error(`seed: dataset is not demo mode (${modes.join(", ")})`);
}

function count(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${flag} must be a whole number`);
  return n;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "max-contacts": { type: "string" },
      "max-details": { type: "string" },
      "max-direct": { type: "string" },
      budget: { type: "string" },
    },
  });
  const env = { ...(await readDotEnv(".env")), ...process.env };
  const apiKey = env.STRING_API_KEY?.trim() || undefined;
  console.log(`String: ${apiKey ? "API key found" : "keyless mode"}`);

  const store = publicOnly(new FileStore(".local-store"));
  // Saved public pages are not redistributed with the repository; a missing one is skipped with a plain note.
  const fixture = (name: string) =>
    readFile(`fixtures/${name}`, "utf8").catch(() => {
      console.warn(`No saved page at fixtures/${name}; a browser step that cannot run live is skipped and says so.`);
      return undefined;
    });
  const [hotelsbyday, byhours, byhoursData, nappr] = await Promise.all([
    fixture("hotelsbyday-all.html"),
    fixture("byhours-listing.html"),
    fixture("byhours-search.json"),
    fixture("nappr-listing.html"),
  ]);

  const dataset = await runPipeline(
    {
      trigger: "seed",
      maxContactLookups: count(values["max-contacts"], "max-contacts"),
      maxDetailFetches: count(values["max-details"], "max-details"),
      maxDirectChecks: count(values["max-direct"], "max-direct"),
      napprProviders: parseNapprProviders(env.DAYBOOK_NAPPR_PROVIDERS),
      fallbackHtml: { capturedAt: FALLBACK_CAPTURED_AT, hotelsbyday, byhours, byhoursData, nappr },
    },
    {
      store,
      string: createStringClient({ apiKey, store, budgetCredits: count(values.budget, "budget") }),
      llm: createLlm(env),
      emailFinder: createEmailFinder(env),
      onProgress: (_run, step) => console.log(`  ${step.status.padEnd(7)} ${step.label}${step.detail ? `: ${step.detail}` : ""}`),
    },
  );
  // A crawl the pipeline would not serve (a keyless rebuild over a keyed dataset, a source gone, far fewer leads) does
  // not become the bundled seed either.
  const held = dataset.runs[0]?.steps.find((s) => s.id === "publish" && s.status === "skipped");
  if (held) {
    console.error(`seed/seed.json left as it is. ${held.skippedReason ?? ""}`.trim());
    process.exitCode = 1;
    return;
  }
  // The pipeline compares with the local store's dataset, which may be missing (a fresh clone) or older than the
  // bundled seed: the seed itself must pass the same test, or a keyless rebuild would replace a keyed seed.
  const bundled = existsSync("seed/seed.json") ? (JSON.parse(await readFile("seed/seed.json", "utf8")) as Dataset) : null;
  const hold = publishHold(bundled, { snapshot: dataset.snapshot, leads: dataset.leads, keyless: !apiKey }, dataset.snapshot.date);
  if (hold?.held) {
    console.error(`seed/seed.json left as it is, because ${hold.why}.`);
    process.exitCode = 1;
    return;
  }
  // A rebuild replays cached pages. Keep the newest run, and of the older ones only those that made live String calls,
  // so the Runs screen shows real crawls and one rebuild rather than a rebuild per edit.
  dataset.runs = dataset.runs.filter((r, i) => i === 0 || r.totals.calls > r.totals.cached);
  assertPublic(dataset);

  await writeFile("seed/seed.json", `${JSON.stringify(dataset)}\n`);
  const [run] = dataset.runs;
  console.log(
    `seed/seed.json: ${dataset.snapshot.hotels.length} hotels, ${dataset.leads.length} leads, ` +
      `${dataset.alerts.length} alerts` +
      (run ? `, ${run.totals.calls} String calls (${run.totals.cached} cached, ${run.totals.credits} credits)` : ""),
  );
  const live = run?.steps.flatMap((s) => s.calls).filter((c) => !c.cached) ?? [];
  if (live.length) console.log(`WARNING: ${live.length} String calls were not served from the cache`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
