/**
 * The first crawl on a fresh deployment, with the real engine: the store is empty, so `primeFromSeed` gives it the
 * bundled dataset, which the pipeline then uses as the previous reading (reuse, carry-forward, alerts).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStringClient, KEYS, MemoryStore, runPipeline, type Dataset, type Store } from "../../../engine";
import { dayusePageIds, dayusePages, fakeStringApi, fixture, HAS_CRAWL_PAGES, serveDayuse, type Serve } from "../../../engine/pipeline.test-helper";
import { primeFromSeed } from "../crawl-background";
import { loadDataset } from "../lib/data";
import { testDeps } from "./fakes";

const fallbackHtml = {
  capturedAt: "2026-12-11",
  hotelsbyday: fixture("hotelsbyday-all.html"),
  byhours: fixture("byhours-listing.html"),
  nappr: fixture("nappr-listing.html"),
};

/** One keyless crawl at `at` for New York date `date`, through the saved public pages. */
async function crawlAt(at: string, date: string, store: Store, serve: Serve, trigger: "seed" | "daily" = "daily"): Promise<Dataset> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(at));
  const api = fakeStringApi([], serve);
  const string = createStringClient({ store, fetchImpl: api.fetchImpl, budgetCredits: 500 }, { sleep: async () => {} });
  return runPipeline(
    { trigger, date, fallbackHtml, maxDetailFetches: 3, maxDirectChecks: 2, maxContactLookups: 2 },
    { store, string, llm: null, pause: async () => {} },
  );
}

const page4Fails = (drop: string[] = []) => serveDayuse(dayusePages(drop), (page) => (page === 4 ? 404 : undefined));
const step = (d: Dataset, id: string) => d.runs[0].steps.find((s) => s.id === id)!;

describe("first crawl on a fresh deployment", () => {
  afterEach(() => vi.useRealTimers());

  it.skipIf(!HAS_CRAWL_PAGES)("carries forward from the bundled dataset and compares against it when it is from an earlier day", async () => {
    const seed = await crawlAt("2026-12-11T15:00:00.000Z", "2026-12-11", new MemoryStore(), serveDayuse(dayusePages()), "seed");
    const deps = testDeps({ seed: async () => seed });
    expect(await primeFromSeed(deps)).toBe(true);

    const gone = dayusePageIds()[1][0];
    const dataset = await crawlAt("2026-12-12T11:00:00.000Z", "2026-12-12", deps.store, page4Fails([gone]));
    expect(step(dataset, "dayuse").detail).toBe(
      "Warning: 39 of 49 hotels read across 5 pages; page 4 failed after 3 tries, so 10 hotels are carried forward from the reading of Dec 11; hours as listed on Dec 12 (Dec 11 for those carried forward)",
    );
    expect(dataset.snapshot.listings.filter((l) => l.platform === "dayuse")).toHaveLength(49);
    const onDayuse = (d: Dataset) => d.snapshot.hotels.filter((h) => h.presence.some((p) => p.platform === "dayuse")).length;
    expect(onDayuse(dataset)).toBe(onDayuse(seed) - 1);
    // The bundled reading is from Dec 11, by the same sources: the only alert is the hotel that really left.
    expect(step(dataset, "score").detail).toMatch(/, 1 alerts against 2026-12-11$/);
    expect(dataset.alerts.map((a) => a.type)).toEqual(["delisted"]);
    expect(dataset.runs.map((r) => r.trigger)).toEqual(["daily", "seed"]);
    expect((deps.store.data.get(KEYS.dataset) as Dataset).snapshot.runId).toBe(dataset.runs[0].id);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("raises no alerts against a bundled dataset from the same day, but still carries forward from it", async () => {
    // Read at 1:35am New York time on Dec 12, as the bundled seed was; the crawl runs at 6am the same day.
    const seed = await crawlAt("2026-12-12T06:35:00.000Z", "2026-12-12", new MemoryStore(), serveDayuse(dayusePages()), "seed");
    const deps = testDeps({ seed: async () => seed });
    await primeFromSeed(deps);

    const dataset = await crawlAt("2026-12-12T11:00:00.000Z", "2026-12-12", deps.store, page4Fails());
    // Carried listings read on the run's own date need no separate date in brackets.
    expect(step(dataset, "dayuse").detail).toBe(
      "Warning: 40 of 50 hotels read across 5 pages; page 4 failed after 3 tries, so 10 hotels are carried forward from the reading of Dec 12; hours as listed on Dec 12",
    );
    expect(step(dataset, "score").detail).toMatch(/; nothing to compare yet$/);
    expect(step(dataset, "score").detail).not.toMatch(/alerts/);
    expect(dataset.alerts).toEqual([]);
    // The crawl's own snapshot replaces the bundled one under the same date.
    expect((deps.store.data.get(KEYS.snapshot("2026-12-12")) as Dataset["snapshot"]).runId).toBe(dataset.runs[0].id);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("without the bundled dataset, a failed page has nothing to carry forward (what the empty store did)", async () => {
    const dataset = await crawlAt("2026-12-12T11:00:00.000Z", "2026-12-12", new MemoryStore(), page4Fails());
    expect(step(dataset, "dayuse").detail).toMatch(/page 4 failed after 3 tries, and there is no earlier reading to carry forward from/);
    expect(dataset.snapshot.listings.filter((l) => l.platform === "dayuse")).toHaveLength(40);
  });
});

describe("a deploy that bundles a later crawl than the one stored", () => {
  afterEach(() => vi.useRealTimers());

  it.skipIf(!HAS_CRAWL_PAGES)("shows the bundled dataset, and gives it to the store before the next crawl", async () => {
    const older = await crawlAt("2026-12-12T11:00:00.000Z", "2026-12-12", new MemoryStore(), page4Fails(), "daily");
    const seed = await crawlAt("2026-12-12T19:40:00.000Z", "2026-12-12", new MemoryStore(), serveDayuse(dayusePages()), "seed");
    const deps = testDeps({ seed: async () => seed });
    await deps.store.set(KEYS.dataset, older);

    const shown = await loadDataset(deps);
    expect(shown.dataset.snapshot.capturedAt).toBe(seed.snapshot.capturedAt);
    expect(shown.freshness.source).toBe("seed");
    // Reading does not write: the stored dataset is replaced only when a crawl starts.
    expect((deps.store.data.get(KEYS.dataset) as Dataset).snapshot.capturedAt).toBe(older.snapshot.capturedAt);

    expect(await primeFromSeed(deps)).toBe(true);
    expect((deps.store.data.get(KEYS.dataset) as Dataset).snapshot.capturedAt).toBe(seed.snapshot.capturedAt);
    expect(await primeFromSeed(deps)).toBe(false);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("keeps a stored dataset that was read after the bundled one", async () => {
    const seed = await crawlAt("2026-12-12T06:35:00.000Z", "2026-12-12", new MemoryStore(), serveDayuse(dayusePages()), "seed");
    const newer = await crawlAt("2026-12-13T11:00:00.000Z", "2026-12-13", new MemoryStore(), serveDayuse(dayusePages()), "daily");
    const deps = testDeps({ seed: async () => seed });
    await deps.store.set(KEYS.dataset, newer);

    const shown = await loadDataset(deps);
    expect(shown.dataset.snapshot.capturedAt).toBe(newer.snapshot.capturedAt);
    expect(shown.freshness.source).toBe("live");
    expect(await primeFromSeed(deps)).toBe(false);
    expect((deps.store.data.get(KEYS.dataset) as Dataset).snapshot.capturedAt).toBe(newer.snapshot.capturedAt);
  });
});
