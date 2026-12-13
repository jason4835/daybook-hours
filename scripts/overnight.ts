/**
 * npx tsx scripts/overnight.ts (--dry-run | --write) [--in seed/seed.json] [--out PATH] [--max N] [--date YYYY-MM-DD]
 *
 * One of --dry-run or --write is required: without either it prints this usage and calls nothing, since the step
 * spends String credits and --write replaces the dataset file.
 * Runs only the overnight step: one String `googlehotels/hotel` call for the best leads Google Hotels was matched to
 * (up to --max, default 40), for one night (check-in --date, default tonight in New York). Puts each hotel's lowest
 * nightly rate and its own website's offer on the dataset, logs the step as a run (the Runs page shows its calls),
 * and writes the dataset back to --out (default: the --in file, which the app serves until a crawl stores one).
 * Needs STRING_API_KEY in .env or the environment; without it the step is skipped and nothing is written.
 * --dry-run reads and prints but writes nothing; --write also writes the dataset. Answers are cached in .local-store/.
 */
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { FileStore, createStringClient, type Dataset } from "../engine";
import { tonightMarket } from "../engine/radar";
import { overnightScriptMode, runTonightOnly } from "../engine/tonight";

/** KEY=value lines; # comments; optional quotes. Variables already set in the environment win. Never printed. */
function loadEnv(file: string): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trimStart().startsWith("#")) continue;
    const value = m[2].replace(/^(["'])(.*)\1$/, "$2");
    if (process.env[m[1]] === undefined && value !== "") process.env[m[1]] = value;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      in: { type: "string", default: "seed/seed.json" },
      out: { type: "string" },
      max: { type: "string" },
      date: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      write: { type: "boolean", default: false },
    },
  });
  const mode = overnightScriptMode({ write: values.write, dryRun: values["dry-run"] });
  if (!mode) {
    console.error("Choose one: --dry-run (calls String, writes nothing) or --write (calls String and writes the dataset).");
    console.error("npx tsx scripts/overnight.ts (--dry-run | --write) [--in seed/seed.json] [--out PATH] [--max N] [--date YYYY-MM-DD]");
    process.exitCode = 1;
    return;
  }
  loadEnv(".env");
  const max = values.max === undefined ? undefined : Number(values.max);
  if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 300)) throw new Error("--max must be a whole number from 1 to 300");
  if (values.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) throw new Error("--date must be YYYY-MM-DD");

  const dataset = JSON.parse(readFileSync(values.in!, "utf8")) as Dataset;
  const apiKey = process.env.STRING_API_KEY || undefined;
  const string = createStringClient({ apiKey, store: new FileStore(".local-store") });
  const { dataset: next, run } = await runTonightOnly(string, dataset, { date: values.date, max });

  const step = run.steps[0];
  console.log(`Overnight step: ${step.status}. ${step.error ?? step.skippedReason ?? step.detail ?? ""}`);
  console.log(`${run.totals.calls} String calls (${run.totals.cached} cached).`);
  if (step.status !== "done") {
    process.exitCode = step.status === "error" ? 1 : 0;
    return;
  }
  const market = tonightMarket(next.snapshot.hotels);
  const all = market.cells.find((c) => c.zone === "all" && c.window === "any");
  console.log(
    `${market.hotels.length} of ${market.read} hotels with an overnight rate have a public day price to compare` +
      (all ? `; median day price ${Math.round(all.median * 100)}% of the same hotel's overnight rate.` : "."),
  );
  if (mode === "dry-run") {
    console.log("Dry run: nothing written.");
    return;
  }
  const out = values.out ?? values.in!;
  await writeFile(out, `${JSON.stringify(next)}\n`);
  console.log(`Wrote ${out}.`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
