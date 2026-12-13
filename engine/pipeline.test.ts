import { load } from "cheerio";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Contact, Lead, Listing, Run, Snapshot } from "../shared/types";
import { parseDayuseListing } from "./adapters/dayuse";
import type { GoogleHotel } from "./adapters/google";
import { applyGoogle, carryForward, dropTooOld, googleRowsOf, holdReason, publishHold, readTonight, runPipeline, sameHotel, stayDateFor, tonightDetail, weekOf, withOvernight } from "./pipeline";
import { dayusePageIds, dayusePages, daybreakWithoutMap, fakeStringApi, fixture, HAS_CRAWL_PAGES, serveDayuse, type Serve } from "./pipeline.test-helper";
import { resolveHotels } from "./resolve";
import { buildDaySheet } from "./sheet";
import { MemoryStore } from "./store";
import { createStringClient, type ClientInternals } from "./string/client";
import { KEYS, type Dataset, type PipelineOptions, type StringClient } from "./types";

const fallbackHtml: PipelineOptions["fallbackHtml"] = {
  capturedAt: "2026-12-11",
  hotelsbyday: fixture("hotelsbyday-all.html"),
  byhours: fixture("byhours-listing.html"),
  nappr: fixture("nappr-listing.html"),
};

interface FakeSetup {
  budgetCredits?: number;
  apiKey?: string;
  down?: string[];
  connect?: ClientInternals["connect"];
  serve?: Serve;
}

async function crawl(store: MemoryStore, opts: Partial<PipelineOptions> = {}, setup: FakeSetup = {}) {
  const api = fakeStringApi(setup.down, setup.serve);
  const string = createStringClient(
    { store, fetchImpl: api.fetchImpl, budgetCredits: setup.budgetCredits ?? 500, apiKey: setup.apiKey },
    { sleep: async () => {}, connect: setup.connect },
  );
  const progress: string[] = [];
  const pauses: number[] = [];
  const dataset = await runPipeline(
    { trigger: "cli", date: "2026-12-11", maxDetailFetches: 3, maxDirectChecks: 2, maxContactLookups: 2, ...opts },
    {
      store,
      string,
      llm: null,
      onProgress: (_run, step) => void progress.push(`${step.id}:${step.status}`),
      pause: async (ms) => void pauses.push(ms),
    },
  );
  return { dataset, requests: api.requests, progress, pauses };
}

const statuses = (run: Run) => Object.fromEntries(run.steps.map((s) => [s.id, s.status]));

/** The read dates the day sheets of the hotels on `platform` show for it, by the hotel's listing id there. */
function sheetReadOn(d: Dataset, platform: string): Map<string, string | undefined> {
  const { hotels, listings, sources } = d.snapshot;
  const out = new Map<string, string | undefined>();
  for (const h of hotels) {
    const on = h.presence.find((p) => p.platform === platform);
    if (!on) continue;
    out.set(on.platformHotelId ?? h.id, buildDaySheet(h, hotels, { listings, sources }).checked.find((c) => c.platform === platform)?.readOn);
  }
  return out;
}

