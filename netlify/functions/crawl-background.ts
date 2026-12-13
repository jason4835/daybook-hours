import type { Config } from "@netlify/functions";
import { z } from "zod";
import { KEYS, runPipeline, type Dataset, type PipelineOptions } from "../../engine";
import type { Contact, Run, RunTrigger } from "../../shared/types";
import { seedIsNewer } from "./lib/data";
import { INTERNAL_HEADER, internalToken, productionDeps, readSiteFile, type AiCaller, type Deps } from "./lib/deps";
import { runLucyRoutines } from "./lib/lucy";
import { sameString } from "./lib/session";

const CrawlRequest = z.strictObject({ runId: z.string().regex(/^[\w-]{1,80}$/) });

/** Public pages saved through String on this date; used only when a stealth-browser step cannot run (no key). */
const FALLBACK_CAPTURED_AT = "2026-12-11";

async function fallbackHtml(): Promise<PipelineOptions["fallbackHtml"]> {
  const read = (name: string) => readSiteFile("fixtures", name).catch(() => undefined);
  const [hotelsbyday, byhours, byhoursData, nappr] = await Promise.all([
    read("hotelsbyday-all.html"),
    read("byhours-listing.html"),
    read("byhours-search.json"),
    read("nappr-listing.html"),
  ]);
  return { capturedAt: FALLBACK_CAPTURED_AT, hotelsbyday, byhours, byhoursData, nappr };
}

/**
 * On a new site the store is empty, and the pipeline only falls back to (and diffs against) what the store holds. Without
 * this, a source failing on the first crawl would replace the bundled seed with a degraded dataset and lose its
 * contacts. So an empty store is first given the seed: its dataset, its snapshot, and each lead's contacts (only where
 * none are stored). A store whose dataset was read after the seed is left alone; one read before it (the deploy
 * bundles a later crawl) is replaced the same way, so the crawl compares against the later reading.
 */
export async function primeFromSeed(deps: Deps): Promise<boolean> {
  const stored = await deps.store.get<Dataset>(KEYS.dataset);
  const seed = await deps.seed();
  if (seed.snapshot.hotels.length === 0) return false;
  if (stored && !seedIsNewer(seed, stored)) return false;
  await deps.store.set(KEYS.snapshot(seed.snapshot.date), seed.snapshot);
  for (const lead of seed.leads) {
    if (lead.contacts.length === 0) continue;
    const stored = await deps.store.get<Contact[]>(KEYS.contacts(lead.id));
    if (!stored?.length) await deps.store.set(KEYS.contacts(lead.id), lead.contacts);
  }
  // Last, so a crash part-way leaves the store "empty" and the next crawl primes again.
  await deps.store.set(KEYS.dataset, seed);
  return true;
}

/**
 * Whose AI budget a crawl spends: "manual" runs are started by a signed-in person (POST /api/runs requires it);
 * every other trigger ("daily" from cron-daily, and "cli" / "seed" should one ever arrive here) is scheduled work.
 */
export function aiCallerFor(trigger: RunTrigger): AiCaller {
  return trigger === "manual" ? "member" : "system";
}

/**
 * Runs one queued crawl to the end. The platform has already answered the caller with 202, so failures are written to
 * the run (for the Runs page) rather than returned.
 */
export async function crawl(req: Request, deps: Deps): Promise<void> {
  const expected = internalToken(deps.config);
  const given = req.headers.get(INTERNAL_HEADER);
  if (!expected || !given || !sameString(given, expected)) {
    console.warn("crawl-background: ignored a call without the internal token");
    return;
  }
  const parsed = CrawlRequest.safeParse(await req.json().catch(() => null));
  const queued = parsed.success ? await deps.store.get<Run>(KEYS.run(parsed.data.runId)) : null;
  if (!queued || queued.status !== "queued") {
    console.warn("crawl-background: no queued run to start");
    return;
  }

  let latest: Run = { ...queued, status: "running" };
  await deps.store.set(KEYS.run(queued.id), latest);
  try {
    if (await primeFromSeed(deps)) console.log("crawl-background: primed an empty store from the bundled seed");
    await runPipeline(
      { trigger: queued.trigger, runId: queued.id, fallbackHtml: await fallbackHtml(), napprProviders: deps.config.napprProviders },
      {
        store: deps.store,
        string: deps.stringClient(),
        llm: deps.llm(aiCallerFor(queued.trigger)),
        emailFinder: deps.emailFinder(),
        onProgress: async (run) => {
          latest = run;
          await deps.store.set(KEYS.run(run.id), run);
        },
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`crawl-background: run ${queued.id} failed:`, message);
    await deps.store.set(KEYS.run(queued.id), {
      ...latest,
      status: "error",
      endedAt: deps.now().toISOString(),
      error: message,
    } satisfies Run);
    return;
  }
  // A fresh dataset exists now: after the morning's scheduled crawl, Lucy's routines (template drafts only, no Claude).
  // Never fails the crawl. (runLucyRoutines already catches everything, so the handler below is a second fence.)
  if (queued.trigger !== "daily") return;
  /* v8 ignore next */
  await runLucyRoutines(deps, { origin: new URL(req.url).origin }).catch((error: unknown) => {
    console.error("crawl-background: Lucy routines failed:", error instanceof Error ? error.message : String(error));
  });
}

export default async (req: Request): Promise<void> => {
  await crawl(req, productionDeps());
};

export const config: Config = {
  // Background Function: the caller gets 202 at once and the crawl may run for up to 15 minutes. Not routed under
  // /api: it is reached at /.netlify/functions/crawl-background and only acts on a request carrying the internal token.
  background: true,
  // Relative to this file. They land at the same repo-relative paths in the bundle, next to the site root cwd.
  includedFiles: [
    "../../fixtures/hotelsbyday-all.html",
    "../../fixtures/byhours-listing.html",
    "../../fixtures/byhours-search.json",
    "../../fixtures/nappr-listing.html",
    // This list replaces netlify.toml's included_files for this function, so the seed must be named again here.
    "../../seed/seed.json",
  ],
};