describe("runPipeline, keyless, from saved public pages", () => {
  it.skipIf(!HAS_CRAWL_PAGES)("crawls every source, keeps the run honest about the browser steps, and persists everything", async () => {
    const store = new MemoryStore();
    const { dataset, requests, progress } = await crawl(store, { fallbackHtml });
    const run = dataset.runs[0];

    expect(run.steps.map((s) => s.id)).toEqual([
      "dayuse",
      "daybreak",
      "resortpass",
      "hotelsbyday",
      "byhours",
      "nappr",
      "resolve",
      "dayuse-detail",
      "google",
      "direct",
      "overnight",
      "contacts",
      "score",
      "publish",
    ]);
    expect(run).toMatchObject({ status: "done", keyless: true, trigger: "cli" });
    expect(statuses(run)).toMatchObject({
      dayuse: "done",
      daybreak: "done",
      resortpass: "done",
      hotelsbyday: "skipped",
      byhours: "skipped",
      nappr: "skipped",
      resolve: "done",
      "dayuse-detail": "done",
      google: "skipped",
      direct: "done",
      overnight: "skipped",
      score: "done",
      publish: "done",
    });
    expect(run.steps.find((s) => s.id === "overnight")!.skippedReason).toBe("Needs STRING_API_KEY");
    expect(dataset.snapshot.hotels.some((h) => h.overnight)).toBe(false);
    expect(run.steps.at(-1)!.detail).toBe(`First dataset: ${dataset.leads.length} leads`);
    const hbd = run.steps.find((s) => s.id === "hotelsbyday")!;
    expect(hbd.skippedReason).toBe("Needs STRING_API_KEY for the stealth browser. Used the public page saved on 2026-12-11.");
    expect(hbd.counts).toEqual({ listings: 80 });
    expect(run.steps.find((s) => s.id === "google")!.skippedReason).toBe("Needs STRING_API_KEY");

    // Fetch steps carry the String calls they made; every listing page and its follow-up pages were read.
    const dayuse = run.steps.find((s) => s.id === "dayuse")!;
    expect(dayuse.calls.map((c) => c.surface)).toEqual(["fetch", "fetch", "fetch", "fetch", "fetch"]);
    expect(dayuse.calls.every((c) => c.ok && c.credits === 1 && !c.cached)).toBe(true);
    expect(requests.filter((r) => r.url?.includes("dayuse.com/s/"))).toHaveLength(5);

    const platforms = new Set(dataset.snapshot.listings.map((l) => l.platform));
    expect([...platforms].sort()).toEqual(["byhours", "daybreak", "dayuse", "hotelsbyday", "nappr", "resortpass"]);
    expect(dataset.snapshot.listings.filter((l) => l.platform === "nappr")).toHaveLength(69);
    expect(dataset.inventory).toMatchObject({ mode: "demo" });
    expect(dataset.inventory!.hotels).toHaveLength(69);
    // The fake serves the same Dayuse page five times, so 50 Dayuse hotels, not 235.
    expect(dataset.snapshot.hotels.length).toBeGreaterThan(120);
    expect(dataset.leads.length).toBeGreaterThan(50);
    expect(dataset.leads[0].rank).toBe(1);
    expect(dataset.brief?.weekOf).toBe(weekOf("2026-12-11"));
    expect(run.totals).toMatchObject({ listings: dataset.snapshot.listings.length, hotels: dataset.snapshot.hotels.length, leads: dataset.leads.length });

    // Public data only: nothing commission-related ever reaches the dataset.
    expect(JSON.stringify(dataset).toLowerCase()).not.toContain("commission");

    const stored = (value: unknown) => JSON.parse(JSON.stringify(value));
    expect(await store.get<Dataset>(KEYS.dataset)).toEqual(stored(dataset));
    expect(await store.get<Snapshot>(KEYS.snapshot("2026-12-11"))).toEqual(stored(dataset.snapshot));
    expect(await store.get(KEYS.alerts("2026-12-11"))).toEqual(stored(dataset.alerts));
    expect(await store.get<Run>(KEYS.run(run.id))).toEqual(stored(run));
    expect(progress).toContain("dayuse:running");
    expect(progress).toContain("score:done");
  });

  it.skipIf(!HAS_CRAWL_PAGES)("serves a second run from the cache and keeps the newest runs first", async () => {
    const store = new MemoryStore();
    const first = await crawl(store, { fallbackHtml });
    const second = await crawl(store, { fallbackHtml });
    const run = second.dataset.runs[0];
    expect(second.dataset.runs.map((r) => r.id)).toEqual([run.id, first.dataset.runs[0].id]);
    const calls = run.steps.flatMap((s) => s.calls);
    // Only successful answers are cached; the fake's 404 pages are asked again.
    expect(calls.filter((c) => c.ok).length).toBeGreaterThan(5);
    expect(calls.filter((c) => c.ok).every((c) => c.cached && c.credits === 0)).toBe(true);
    expect(calls.filter((c) => !c.ok).every((c) => !c.cached)).toBe(true);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("rebuilds with a zero budget from the cache only, passing over pages it would have to buy", async () => {
    const store = new MemoryStore();
    await crawl(store, { fallbackHtml });
    const { dataset } = await crawl(store, { fallbackHtml, maxDetailFetches: 6 }, { budgetCredits: 0 });
    const run = dataset.runs[0];
    expect(run.status).toBe("done");
    expect(run.totals.credits).toBe(0);
    expect(run.steps.flatMap((s) => s.calls).filter((c) => c.ok).every((c) => c.cached)).toBe(true);
    const detail = run.steps.find((s) => s.id === "dayuse-detail")!;
    expect(detail.status).toBe("done");
    expect(detail.detail).toMatch(/pages passed over: not in today’s cache/);
    // A pass-over is not a spent budget: the contact step still runs on what is cached.
    expect(run.steps.find((s) => s.id === "contacts")!.status).not.toBe("skipped");
  });

  it.skipIf(!HAS_CRAWL_PAGES)("says BYHOURS rendered only part of the hotels its page states", async () => {
    const { dataset } = await crawl(new MemoryStore(), { fallbackHtml });
    expect(dataset.runs[0].steps.find((s) => s.id === "byhours")!.detail).toBe("8 of 12 hotels (the rest load on scroll) from the saved page (hours as listed on Dec 11)");
  });

  it.skipIf(!HAS_CRAWL_PAGES)("without a key, reads BYHOURS from the saved page and its saved data response together", async () => {
    const { dataset } = await crawl(new MemoryStore(), { fallbackHtml: { ...fallbackHtml, byhoursData: fixture("byhours-search.json") } });
    const step = dataset.runs[0].steps.find((s) => s.id === "byhours")!;
    expect(step.status).toBe("skipped");
    expect(step.detail).toBe(
      "12 of 12 hotels from the saved page and its saved data response (captured Dec 11; hours and prices for stays on Dec 12); 1 only on the page",
    );
    expect(step.counts).toEqual({ listings: 12 });
    const byhours = dataset.snapshot.listings.filter((l) => l.platform === "byhours");
    expect(byhours).toHaveLength(12);
    expect(byhours.filter((l) => l.lat !== undefined)).toHaveLength(11);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("reuses the previous dataset's browser listings when there is no key and no saved page", async () => {
    const store = new MemoryStore();
    await crawl(store, { fallbackHtml });
    const { dataset } = await crawl(store);
    const nappr = dataset.runs[0].steps.find((s) => s.id === "nappr")!;
    expect(nappr.status).toBe("skipped");
    expect(nappr.skippedReason).toBe("Needs STRING_API_KEY for the stealth browser. Reused 69 listings read Dec 11.");
    expect(dataset.snapshot.listings.filter((l) => l.platform === "nappr")).toHaveLength(69);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("crawls only the selected sources and still finishes", async () => {
    const store = new MemoryStore();
    const { dataset, requests } = await crawl(store, { sources: ["resortpass"] });
    expect(requests.every((r) => r.surface === "search" || r.url?.includes("resortpass"))).toBe(true);
    expect(statuses(dataset.runs[0])).toMatchObject({ dayuse: "skipped", resortpass: "done", score: "done" });
    expect(dataset.snapshot.listings.every((l) => l.platform === "resortpass")).toBe(true);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("stops spending when the credit budget is used up and still scores what it collected", async () => {
    const store = new MemoryStore();
    const { dataset } = await crawl(store, { fallbackHtml }, { budgetCredits: 7 });
    const run = dataset.runs[0];
    expect(run.status).toBe("done");
    expect(statuses(run)).toMatchObject({ dayuse: "done", resolve: "done", score: "done" });
    const skipped = run.steps.filter((s) => s.skippedReason?.startsWith("Credit budget used up"));
    expect(skipped.map((s) => s.id)).toEqual(expect.arrayContaining(["resortpass", "dayuse-detail", "direct", "contacts"]));
    expect(run.totals.credits).toBeLessThanOrEqual(7);
    expect(dataset.leads.length).toBeGreaterThan(0);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("keeps a failing source's previous listings and marks the step as an error", async () => {
    const store = new MemoryStore();
    await crawl(store, { fallbackHtml });
    for (const key of await store.list("raw/")) await store.delete(key);
    const { dataset } = await crawl(store, { fallbackHtml }, { down: ["daybreakhotels.com"] });
    const daybreak = dataset.runs[0].steps.find((s) => s.id === "daybreak")!;
    expect(daybreak.status).toBe("error");
    expect(daybreak.error).toMatch(/Reused 39 listings read Dec \d+\.$/);
    expect(dataset.snapshot.listings.filter((l) => l.platform === "daybreak")).toHaveLength(39);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("does not report '0 found' when every String call of a step failed", async () => {
    const store = new MemoryStore();
    const { dataset } = await crawl(store, { fallbackHtml, sources: ["dayuse", "hotelsbyday", "nappr", "direct"] }, { down: ["dayuse.com/hotels/"] });
    const detail = dataset.runs[0].steps.find((s) => s.id === "dayuse-detail")!;
    expect(detail.status).toBe("error");
    expect(detail.error).toMatch(/^All 3 String calls failed/);
  });
});

describe("runPipeline with an API key", () => {
  it.skipIf(!HAS_CRAWL_PAGES)("falls back to the saved page when a browser session fails, without leaking the key", async () => {
    const store = new MemoryStore();
    const apiKey = "sk-test-not-a-real-key";
    const { dataset } = await crawl(
      store,
      { fallbackHtml, maxWhitespaceQueries: 1 },
      { apiKey, connect: async () => Promise.reject(new Error(`connect refused for ${apiKey}`)) },
    );
    const run = dataset.runs[0];
    expect(run.keyless).toBe(false);
    const hbd = run.steps.find((s) => s.id === "hotelsbyday")!;
    expect(hbd.status).toBe("error");
    expect(hbd.error).toBe("connect refused for [redacted] Used the public page saved on 2026-12-11.");
    expect(hbd.calls).toMatchObject([{ surface: "browser", ok: false, keyless: false }]);
    expect(dataset.snapshot.listings.filter((l) => l.platform === "hotelsbyday")).toHaveLength(80);
    expect(run.steps.find((s) => s.id === "google")!.status).toBe("error");
    expect(run.status).toBe("done");
    expect(JSON.stringify(await store.get(KEYS.run(run.id)))).not.toContain(apiKey);
    expect(JSON.stringify(dataset)).not.toContain(apiKey);
  });
});

describe.skipIf(!HAS_CRAWL_PAGES)("applyGoogle", () => {
  const at = "2026-12-11T20:00:00.000Z";
  const dayuse = HAS_CRAWL_PAGES ? parseDayuseListing(fixture("dayuse-s.html"), at)!.listings : [];
  const aliz = dayuse.find((l) => l.platformHotelId === "10617")!;
  const hotels = aliz ? resolveHotels([aliz], null) : [];
  const row = (token: string, name: string, extra: Partial<GoogleHotel> = {}): GoogleHotel => ({
    propertyToken: token,
    name,
    url: `https://www.google.com/travel/hotels/entity/${token}`,
    category: "hotel",
    stars: 4,
    zone: "midtown",
    ...extra,
  });

  it("fills missing attributes on a known hotel without overwriting platform data", () => {
    const { hotels: out, matched, whitespace } = applyGoogle(
      hotels,
      [row("a", "Aliz Hotel Times Square", { lat: aliz.lat, lng: aliz.lng, website: "https://www.alizhotel.com/", phone: "(212) 555-0100", rating: 4.1 })],
      at,
    );
    expect({ matched, whitespace }).toEqual({ matched: 1, whitespace: 0 });
    expect(out[0]).toMatchObject({ website: "https://www.alizhotel.com", phone: "(212) 555-0100", rating: hotels[0].rating });
    expect(out[0].sources.at(-1)).toMatchObject({ kind: "google", label: "Google Hotels" });
    expect(hotels[0].sources.some((s) => s.kind === "google")).toBe(false);
  });

  it("adds 3-5 star hotels in priority zones that are on no platform as whitespace", () => {
    const { hotels: out, whitespace } = applyGoogle(
      hotels,
      [
        row("w", "The Example Midtown Hotel", { lat: 40.7549, lng: -73.984, address: "1 W 42nd St, New York, NY 10036", rating: 4.5, reviewCount: 900 }),
        row("s", "Budget Stay Midtown", { stars: 2, lat: 40.7549, lng: -73.985 }),
        row("v", "Example Vacation Flat", { category: "vacation rental", lat: 40.755, lng: -73.986 }),
      ],
      at,
    );
    expect(whitespace).toBe(1);
    const added = out.find((h) => h.name === "The Example Midtown Hotel")!;
    expect(added).toMatchObject({ napprStatus: "not_on_nappr", presence: [], stars: 4, rating: 4.5, ratingSource: "google" });
    expect(added.zone.priority).toBe(true);
    expect(added.sources).toEqual([{ label: "Google Hotels", url: "https://www.google.com/travel/hotels/entity/w", kind: "google", capturedAt: at }]);
  });

  // Three hotels in the bundled dataset that took a neighbour's Google row within 40 m, website and all.
  const known = (id: string, name: string, lat: number, lng: number, address: string): Listing => ({
    platform: "dayuse",
    platformHotelId: id,
    name,
    url: `https://www.dayuse.com/hotels/usa/${id}`,
    address,
    city: "New York",
    state: "NY",
    lat,
    lng,
    slots: [],
    offers: [],
    capturedAt: at,
    via: "fetch",
  });
  const seedCases = resolveHotels(
    [
      known("cw", "Candlewood Suites Times Square", 40.7562912, -73.9929773, "339 W. 39th Street"),
      known("ff", "Fairfield Inn & Suites New York Manhattan/Times Square South", 40.7540652, -73.9942486, "338 W 36th St"),
      known("tb", "Tribeca Hotel FiDi", 40.7084448, -74.0136607, "102 Greenwich St, New York, NY 10006"),
    ],
    null,
  );
  const byName = (hs: typeof seedCases, start: string) => hs.find((h) => h.name.startsWith(start))!;
  const near = (h: (typeof seedCases)[number], dLat = 0.0002) => ({ lat: h.lat! + dLat, lng: h.lng! });

  it("does not give a hotel the Google row of a different hotel next door", () => {
    const rows = [
      row("dt", "DoubleTree by Hilton New York Times Square West", {
        ...near(byName(seedCases, "Candlewood")),
        website: "https://www.hilton.com/en/hotels/nycswdt-doubletree-new-york-times-square-west/",
        attributesOnly: true,
      }),
      row("pa", "Staypineapple, An Artful Hotel, Midtown New York", {
        ...near(byName(seedCases, "Fairfield")),
        website: "https://www.staypineapple.com/midtown-new-york",
        attributesOnly: true,
      }),
      row("cy", "Courtyard by Marriott New York World Trade Center Area", {
        ...near(byName(seedCases, "Tribeca")),
        website: "https://www.marriott.com/en-us/hotels/nycgc-courtyard-new-york-world-trade-center-area/overview/",
        attributesOnly: true,
      }),
    ];
    for (const r of rows) for (const h of seedCases) expect(sameHotel(r, h), `${r.name} / ${h.name}`).toBe(false);
    const { hotels: out, matched } = applyGoogle(seedCases, rows, at);
    expect(matched).toBe(0);
    for (const h of out) {
      expect(h.website, h.name).toBeUndefined();
      expect(h.sources.some((s) => s.kind === "google"), h.name).toBe(false);
    }
  });

  it("still matches the hotel's own row, but not a website on another group's domain", () => {
    const rows = [
      row("cw", "Candlewood Suites New York City Times Square", {
        ...near(byName(seedCases, "Candlewood")),
        website: "https://www.hilton.com/en/hotels/nycswdt-doubletree-new-york-times-square-west/",
        phone: "(212) 555-0101",
      }),
      row("ff", "Fairfield Inn & Suites by Marriott New York Manhattan/Times Square South", {
        ...near(byName(seedCases, "Fairfield")),
        website: "https://www.staypineapple.com/midtown-new-york",
        phone: "(212) 555-0102",
      }),
      row("tb", "Tribeca Hotel FiDi", {
        ...near(byName(seedCases, "Tribeca")),
        website: "https://www.marriott.com/en-us/hotels/nycgc-courtyard-new-york-world-trade-center-area/overview/",
        phone: "(212) 555-0103",
      }),
    ];
    const { hotels: out, matched } = applyGoogle(seedCases, rows, at);
    expect(matched).toBe(3);
    for (const h of out) {
      // Matched (the phone is filled in), but the website is another group's page.
      expect(h.phone, h.name).toMatch(/^\(212\) 555-010\d$/);
      expect(h.website, h.name).toBeUndefined();
    }
    // The group's own domain, or a domain that carries the brand, is still the hotel's own.
    const fairfield = row("ff", "Fairfield Inn & Suites by Marriott New York Manhattan/Times Square South", {
      ...near(byName(seedCases, "Fairfield")),
      website: "https://www.marriott.com/en-us/hotels/nycts-fairfield-inn-and-suites-new-york-manhattan-times-square-south/overview/",
    });
    const candlewood = row("cw", "Candlewood Suites Times Square", { ...near(byName(seedCases, "Candlewood")), website: "https://www.candlewoodsuitestimessquare.com/" });
    const ok = applyGoogle(seedCases, [fairfield, candlewood], at).hotels;
    expect(byName(ok, "Fairfield").website).toBe(fairfield.website);
    expect(byName(ok, "Candlewood").website).toBe("https://www.candlewoodsuitestimessquare.com");
  });
});

describe.skipIf(!HAS_CRAWL_PAGES)("Google Hotels carried forward", () => {
  const at = "2026-12-11T20:00:00.000Z";
  /** A first keyless crawl, then its stored dataset given Google details: Aliz's phone and one whitespace hotel. */
  async function withGoogle(store: MemoryStore, keyless = true) {
    const { dataset: first } = await crawl(store, { fallbackHtml });
    const aliz = first.snapshot.hotels.find((h) => h.presence.some((p) => p.platformHotelId === "10617"))!;
    const rows: GoogleHotel[] = [
      { propertyToken: "a", name: aliz.name, url: "https://www.google.com/travel/hotels/entity/a", zone: "midtown", lat: aliz.lat, lng: aliz.lng, phone: "(212) 555-0100", stars: 4 },
      {
        propertyToken: "w",
        name: "The Example Midtown Hotel",
        url: "https://www.google.com/travel/hotels/entity/w",
        category: "hotel",
        stars: 4,
        zone: "midtown",
        lat: 40.7549,
        lng: -73.984,
        website: "https://www.examplemidtown.com/",
        rating: 4.5,
        reviewCount: 900,
      },
    ];
    const hotels = applyGoogle(first.snapshot.hotels, rows, at).hotels;
    const runs = first.runs.map((r, i) => (i === 0 ? { ...r, keyless } : r));
    await store.set(KEYS.dataset, { ...first, snapshot: { ...first.snapshot, hotels }, runs });
    return { first, alizId: aliz.id };
  }


  it("without a key, applies the previous dataset's Google rows again instead of dropping them", async () => {
    const store = new MemoryStore();
    const { alizId } = await withGoogle(store);
    const { dataset } = await crawl(store, { fallbackHtml });
    const google = dataset.runs[0].steps.find((s) => s.id === "google")!;
    expect(google.status).toBe("skipped");
    expect(google.skippedReason).toBe("Needs STRING_API_KEY. Reused the Google Hotels details of 2 hotels read Dec 11.");
    // One row per hotel Google gave details to: a known hotel's only fills in attributes.
    const rows = googleRowsOf(await store.get<Dataset>(KEYS.dataset));
    expect(rows.map((r) => [r.propertyToken, r.attributesOnly, r.capturedAt])).toEqual([
      ["a", true, at],
      ["w", false, at],
    ]);
    const aliz = dataset.snapshot.hotels.find((h) => h.id === alizId)!;
    expect(aliz.phone).toBe("(212) 555-0100");
    // The carried source keeps the date it was read.
    expect(aliz.sources.find((s) => s.kind === "google")).toMatchObject({ capturedAt: at });
    const whitespace = dataset.snapshot.hotels.find((h) => h.name === "The Example Midtown Hotel")!;
    expect(whitespace).toMatchObject({ presence: [], website: "https://www.examplemidtown.com", rating: 4.5, ratingSource: "google" });
    expect(dataset.leads.some((l) => l.id === whitespace.id)).toBe(true);
    expect(dataset.runs[0].steps.at(-1)!.status).toBe("done");
  });

  it("with a key whose Google read fails, marks the step an error and still reuses the earlier rows", async () => {
    const store = new MemoryStore();
    await withGoogle(store);
    const { dataset } = await crawl(
      store,
      { fallbackHtml, maxWhitespaceQueries: 1 },
      { apiKey: "sk-test-not-a-real-key", connect: async () => Promise.reject(new Error("connect refused")) },
    );
    const google = dataset.runs[0].steps.find((s) => s.id === "google")!;
    expect(google.status).toBe("error");
    expect(google.error).toBe("All 13 String calls failed (first: HTTP 400). Reused the Google Hotels details of 2 hotels read Dec 11.");
    expect(dataset.snapshot.hotels.some((h) => h.name === "The Example Midtown Hotel")).toBe(true);
  });

  it("keeps the earlier Google rows when a keyed read suddenly gives details for under half as many hotels", async () => {
    const store = new MemoryStore();
    await withGoogle(store);
    const down = async () => {
      throw new Error("not available in this test");
    };
    // A key, and a Google Hotels integration that answers every search with no hotels.
    const string: StringClient = {
      hasKey: true,
      fetch: down,
      search: down,
      browser: down,
      integration: async <T,>() => ({ ok: true, status: 200, data: [] as T, cached: false, ms: 1 }),
      budgetRemaining: () => Number.POSITIVE_INFINITY,
      onCall: () => () => undefined,
    };
    const dataset = await runPipeline(
      { trigger: "cli", date: "2026-12-11", sources: ["nappr"], maxWhitespaceQueries: 1, maxNeighbourhoodQueries: 1 },
      { store, string, llm: null },
    );
    const google = dataset.runs[0].steps.find((s) => s.id === "google")!;
    expect(google.detail).toBe("Warning: Google Hotels gave details for 0 known or whitespace hotels against 2 last time; kept the earlier details (read Dec 11).");
    expect(dataset.snapshot.hotels.some((h) => h.name === "The Example Midtown Hotel")).toBe(true);
  });

  it("a keyless crawl does not replace a dataset built with a key; the run says why and nothing served changes", async () => {
    const store = new MemoryStore();
    const { first } = await withGoogle(store, false);
    const before = await store.get<Dataset>(KEYS.dataset);
    const { dataset } = await crawl(store, { fallbackHtml });
    const run = dataset.runs[0];
    const publish = run.steps.find((s) => s.id === "publish")!;
    expect(run.status).toBe("done");
    expect(publish.status).toBe("skipped");
    expect(publish.skippedReason).toBe(
      "Kept the previous dataset because this crawl ran without STRING_API_KEY and the dataset it would replace was built with one.",
    );
    expect(await store.get<Dataset>(KEYS.dataset)).toEqual(before);
    expect((await store.get<Snapshot>(KEYS.snapshot("2026-12-11")))!.runId).toBe(first.runs[0].id);
    // Stored as a run result, so Runs lists it with the reason.
    expect((await store.get<Run>(KEYS.run(run.id)))!.steps.find((s) => s.id === "publish")!.skippedReason).toMatch(/^Kept the previous dataset because/);
  });

  it("drops a carried find from a hotel's own site whose evidence offers no day room", async () => {
    const store = new MemoryStore();
    const { dataset: first } = await crawl(store, { fallbackHtml });
    const hotel = first.snapshot.hotels[0];
    const pool: Listing = {
      platform: "direct",
      platformHotelId: hotel.id,
      name: hotel.name,
      url: "https://www.example-hotel.com/stay/rooftop-pool",
      slots: [],
      offers: [],
      labels: [
        "While the pool is primarily reserved for hotel guests, a limited number of day passes and lounge seating may be available for non-guests on select dates.",
      ],
      capturedAt: at,
      via: "search",
    };
    await store.set(KEYS.dataset, { ...first, snapshot: { ...first.snapshot, listings: [...first.snapshot.listings, pool] } });
    const { dataset } = await crawl(store, { fallbackHtml });
    expect(dataset.snapshot.listings.filter((l) => l.platform === "direct")).toEqual([]);
    expect(dataset.runs[0].steps.find((s) => s.id === "direct")!.detail).toMatch(
      /; 1 earlier find was dropped because the page offers no day room \(a day pass to a pool or other amenity is not one\)$/,
    );
  });
});

describe.skipIf(!HAS_CRAWL_PAGES)("holdReason", () => {
  async function base(): Promise<Dataset> {
    return (await crawl(new MemoryStore(), { fallbackHtml })).dataset;
  }

  it("lets a comparable dataset through, and anything replace an empty or missing one", async () => {
    const d = await base();
    expect(holdReason(d, { snapshot: d.snapshot, leads: d.leads, keyless: true })).toBeUndefined();
    expect(holdReason(null, { snapshot: d.snapshot, leads: [], keyless: true })).toBeUndefined();
    expect(holdReason({ ...d, leads: [] }, { snapshot: d.snapshot, leads: [], keyless: true })).toBeUndefined();
  });

  it("holds a dataset with more than a fifth fewer leads", async () => {
    const d = await base();
    const keep = Math.ceil(d.leads.length * 0.8);
    expect(holdReason(d, { snapshot: d.snapshot, leads: d.leads.slice(0, keep), keyless: true })).toBeUndefined();
    expect(holdReason(d, { snapshot: d.snapshot, leads: d.leads.slice(0, keep - 1), keyless: true })).toEqual({
      why: `it has ${keep - 1} leads against ${d.leads.length} in the dataset it would replace (more than 20% fewer)`,
      always: false,
    });
  });

  it("holds a dataset with nothing from a source the served one has", async () => {
    const d = await base();
    const snapshot = { ...d.snapshot, listings: d.snapshot.listings.filter((l) => l.platform !== "resortpass" && l.platform !== "byhours") };
    expect(holdReason(d, { snapshot, leads: d.leads, keyless: true })).toEqual({
      why: "it has nothing from ResortPass and BYHOURS, which the dataset it would replace has",
      always: false,
    });
  });

  /** The leads with `n` contacts spread over the first ones; the first `emails` of them have a verified address. */
  function withContacts(leads: Lead[], n: number, emails = 0): Lead[] {
    return leads.map((l, i) => {
      if (i >= n) return { ...l, contacts: [] };
      const c: Contact = {
        id: `c${i}`,
        name: `Avery Placeholder ${i}`,
        title: "General Manager",
        role: "gm",
        ...(i < emails ? { email: `avery${i}@fictional.test`, emailStatus: "verified" as const } : { emailStatus: "none" as const }),
        confidence: 0.8,
        sources: [{ label: "Hotel site", url: "https://fictional.test/team", kind: "hotel_site" }],
        foundAt: "2026-12-12",
      };
      return { ...l, contacts: [c] };
    });
  }

  it("holds a dataset that lost more than a fifth of its contacts or of their sendable emails", async () => {
    const d = await base();
    const served = { ...d, leads: withContacts(d.leads, 10, 5) };
    // A crawl whose contact lookups were skipped: same leads, nobody on them.
    expect(holdReason(served, { snapshot: d.snapshot, leads: withContacts(d.leads, 0), keyless: false })).toEqual({
      why: "it has 0 contacts against 10 in the dataset it would replace (more than 20% fewer)",
      always: false,
    });
    // The people kept, but their emails lost (the email finder did not run).
    expect(holdReason(served, { snapshot: d.snapshot, leads: withContacts(d.leads, 10, 3), keyless: false })).toEqual({
      why: "it has 3 sendable email addresses against 5 in the dataset it would replace (more than 20% fewer)",
      always: false,
    });
    // Losing one of ten contacts and one of five emails is within the allowance; gaining is always fine.
    expect(holdReason(served, { snapshot: d.snapshot, leads: withContacts(d.leads, 9, 4), keyless: false })).toBeUndefined();
    expect(holdReason(served, { snapshot: d.snapshot, leads: withContacts(d.leads, 12, 8), keyless: false })).toBeUndefined();
  });

  it("holds a keyless dataset over one built with a key, and not the other way round", async () => {
    const d = await base();
    const keyed = { ...d, runs: d.runs.map((r) => ({ ...r, keyless: false })) };
    expect(holdReason(keyed, { snapshot: d.snapshot, leads: d.leads, keyless: true })).toEqual({ why: expect.stringMatching(/without STRING_API_KEY/), always: true });
    expect(holdReason(keyed, { snapshot: d.snapshot, leads: d.leads, keyless: false })).toBeUndefined();
    expect(holdReason(d, { snapshot: d.snapshot, leads: d.leads, keyless: false })).toBeUndefined();
  });
});

describe("publishHold", () => {
  it.skipIf(!HAS_CRAWL_PAGES)("lets a worse dataset through once the served one is three days old, but never a keyless one over a keyed one", async () => {
    const d = (await crawl(new MemoryStore(), { fallbackHtml })).dataset;
    const fewer = { snapshot: d.snapshot, leads: d.leads.slice(0, 1), keyless: false };
    const date = d.snapshot.date;
    const plus = (n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    expect(publishHold(d, fewer, plus(2))).toMatchObject({ held: true, age: 2, always: false });
    expect(publishHold(d, fewer, plus(3))).toMatchObject({ held: false, age: 3 });
    const keyed = { ...d, runs: d.runs.map((r) => ({ ...r, keyless: false })) };
    expect(publishHold(keyed, { ...fewer, leads: d.leads, keyless: true }, plus(30))).toMatchObject({ held: true, always: true });
    // No served dataset (a fresh store, or a fresh clone's seed script with no seed): nothing to hold against.
    expect(publishHold(null, { ...fewer, keyless: true }, date)).toBeUndefined();
    expect(publishHold(d, { snapshot: d.snapshot, leads: d.leads, keyless: false }, date)).toBeUndefined();
  });
});

/** A keyed String client whose only working surface is a browser serving Nappr's saved page (first `cards` cards). */
function napprOnlyClient(cards?: number) {
  const visited: string[] = [];
  const $ = load(fixture("nappr-listing.html"));
  if (cards !== undefined) $('a[href^="/hotel/"]').slice(cards).remove();
  const html = $.html();
  const shown = $('a[href^="/hotel/"]').length;
  const page = {
    goto: async (url: string) => void visited.push(url),
    waitForSelector: async () => undefined,
    waitForTimeout: async () => undefined,
    locator: () => ({ count: async () => shown }),
    mouse: { wheel: async () => undefined },
    content: async () => html,
    getByText: () => ({ first: () => ({ textContent: async () => null }) }),
  };
  const down = async () => {
    throw new Error("not available in this test");
  };
  const string: StringClient = {
    hasKey: true,
    fetch: down,
    search: down,
    integration: down,
    browser: async (_opts, fn) => fn({ page } as never),
    budgetRemaining: () => Number.POSITIVE_INFINITY,
    onCall: () => () => undefined,
  };
  return { string, visited };
}

describe("runPipeline stay date and Nappr guard", () => {
  afterEach(() => vi.useRealTimers());

  it.skipIf(!HAS_CRAWL_PAGES)("a crawl at 21:50 New York time asks Nappr for the next day and keeps the crawl date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T02:50:00.000Z")); // 9:50pm on Dec 11 in New York
    const { string, visited } = napprOnlyClient();
    const dataset = await runPipeline({ trigger: "cli", sources: ["nappr"] }, { store: new MemoryStore(), string, llm: null });
    expect(visited).toEqual(["https://www.nappr.io/hotels/us/new-york-ny-usa?date=2026-12-12"]);
    expect(dataset.snapshot.date).toBe("2026-12-11");
    const nappr = dataset.runs[0].steps.find((s) => s.id === "nappr")!;
    expect(nappr.status).toBe("done");
    expect(nappr.detail).toBe("69 hotels on Nappr's public listing for stays on 2026-12-12");
  });

  it("stayDateFor is the next day, across month and year ends", () => {
    expect(stayDateFor("2026-12-11")).toBe("2026-12-12");
    expect(stayDateFor("2026-12-31")).toBe("2027-01-01");
    expect(stayDateFor("2027-02-28")).toBe("2027-03-01");
  });

  it.skipIf(!HAS_CRAWL_PAGES)("keeps the earlier Nappr listing when the page suddenly lists fewer than half as many hotels", async () => {
    const store = new MemoryStore();
    await crawl(store, { fallbackHtml, date: "2026-12-10" });
    const { string } = napprOnlyClient(10);
    const dataset = await runPipeline({ trigger: "cli", date: "2026-12-11", sources: ["nappr"] }, { store, string, llm: null });
    const nappr = dataset.runs[0].steps.find((s) => s.id === "nappr")!;
    expect(nappr.status).toBe("done");
    expect(nappr.detail).toBe("Warning: Nappr's page listed 10 hotels against 69 last time; kept the earlier listing (read Dec 11).");
    expect(nappr.counts).toEqual({ listings: 69, listed: 10 });
    // Day sheets still say the kept listing was read on Dec 11, the same date as before.
    expect(new Set(sheetReadOn(dataset, "nappr").values())).toEqual(new Set(["2026-12-11"]));
    expect(dataset.snapshot.listings.filter((l) => l.platform === "nappr")).toHaveLength(69);
    expect(dataset.alerts.filter((a) => JSON.stringify(a).includes("nappr.io"))).toEqual([]);
    expect(dataset.alerts.filter((a) => a.type === "delisted")).toEqual([]);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("holds the guard for at most two crawls in a row, then accepts the short listing", async () => {
    const store = new MemoryStore();
    await crawl(store, { fallbackHtml, date: "2026-12-11" });
    const short = () => napprOnlyClient(10).string;
    const run = (date: string) => runPipeline({ trigger: "cli", date, sources: ["nappr"] }, { store, string: short(), llm: null });
    const d1 = await run("2026-12-11");
    const d2 = await run("2026-12-11");
    const d3 = await run("2026-12-11");
    const step = (d: Dataset) => d.runs[0].steps.find((s) => s.id === "nappr")!;
    expect(step(d1).detail).toMatch(/^Warning: .*kept the earlier listing/);
    expect(step(d2).detail).toMatch(/^Warning: .*kept the earlier listing/);
    expect(d2.snapshot.listings.filter((l) => l.platform === "nappr")).toHaveLength(69);
    expect(step(d3).detail).toBe(
      "10 hotels on Nappr's public listing for stays on 2026-12-12. Accepted: shorter than the earlier listing of 69 for 3 crawls in a row or 0 days.",
    );
    expect(step(d3).status).toBe("done");
    expect(d3.snapshot.listings.filter((l) => l.platform === "nappr")).toHaveLength(10);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("holds the guard for less than three days", async () => {
    const store = new MemoryStore();
    await crawl(store, { fallbackHtml, date: "2026-12-11" });
    const run = (date: string) => runPipeline({ trigger: "cli", date, sources: ["nappr"] }, { store, string: napprOnlyClient(10).string, llm: null });
    const late = await run("2026-12-14");
    expect(late.runs[0].steps.find((s) => s.id === "nappr")!.detail).toMatch(/Accepted: .* 3 days\.$/);
    expect(late.snapshot.listings.filter((l) => l.platform === "nappr")).toHaveLength(10);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("a failed day 2 after a good day 1 keeps day 1's listings over an older saved page", async () => {
    const store = new MemoryStore();
    const day1 = await runPipeline({ trigger: "cli", date: "2026-12-12", sources: ["nappr"] }, { store, string: napprOnlyClient(69).string, llm: null });
    expect(day1.snapshot.sources?.nappr).toEqual({ readOn: "2026-12-12", ok: true, via: "browser" });
    const failing: StringClient = {
      ...napprOnlyClient().string,
      browser: async () => {
        throw new Error("session closed");
      },
    };
    const day2 = await runPipeline({ trigger: "cli", date: "2026-12-13", sources: ["nappr"], fallbackHtml }, { store, string: failing, llm: null });
    const nappr = day2.runs[0].steps.find((s) => s.id === "nappr")!;
    expect(nappr.status).toBe("error");
    expect(nappr.error).toBe("session closed Reused 69 listings read Dec 12.");
    const listings = day2.snapshot.listings.filter((l) => l.platform === "nappr");
    expect(listings).toHaveLength(69);
    expect(listings.every((l) => l.via === "browser")).toBe(true);
    expect(day2.snapshot.sources?.nappr).toEqual({ readOn: "2026-12-12", ok: true, via: "browser" });
    expect(day2.alerts.filter((a) => a.type === "delisted" || /price/i.test(a.type))).toEqual([]);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("uses the saved page, marked as saved, when nothing newer exists", async () => {
    const store = new MemoryStore();
    const failing: StringClient = {
      ...napprOnlyClient().string,
      browser: async () => {
        throw new Error("session closed");
      },
    };
    const d = await runPipeline({ trigger: "cli", date: "2026-12-12", sources: ["nappr"], fallbackHtml }, { store, string: failing, llm: null });
    const nappr = d.runs[0].steps.find((s) => s.id === "nappr")!;
    expect(nappr.error).toBe("session closed Used the public page saved on 2026-12-11.");
    expect(nappr.detail).toMatch(/\(hours for stays on Dec \d+\)$/);
    expect(d.snapshot.listings.filter((l) => l.platform === "nappr").every((l) => l.via === "saved")).toBe(true);
    expect(d.snapshot.sources?.nappr).toEqual({ readOn: "2026-12-11", ok: true, via: "saved" });
    // Day sheets still show the saved page's date.
    expect(new Set(sheetReadOn(d, "nappr").values())).toEqual(new Set(["2026-12-11"]));
  });

  it.skipIf(!HAS_CRAWL_PAGES)("takes the new listing when it holds at least half as many hotels", async () => {
    const store = new MemoryStore();
    await crawl(store, { fallbackHtml, date: "2026-12-10" });
    const { string } = napprOnlyClient(35);
    const dataset = await runPipeline({ trigger: "cli", date: "2026-12-11", sources: ["nappr"] }, { store, string, llm: null });
    const nappr = dataset.runs[0].steps.find((s) => s.id === "nappr")!;
    expect(nappr.detail).toBe("35 hotels on Nappr's public listing for stays on 2026-12-12");
    expect(dataset.snapshot.listings.filter((l) => l.platform === "nappr")).toHaveLength(35);
  });
});

describe.skipIf(!HAS_CRAWL_PAGES)("runPipeline with listing pages that fail", () => {
  afterEach(() => vi.useRealTimers());

  /** A crawl at 10am New York time on `date`, so the listings' read dates and the crawl date agree. */
  async function crawlOn(date: string, store: MemoryStore, setup: FakeSetup = {}, opts: Partial<PipelineOptions> = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${date}T15:00:00.000Z`));
    return crawl(store, { fallbackHtml, date, ...opts }, setup);
  }
  const step = (d: Dataset, id: string) => d.runs[0].steps.find((s) => s.id === id)!;
  const ofPlatform = (d: Dataset, p: string) => d.snapshot.listings.filter((l) => l.platform === p);
  const page4 = dayusePageIds()[3];
  const dayuseUrl = (page: number) => `https://www.dayuse.com/s/united-states/new-york?sort=distanceAsc&page=${page}`;

  it("tries a failed page again and loses nothing when it then loads", async () => {
    const pages = dayusePages();
    const { dataset, pauses } = await crawlOn("2026-12-11", new MemoryStore(), {
      serve: serveDayuse(pages, (page, attempt) => (page === 4 && attempt === 1 ? 404 : undefined)),
    });
    const dayuse = step(dataset, "dayuse");
    expect(dayuse.status).toBe("done");
    expect(dayuse.detail).toBe("50 of 50 hotels across 5 pages; hours as listed on Dec 11");
    expect(dayuse.calls.map((c) => [c.target, c.ok])).toEqual([
      [dayuseUrl(1), true],
      [dayuseUrl(2), true],
      [dayuseUrl(3), true],
      [dayuseUrl(4), false],
      [dayuseUrl(4), true],
      [dayuseUrl(5), true],
    ]);
    expect(dayuse.calls[3].error).toBe("destination answered 404");
    expect(pauses).toEqual([1500]);
    expect(ofPlatform(dataset, "dayuse")).toHaveLength(50);
  });

  it("keeps today's pages and carries forward the failed page's hotels from the earlier reading", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store, { serve: serveDayuse(dayusePages()) });
    const { dataset, pauses } = await crawlOn("2026-12-12", store, {
      serve: serveDayuse(dayusePages(), (page) => (page === 4 ? 404 : undefined)),
    });
    const dayuse = step(dataset, "dayuse");
    expect(dayuse.status).toBe("done");
    expect(dayuse.detail).toBe(
      "Warning: 40 of 50 hotels read across 5 pages; page 4 failed after 3 tries, so 10 hotels are carried forward from the reading of Dec 11; hours as listed on Dec 12 (Dec 11 for those carried forward)",
    );
    expect(dayuse.counts).toEqual({ listings: 50, carried: 10 });
    expect(dayuse.calls.filter((c) => c.target === dayuseUrl(4)).map((c) => c.ok)).toEqual([false, false, false]);
    expect(pauses).toEqual([1500, 4000]);

    const listings = ofPlatform(dataset, "dayuse");
    expect(listings).toHaveLength(50);
    expect(new Set(listings.map((l) => l.platformHotelId)).size).toBe(50);
    // The carried listings keep the date they were read, and sit where page 4 was.
    const carried = listings.filter((l) => page4.includes(l.platformHotelId));
    expect(carried.every((l) => l.capturedAt.startsWith("2026-12-11"))).toBe(true);
    expect(listings.filter((l) => !page4.includes(l.platformHotelId)).every((l) => l.capturedAt.startsWith("2026-12-12"))).toBe(true);
    expect(listings.slice(30, 40).map((l) => l.platformHotelId)).toEqual(page4);
    expect(dataset.snapshot.sources?.dayuse).toEqual({ readOn: "2026-12-12", ok: true, via: "fetch" });
    // A day sheet says when its hotel's own listing was read: Dec 11 for a carried one, Dec 12 for the rest.
    const sheets = sheetReadOn(dataset, "dayuse");
    expect(sheets.size).toBeGreaterThan(0);
    for (const [id, readOn] of sheets) expect([id, readOn]).toEqual([id, page4.includes(id) ? "2026-12-11" : "2026-12-12"]);
    expect([...sheets.keys()].some((id) => page4.includes(id))).toBe(true);
    expect(dataset.alerts.filter((a) => a.type === "delisted" && a.platform === "dayuse")).toEqual([]);
    expect(dataset.runs[0].status).toBe("done");
  });

  it("does not carry forward a hotel that is gone from a page that loaded", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store, { serve: serveDayuse(dayusePages()) });
    const gone = dayusePageIds()[1][3];
    const { dataset } = await crawlOn("2026-12-12", store, {
      serve: serveDayuse(dayusePages([gone]), (page) => (page === 4 ? 404 : undefined)),
    });
    const listings = ofPlatform(dataset, "dayuse");
    expect(listings.map((l) => l.platformHotelId)).not.toContain(gone);
    expect(listings).toHaveLength(49);
    expect(step(dataset, "dayuse").counts).toEqual({ listings: 49, carried: 10 });
    expect(dataset.alerts.filter((a) => a.type === "delisted" && a.platform === "dayuse").map((a) => a.sourceUrl)).toEqual([
      expect.stringContaining("dayuse.com/hotels/"),
    ]);
  });

  it("stops trying when the credit budget cannot cover another try, and says so", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store, { serve: serveDayuse(dayusePages()) });
    // Pages 1-3 and the first try of page 4 use the 4 credits.
    const { dataset, pauses } = await crawlOn("2026-12-12", store, {
      budgetCredits: 4,
      serve: serveDayuse(dayusePages(), (page) => (page === 4 ? 404 : undefined)),
    });
    const dayuse = step(dataset, "dayuse");
    expect(dayuse.status).toBe("done");
    expect(dayuse.detail).toBe(
      "Warning: 30 of 50 hotels read across 5 pages; page 4 failed after 1 try (the credit budget could not cover another) and page 5 was not read (the credit budget was used up), so 20 hotels are carried forward from the reading of Dec 11; hours as listed on Dec 12 (Dec 11 for those carried forward)",
    );
    expect(dayuse.calls.map((c) => c.target)).toEqual([dayuseUrl(1), dayuseUrl(2), dayuseUrl(3), dayuseUrl(4)]);
    expect(pauses).toEqual([]);
    expect(ofPlatform(dataset, "dayuse")).toHaveLength(50);
    expect(dataset.runs[0].totals.credits).toBeLessThanOrEqual(4);
    expect(step(dataset, "daybreak").skippedReason).toMatch(/^Credit budget used up\. Reused 39 listings read Dec 11\.$/);
  });

  it("says so when there is no earlier reading to carry forward from", async () => {
    const { dataset } = await crawlOn("2026-12-12", new MemoryStore(), {
      serve: serveDayuse(dayusePages(), (page) => (page === 4 ? 404 : undefined)),
    });
    expect(step(dataset, "dayuse").detail).toBe(
      "Warning: 40 of 50 hotels read across 5 pages; page 4 failed after 3 tries, and there is no earlier reading to carry forward from; hours as listed on Dec 12",
    );
    expect(ofPlatform(dataset, "dayuse")).toHaveLength(40);
  });

  it("gives DayBreakHotels the same retries; its map still lists every hotel when page 2 fails", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store);
    const { dataset, pauses } = await crawlOn("2026-12-12", store, {
      serve: (url) => (url.endsWith("/new-york-city/2") ? 404 : undefined),
    });
    const daybreak = step(dataset, "daybreak");
    expect(daybreak.status).toBe("done");
    expect(daybreak.detail).toBe(
      "Warning: 39 of 39 hotels read across 2 pages from page data; 20 with per-slot prices; page 2 failed after 3 tries, but the pages that loaded still list every hotel, so none is carried forward; hours as listed on Dec 12",
    );
    expect(daybreak.calls.map((c) => c.ok)).toEqual([true, false, false, false]);
    expect(pauses).toEqual([1500, 4000]);
    const listings = ofPlatform(dataset, "daybreak");
    expect(listings).toHaveLength(39);
    expect(listings.every((l) => l.capturedAt.startsWith("2026-12-12"))).toBe(true);
  });

  it("carries forward every unseen DayBreakHotels hotel when page 1 has no map to tell them apart", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store);
    const { dataset } = await crawlOn("2026-12-12", store, {
      serve: (url) => (url.endsWith("/new-york-city/2") ? 404 : url.endsWith("/new-york-city") ? daybreakWithoutMap() : undefined),
    });
    const daybreak = step(dataset, "daybreak");
    expect(daybreak.detail).toBe(
      "Warning: 20 of 39 hotels read across 2 pages from page data; 20 with per-slot prices; page 2 failed after 3 tries, so 19 hotels are carried forward from the reading of Dec 11 (which hotels were on page 2 cannot be told, so every earlier hotel the other pages did not show is kept); hours as listed on Dec 12 (Dec 11 for those carried forward)",
    );
    const listings = ofPlatform(dataset, "daybreak");
    expect(listings).toHaveLength(39);
    expect(new Set(listings.map((l) => l.platformHotelId)).size).toBe(39);
  });

  it("does not try again a page String could not reach, since String already retried it, and says so", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store, { serve: serveDayuse(dayusePages()) });
    const { dataset, requests, pauses } = await crawlOn("2026-12-12", store, {
      serve: serveDayuse(dayusePages(), (page) => (page === 4 ? new Error("The operation was aborted due to timeout") : undefined)),
    });
    const dayuse = step(dataset, "dayuse");
    expect(dayuse.status).toBe("done");
    expect(dayuse.detail).toBe(
      "Warning: 40 of 50 hotels read across 5 pages; page 4 failed after 1 try (String could not reach it), so 10 hotels are carried forward from the reading of Dec 11; hours as listed on Dec 12 (Dec 11 for those carried forward)",
    );
    // One try by the pipeline: the String client's own three attempts, and no pause between pipeline tries.
    expect(dayuse.calls.filter((c) => c.target === dayuseUrl(4)).map((c) => c.ok)).toEqual([false]);
    expect(requests.filter((r) => r.url === dayuseUrl(4))).toHaveLength(3);
    expect(pauses).toEqual([]);
    expect(ofPlatform(dataset, "dayuse")).toHaveLength(50);
  });

  it("starts no listing page try after the time allowed for listing pages, and says so", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store, { serve: serveDayuse(dayusePages()) });
    const pages = dayusePages();
    const { dataset, pauses } = await crawlOn("2026-12-12", store, {
      // Page 3 answers 404 nine minutes into the run: past the 8 minutes allowed for listing pages.
      serve: serveDayuse(pages, (page) => {
        if (page !== 3) return undefined;
        vi.setSystemTime(new Date(Date.now() + 9 * 60_000));
        return 404;
      }),
    });
    const dayuse = step(dataset, "dayuse");
    expect(dayuse.status).toBe("done");
    expect(dayuse.detail).toBe(
      "Warning: 20 of 50 hotels read across 5 pages; page 3 failed after 1 try (the time allowed for listing pages ran out) and pages 4 and 5 were not read (the time allowed for listing pages ran out), so 30 hotels are carried forward from the reading of Dec 11; hours as listed on Dec 12 (Dec 11 for those carried forward)",
    );
    expect(dayuse.calls.map((c) => c.target)).toEqual([dayuseUrl(1), dayuseUrl(2), dayuseUrl(3)]);
    expect(pauses).toEqual([]);
    expect(ofPlatform(dataset, "dayuse")).toHaveLength(50);
    // DayBreakHotels comes after the deadline: its page 1 is not tried and its earlier listings are reused.
    const daybreak = step(dataset, "daybreak");
    expect(daybreak.status).toBe("error");
    expect(daybreak.error).toBe("DayBreakHotels page 1 was not read (the time allowed for listing pages ran out) Reused 39 listings read Dec 11.");
    expect(daybreak.calls).toEqual([]);
  });

  it("keeps the earlier Dayuse listing when every page loads but lists under half the hotels, as it does for Nappr", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store, { serve: serveDayuse(dayusePages()) });
    // Every page answers with page 1's ten hotels: nothing fails, but 10 hotels stand where 50 stood.
    const short = { serve: serveDayuse(Array<string>(5).fill(dayusePages()[0])) };
    const { dataset: d1 } = await crawlOn("2026-12-12", store, short);
    expect(step(d1, "dayuse").detail).toBe("Warning: Dayuse's page listed 10 hotels against 50 last time; kept the earlier listing (read Dec 11).");
    expect(step(d1, "dayuse").counts).toEqual({ listings: 50, listed: 10 });
    expect(ofPlatform(d1, "dayuse")).toHaveLength(50);
    expect(d1.snapshot.sources?.dayuse).toEqual({ readOn: "2026-12-11", ok: true, via: "fetch" });
    expect(d1.alerts.filter((a) => a.type === "delisted" && a.platform === "dayuse")).toEqual([]);

    // At most two crawls in a row: the third takes the short listing.
    const { dataset: d2 } = await crawlOn("2026-12-12", store, short);
    expect(step(d2, "dayuse").detail).toMatch(/^Warning: Dayuse's page listed 10 hotels .*kept the earlier listing/);
    const { dataset: d3 } = await crawlOn("2026-12-13", store, short);
    expect(step(d3, "dayuse").detail).toBe(
      "10 of 50 hotels across 5 pages; hours as listed on Dec 13. Accepted: shorter than the earlier listing of 50 for 3 crawls in a row or 2 days.",
    );
    expect(ofPlatform(d3, "dayuse")).toHaveLength(10);
  });

  it("does not carry forward listings read more than 3 days before the run, and says how many", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-08", store, { serve: serveDayuse(dayusePages()) });
    const { dataset } = await crawlOn("2026-12-12", store, {
      serve: serveDayuse(dayusePages(), (page) => (page === 4 ? 404 : undefined)),
    });
    const dayuse = step(dataset, "dayuse");
    expect(dayuse.status).toBe("done");
    expect(dayuse.detail).toBe(
      "Warning: 40 of 50 hotels read across 5 pages; page 4 failed after 3 tries; 10 hotels from the reading of Dec 8 were not carried forward because that reading is more than 3 days old; hours as listed on Dec 12",
    );
    expect(dayuse.counts).toEqual({ listings: 40, carried: 0 });
    expect(ofPlatform(dataset, "dayuse").map((l) => l.platformHotelId).filter((id) => page4.includes(id))).toEqual([]);
  });

  it("still carries forward listings read exactly 3 days before the run", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-09", store, { serve: serveDayuse(dayusePages()) });
    const { dataset } = await crawlOn("2026-12-12", store, {
      serve: serveDayuse(dayusePages(), (page) => (page === 4 ? 404 : undefined)),
    });
    expect(step(dataset, "dayuse").detail).toBe(
      "Warning: 40 of 50 hotels read across 5 pages; page 4 failed after 3 tries, so 10 hotels are carried forward from the reading of Dec 9; hours as listed on Dec 12 (Dec 9 for those carried forward)",
    );
  });

  it("still reuses the whole earlier reading when page 1 fails every try", async () => {
    const store = new MemoryStore();
    await crawlOn("2026-12-11", store, { serve: serveDayuse(dayusePages()) });
    const { dataset } = await crawlOn("2026-12-12", store, { serve: serveDayuse(dayusePages(), (page) => (page === 1 ? 404 : undefined)) });
    const dayuse = step(dataset, "dayuse");
    expect(dayuse.status).toBe("error");
    expect(dayuse.error).toBe("Dayuse page 1 failed (404) after 3 tries Reused 50 listings read Dec 11.");
    expect(dayuse.calls).toHaveLength(3);
  });
});

describe.skipIf(!HAS_CRAWL_PAGES)("carryForward", () => {
  const at = (day: string) => `2026-12-${day}T15:00:00.000Z`;
  const listing = (id: string, capturedAt = at("11")) => ({ ...parseDayuseListing(fixture("dayuse-s.html"), capturedAt)?.listings[0]!, platformHotelId: id, url: `https://www.dayuse.com/hotels/${id}`, capturedAt });
  const earlier = ["a", "b", "c", "d", "e", "f"].map((id) => listing(id));

  it("carries only the hotels that sat between the pages around the failed one", () => {
    const today = ["a", "c", "f"].map((id) => listing(id, at("12")));
    const out = carryForward(earlier, today, { pages: 3, failed: [{ page: 2, tries: 3 }], ids: [["a"], undefined, ["c", "f"]], ordered: true });
    // "b" sat between "a" (page 1) and "c" (page 3): carried. "d" and "e" sat on page 3, which loaded: gone.
    expect(out.carried.map((l) => l.platformHotelId)).toEqual(["b"]);
    expect(out.listings.map((l) => l.platformHotelId)).toEqual(["a", "b", "c", "f"]);
    expect(out.known).toBe(true);
  });

  it("falls back to every unseen hotel when today's order disagrees with the earlier one around the failed page", () => {
    const today = ["c", "a"].map((id) => listing(id, at("12")));
    const out = carryForward(earlier, today, { pages: 3, failed: [{ page: 2, tries: 3 }], ids: [["c"], undefined, ["a"]], ordered: true });
    expect(out.known).toBe(false);
    expect(out.carried.map((l) => l.platformHotelId)).toEqual(["b", "d", "e", "f"]);
  });

  // Four earlier pages of three: [a b c] [d e f] [g h i] [j k l].
  const twelve = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"].map((id) => listing(id));
  const todayOf = (pages: (string[] | undefined)[]) => pages.flatMap((p) => p ?? []).map((id) => listing(id, at("12")));

  it("tolerates neighbours that swapped places, and keeps a hotel gone from a page that loaded gone", () => {
    // "b" is gone from page 1; "g" and "h" swapped places on page 3; page 2 failed.
    const ids = [["a", "c"], undefined, ["h", "g", "i"], ["j", "k", "l"]];
    const out = carryForward(twelve, todayOf(ids), { pages: 4, failed: [{ page: 2, tries: 3 }], ids, ordered: true });
    expect(out.known).toBe(true);
    expect(out.carried.map((l) => l.platformHotelId)).toEqual(["d", "e", "f"]);
    expect(out.listings.map((l) => l.platformHotelId)).toEqual(["a", "c", "d", "e", "f", "h", "g", "i", "j", "k", "l"]);
  });

  it("carries the hotels after the last anchor when the last page failed", () => {
    // "b" is gone from page 1, "h" and "g" swapped on page 3, page 4 failed.
    const ids = [["a", "c"], ["d", "e", "f"], ["h", "g", "i"], undefined];
    const out = carryForward(twelve, todayOf(ids), { pages: 4, failed: [{ page: 4, tries: 3 }], ids, ordered: true });
    expect(out.known).toBe(true);
    expect(out.carried.map((l) => l.platformHotelId)).toEqual(["j", "k", "l"]);
    expect(out.listings.map((l) => l.platformHotelId)).not.toContain("b");
  });

  it("falls back when a page after the failed one loaded but none of its hotels were in the earlier reading", () => {
    const ids = [["a", "b", "c"], undefined, ["x", "y"], undefined];
    const out = carryForward(twelve, todayOf(ids), { pages: 4, failed: [{ page: 2, tries: 3 }, { page: 4, tries: 3 }], ids, ordered: true });
    expect(out.known).toBe(false);
    expect(out.carried.map((l) => l.platformHotelId)).toEqual(["d", "e", "f", "g", "h", "i", "j", "k", "l"]);
  });
});

describe.skipIf(!HAS_CRAWL_PAGES)("dropTooOld", () => {
  const listing = (id: string, day: string) => ({ ...parseDayuseListing(fixture("dayuse-s.html"), `2026-12-${day}T15:00:00.000Z`)?.listings[0]!, platformHotelId: id, capturedAt: `2026-12-${day}T15:00:00.000Z` });

  it("leaves out carried listings read more than 3 days before the run date, and keeps the rest", () => {
    const today = listing("t", "12");
    const fresh = listing("f", "09");
    const old = listing("o", "08");
    const { kept, tooOld } = dropTooOld({ listings: [today, fresh, old], carried: [fresh, old], known: true }, "2026-12-12");
    expect(tooOld.map((l) => l.platformHotelId)).toEqual(["o"]);
    expect(kept.carried.map((l) => l.platformHotelId)).toEqual(["f"]);
    expect(kept.listings.map((l) => l.platformHotelId)).toEqual(["t", "f"]);
  });
});

describe.skipIf(!HAS_CRAWL_PAGES)("the overnight step", () => {
  // One Dayuse hotel from the saved page, found by a Google Hotels zone search and priced for the night by `hotel`.
  const dayuse = (HAS_CRAWL_PAGES ? parseDayuseListing(fixture("dayuse-s.html"), "2026-12-11T12:00:00.000Z")!.listings : []).find((l) => l.lat !== undefined && l.lng !== undefined)!;
  const probe = JSON.parse(fixture("googlehotels-hotel.json") || '{"data":[]}') as { data: Record<string, unknown>[] };
  const priced = probe.data.find((r) => String(r.name).startsWith("M Social"))!;

  /** The saved pages, plus a Google Hotels that knows this one hotel (as token "tok") and its offers for the night. */
  function withGoogle(): { fetchImpl: typeof fetch; integrations: { action: string; body: Record<string, unknown> }[] } {
    const api = fakeStringApi();
    const integrations: { action: string; body: Record<string, unknown> }[] = [];
    const row = { propertyToken: "tok", name: dayuse.name, kind: "hotel", category: "hotel", url: "https://www.google.com/travel/hotels/entity/tok", latitude: dayuse.lat, longitude: dayuse.lng };
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const endpoint = String(input);
      const m = /\/v1\/integrations\/googlehotels\/(\w+)$/.exec(endpoint);
      if (!m) return api.fetchImpl(input, init);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      integrations.push({ action: m[1], body });
      const data = m[1] === "search" ? (body.query === "Midtown Manhattan" ? [row] : []) : [{ ...row, currency: "USD", offers: priced.offers }];
      return Response.json({ data, requests: [{ requestType: "request_standard" }] });
    }) as typeof fetch;
    return { fetchImpl, integrations };
  }

  async function keyedCrawl(store: MemoryStore, date: string) {
    const { fetchImpl, integrations } = withGoogle();
    const string = createStringClient({ store, fetchImpl, budgetCredits: 500, apiKey: "sk-test-not-a-real-key" }, { sleep: async () => {}, connect: async () => Promise.reject(new Error("no browser here")) });
    const dataset = await runPipeline(
      { trigger: "cli", date, fallbackHtml, maxDetailFetches: 1, maxDirectChecks: 1, maxContactLookups: 0, maxNeighbourhoodQueries: 0, maxOvernightLeads: 300 },
      { store, string, llm: null },
    );
    return { dataset, integrations };
  }

  it("prices tonight for the leads Google Hotels was matched to, in one call, logged on the run", async () => {
    const store = new MemoryStore();
    const { dataset, integrations } = await keyedCrawl(store, "2026-12-11");
    const step = dataset.runs[0].steps.find((s) => s.id === "overnight")!;
    expect(step.status).toBe("done");
    expect(step.calls).toMatchObject([{ surface: "integration", target: "googlehotels/hotel", ok: true }]);
    expect(integrations.filter((c) => c.action === "hotel").at(-1)!.body).toEqual({ items: ["tok"], checkIn: "2026-12-11", checkOut: "2026-12-12" });
    expect(step.detail).toMatch(/^1 of 1 hotels priced for the night of Dec 11 \(lowest nightly rate before taxes; 0 also list the hotel’s own website\)/);
    expect(step.counts).toEqual({ asked: 1, priced: 1, ownSite: 0 });
    const hotel = dataset.snapshot.hotels.find((h) => h.overnight)!;
    expect(hotel.overnight).toMatchObject({ date: "2026-12-11", lowest: 458, lowestSite: "Vio.com", currency: "USD", url: "https://www.google.com/travel/hotels/entity/tok" });
    expect(dataset.leads.find((l) => l.id === hotel.id)!.hotel.overnight).toEqual(hotel.overnight);
  });

  it("keeps the previous rate for the next night when it cannot run, and drops it once the night is too far", async () => {
    const store = new MemoryStore();
    await keyedCrawl(store, "2026-12-11");
    const next = (await crawl(store, { fallbackHtml, date: "2026-12-12" })).dataset;
    expect(next.runs[0].steps.find((s) => s.id === "overnight")!.status).toBe("skipped");
    expect(next.snapshot.hotels.filter((h) => h.overnight).map((h) => h.overnight!.date)).toEqual(["2026-12-11"]);
    const later = (await crawl(store, { fallbackHtml, date: "2026-12-14" })).dataset;
    expect(later.snapshot.hotels.some((h) => h.overnight)).toBe(false);
  });

  it("asks only about leads with a Google Hotels match, up to the cap, and says why the rest were not asked", async () => {
    const lead = (id: string, google: boolean) =>
      ({ id, hotel: { id, name: `Hotel ${id}`, brand: { kind: "independent" }, sources: google ? [{ kind: "google", label: "Google Hotels", url: `https://www.google.com/travel/hotels/entity/t${id}` }] : [] } }) as never;
    const asked: unknown[] = [];
    const string = {
      hasKey: true,
      integration: async (_site: string, _action: string, body: { items: string[] }) => {
        asked.push(body.items);
        return { ok: true, status: 200, data: [], cached: false, ms: 1 };
      },
    } as unknown as StringClient;
    const read = await readTonight(string, [lead("1", false), lead("2", true), lead("3", true), lead("4", true)], "2026-12-12", "x", 2);
    expect(asked).toEqual([["t2", "t3"]]);
    expect(read).toMatchObject({ scanned: 3, asked: 2, noMatch: 1, notReturned: 2 });
    expect(tonightDetail(read, "2026-12-12")).toBe(
      "0 of 2 hotels priced for the night of Dec 12 (lowest nightly rate before taxes; 0 also list the hotel’s own website); 2 not returned; 1 of the top 3 leads have no Google Hotels match and were not asked",
    );
    const none = await readTonight(string, [lead("1", false)], "2026-12-12", "x", 2);
    expect(tonightDetail(none, "2026-12-12")).toBe("None of the top 1 leads has a Google Hotels match, so no hotel was asked about");
    expect(asked).toHaveLength(1);
  });

  it("puts rates on hotels by id and takes them off hotels without one", () => {
    const rate = { date: "2026-12-12", lowest: 300, lowestSite: "Vio.com", currency: "USD", sites: 3, url: "u", capturedAt: "x" };
    const hotels = [{ id: "a" }, { id: "b", overnight: rate }] as never[];
    expect(withOvernight(hotels, new Map([["a", rate]]))).toEqual([{ id: "a", overnight: rate }, { id: "b" }]);
  });
});
