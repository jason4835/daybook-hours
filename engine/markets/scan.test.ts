import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { StringCall } from "../../shared/types";
import { MemoryStore } from "../store";
import { StringBudgetError, type StringClient, type StringFetchRequest, type StringFetchResult } from "../types";
import { dayuseListingUrl } from "../adapters/dayuse";
import { marketDef, marketRef, marketUrl } from "./catalog";
import { SCAN_CACHE_PREFIX, scanWith } from "./index";
import type { MarketsSnapshot } from "./snapshot";
import { fixture, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("markets/dayuse-philadelphia.html", "markets/daybreak-philadelphia.html");

const PHILLY = marketRef(marketDef("philadelphia")!);
const def = marketDef("philadelphia")!;
const DAYUSE = dayuseListingUrl(1, marketUrl(def, "dayuse")!);
const DAYBREAK = marketUrl(def, "daybreak")!;
const RESORTPASS = marketUrl(def, "resortpass")!;

const RESORTPASS_MD = `# Top 1 Day Rooms in Philadelphia

## [Day Rooms at The Inn at Penn, a Hilton Hotel](https://www.resortpass.com/hotels/the-inn-at-penn?product_category=day+room)

Philadelphia, PA
9.0

Wonderful
(12)

[

Day Room

From

$135

2 guests

](https://www.resortpass.com/experiences/day-room-1)
`;

/** A saved snapshot small enough to reason about. */
function snapshot(over: Partial<MarketsSnapshot["markets"][number]["sites"]> = {}): MarketsSnapshot {
  return {
    readOn: "2026-12-10",
    markets: [
      {
        id: "philadelphia",
        sites: {
          dayuse: {
            status: "read",
            readOn: "2026-12-10",
            count: 2,
            hotels: [
              { n: "Sonesta Philadelphia Rittenhouse Square", nb: "Philadelphia", r: 4.2, rc: 900, p: 99, h: ["09:00-17:00", "13:00-21:00"], la: 39.9505, lo: -75.1727 },
              { n: "Saved Only Inn", p: 80, h: ["10:00-14:00"] },
            ],
          },
          daybreak: {
            status: "read",
            readOn: "2026-12-10",
            count: 1,
            hotels: [{ n: "Sonesta Rittenhouse Square", s: 4, p: 105, h: ["10:00-16:00"], la: 39.9506, lo: -75.1728 }],
          },
          hotelsbyday: { status: "read", readOn: "2026-12-09", count: 1, hotels: [{ n: "Homewood Suites by Hilton University City", r: 4.4, rc: 200, h: ["11:00-17:00"] }] },
          resortpass: { status: "read", readOn: "2026-12-10", count: 0, hotels: [] },
          nappr: { status: "read", readOn: "2026-12-10", count: 1, names: ["Homewood Suites by Hilton University City"] },
          ...over,
        },
      },
    ],
  };
}

interface Fake extends StringClient {
  urls: string[];
}

function fakeString(
  opts: { bodies?: Record<string, string>; credits?: number; delayMs?: number; failing?: string[]; quotaUsedUp?: boolean; hasKey?: boolean } = {},
): Fake {
  let credits = opts.credits ?? 100;
  const listeners = new Set<(c: StringCall) => void>();
  const urls: string[] = [];
  return {
    hasKey: opts.hasKey ?? false,
    urls,
    async fetch(req: StringFetchRequest): Promise<StringFetchResult> {
      if (credits < 1) throw new StringBudgetError();
      urls.push(req.url);
      if (opts.quotaUsedUp) {
        // As String answers when the keyless allowance is used up: HTTP 429 at once, nothing charged.
        const call = { id: req.url, at: "", surface: "fetch" as const, target: req.url, ok: false, httpStatus: 429, ms: 1, cached: false, keyless: true, credits: 0, error: "HTTP 429" };
        for (const l of listeners) l(call);
        return { ok: false, status: 429, finalUrl: req.url, body: "", cached: false, ms: 1 };
      }
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      credits -= 1;
      const failing = opts.failing?.includes(req.url);
      const body = opts.bodies?.[req.url];
      const ok = !failing && body !== undefined;
      for (const l of listeners) l({ id: req.url, at: "", surface: "fetch", target: req.url, ok, ms: 1, cached: false, keyless: true, credits: 1 });
      return { ok, status: ok ? 200 : failing ? 500 : 404, finalUrl: req.url, body: ok ? body! : "", cached: false, ms: 1 };
    },
    async search() {
      throw new Error("not used");
    },
    async integration() {
      throw new Error("not used");
    },
    async browser() {
      throw new Error("not used");
    },
    budgetRemaining: () => credits,
    onCall(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const now = () => new Date("2026-12-12T15:00:00Z");
const liveBodies = () => ({
  [DAYUSE]: fixture("markets/dayuse-philadelphia.html"),
  [DAYBREAK]: fixture("markets/daybreak-philadelphia.html"),
  [RESORTPASS]: RESORTPASS_MD,
});

describe("scanMarket", () => {
  it.skipIf(!HAS_PAGES)("reads Fetch-readable sites live, the rest from the snapshot, and reports what it spent", async () => {
    const string = fakeString({ bodies: liveBodies() });
    const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 10_000 }, snapshot());
    const bySite = Object.fromEntries(scan.sites.map((s) => [s.platform, s.source]));
    expect(bySite).toEqual({ dayuse: "live", daybreak: "live", resortpass: "live", hotelsbyday: "saved", nappr: "saved" });
    // One page each: Philadelphia fits on one Dayuse page and one DayBreak page.
    expect(string.urls.sort()).toEqual([DAYBREAK, DAYUSE, RESORTPASS].sort());
    expect(scan.cost).toEqual({ stringCalls: 3, stringCredits: 3 });
    expect(scan.readOn).toBe("2026-12-12");
    expect(scan.unread).toEqual([]);
    expect(scan.rows.length).toBeGreaterThan(30);
    const penn = scan.rows.find((r) => /inn at penn/i.test(r.name))!;
    expect(penn.listings.map((l) => l.platform)).toContain("resortpass");
  });

  it.skipIf(!HAS_PAGES)("falls back to the saved page for a site that fails, and never throws", async () => {
    const string = fakeString({ bodies: liveBodies(), failing: [DAYUSE] });
    const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 10_000 }, snapshot());
    expect(scan.sites.find((s) => s.platform === "dayuse")).toEqual({ platform: "dayuse", source: "saved", hotels: 2 });
    expect(scan.sites.find((s) => s.platform === "daybreak")?.source).toBe("live");
  });

  it("lists a site with neither a live nor a saved page as unread, with a plain reason", async () => {
    const string = fakeString({ failing: [DAYUSE, DAYBREAK, RESORTPASS] });
    const snap = snapshot({ hotelsbyday: { status: "blocked", reason: "x" }, resortpass: { status: "failed" } });
    const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 10_000 }, snap);
    expect(scan.unread.map((u) => u.platform).sort()).toEqual(["hotelsbyday", "resortpass"]);
    for (const u of scan.unread) expect(u.reason).toMatch(/^[A-Z][^]*\.$/);
    expect(scan.unread.find((u) => u.platform === "resortpass")!.reason).toContain("’");
  });

  it.skipIf(!HAS_PAGES)("spends nothing when no credits are left", async () => {
    const string = fakeString({ bodies: liveBodies(), credits: 0 });
    const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 10_000 }, snapshot());
    expect(string.urls).toEqual([]);
    expect(scan.cost).toEqual({ stringCalls: 0, stringCredits: 0 });
    expect(scan.sites.every((s) => s.source === "saved")).toBe(true);
    expect(scan.readOn).toBe("2026-12-10");
  });

  it.skipIf(!HAS_PAGES)("gives up on live reading for the whole scan when String's allowance is used up, and says why", async () => {
    const store = new MemoryStore();
    const string = fakeString({ bodies: liveBodies(), quotaUsedUp: true });
    const started = Date.now();
    const scan = await scanWith(PHILLY, { string, store, now }, { deadlineMs: 20_000 }, snapshot());
    expect(Date.now() - started).toBeLessThan(500);
    // The first call answered 429: no other site, and no second page, was asked for.
    expect(string.urls).toHaveLength(1);
    expect(scan.sites.every((s) => s.source === "saved")).toBe(true);
    expect(scan.readOn).toBe("2026-12-10");
    expect(scan.savedBecause).toBe("String’s allowance for today was used up, so I read the pages saved on Dec 10, 2026.");
    expect(scan.cost).toEqual({ stringCalls: 1, stringCredits: 0 });

    // The next scan soon after makes no call at all.
    const again = fakeString({ bodies: liveBodies() });
    const second = await scanWith(PHILLY, { string: again, store, now }, { deadlineMs: 20_000 }, snapshot());
    expect(again.urls).toEqual([]);
    expect(second.savedBecause).toMatch(/^String’s allowance for today was used up/);
    // Half an hour later it tries live again.
    const later = () => new Date(now().getTime() + 31 * 60_000);
    const third = fakeString({ bodies: liveBodies() });
    await scanWith(PHILLY, { string: third, store, now: later }, { deadlineMs: 20_000 }, snapshot());
    expect(third.urls).toHaveLength(3);
  });

  it.skipIf(!HAS_PAGES)("a String budget error stops live reading for the whole scan", async () => {
    const string = fakeString({ bodies: liveBodies(), credits: 1 });
    const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 20_000 }, snapshot());
    // One page was read; the other sites found nothing left and did not try.
    expect(string.urls).toHaveLength(1);
    expect(scan.sites.filter((s) => s.source === "live")).toHaveLength(1);
    expect(scan.savedBecause).toMatch(/part-way, so the pages I couldn’t read live are the ones saved on Dec 10, 2026\.$/);
  });

  it.skipIf(!HAS_PAGES)("makes no call at all when the budget is zero before it starts, and returns at once", async () => {
    for (const hasKey of [false, true]) {
      const string = fakeString({ bodies: liveBodies(), credits: 0, hasKey });
      const fetchSpy = vi.spyOn(string, "fetch");
      const started = Date.now();
      const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 20_000 }, snapshot());
      expect(Date.now() - started).toBeLessThan(500);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(scan.savedBecause).toBe(
        hasKey
          ? "I had no String credits left for this scan, so I read the pages saved on Dec 10, 2026."
          : "String’s allowance for today was used up, so I read the pages saved on Dec 10, 2026.",
      );
    }
  });

  it.skipIf(!HAS_PAGES)("returns by the deadline with saved pages for what it could not read in time", async () => {
    const string = fakeString({ bodies: liveBodies(), delayMs: 1_500 });
    const started = Date.now();
    const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 100 }, snapshot());
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(scan.sites.every((s) => s.source === "saved")).toBe(true);

    const none = fakeString({ bodies: liveBodies() });
    const late = await scanWith(PHILLY, { string: none, store: new MemoryStore(), now }, { deadlineMs: 0 }, snapshot());
    expect(none.urls).toEqual([]);
    expect(late.cost.stringCalls).toBe(0);
  });

  it.skipIf(!HAS_PAGES)("caches a scan for the day when it spent credits, even if no live read succeeded", async () => {
    const store = new MemoryStore();
    const string = fakeString({ failing: [DAYUSE, DAYBREAK, RESORTPASS] });
    const first = await scanWith(PHILLY, { string, store, now }, { deadlineMs: 10_000 }, snapshot());
    expect(first.cost.stringCredits).toBe(3);
    expect(first.sites.every((s) => s.source === "saved")).toBe(true);
    const again = fakeString({ bodies: liveBodies() });
    const second = await scanWith(PHILLY, { string: again, store, now }, { deadlineMs: 10_000 }, snapshot());
    expect(again.urls).toEqual([]);
    expect(second.cost).toEqual({ stringCalls: 0, stringCredits: 0 });
  });

  it.skipIf(!HAS_PAGES)("live: false reads saved pages only and says why, but still serves today's cached scan", async () => {
    const string = fakeString({ bodies: liveBodies() });
    const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 10_000, live: false }, snapshot());
    expect(string.urls).toEqual([]);
    expect(scan.sites.every((s) => s.source === "saved")).toBe(true);
    expect(scan.savedBecause).toBe(
      "Today’s live reads for guests are used up, so I read the pages saved on Dec 10, 2026; signing in lifts that limit.",
    );
    const store = new MemoryStore();
    await scanWith(PHILLY, { string, store, now }, { deadlineMs: 10_000 }, snapshot());
    const cached = await scanWith(PHILLY, { string: fakeString(), store, now }, { deadlineMs: 10_000, live: false }, snapshot());
    expect(cached.sites.some((s) => s.source === "live")).toBe(true);
  });

  it.skipIf(!HAS_PAGES)("serves today's cached scan at no cost", async () => {
    const store = new MemoryStore();
    const string = fakeString({ bodies: liveBodies() });
    const first = await scanWith(PHILLY, { string, store, now }, { deadlineMs: 10_000 }, snapshot());
    expect(first.cost.stringCalls).toBe(3);
    expect(await store.list(SCAN_CACHE_PREFIX)).toEqual([`${SCAN_CACHE_PREFIX}2026-12-12/philadelphia`]);
    const again = await scanWith(PHILLY, { string, store, now }, { deadlineMs: 10_000 }, snapshot());
    expect(again.cost).toEqual({ stringCalls: 0, stringCredits: 0 });
    expect(string.urls).toHaveLength(3);
    expect(again.rows).toEqual(first.rows);
  });

  it("merges the same hotel across sites and ranks hotels on Nappr last", async () => {
    const string = fakeString({ credits: 0 });
    const scan = await scanWith(PHILLY, { string, store: new MemoryStore(), now }, { deadlineMs: 1_000 }, snapshot());
    expect(scan.rows.map((r) => r.name)).toEqual([
      "Sonesta Philadelphia Rittenhouse Square",
      "Saved Only Inn",
      "Homewood Suites by Hilton University City",
    ]);
    const [sonesta, , homewood] = scan.rows;
    expect(sonesta.listings.map((l) => l.platform)).toEqual(["dayuse", "daybreak"]);
    expect(sonesta).toMatchObject({ onNappr: "no", stars: 4, rating: 4.2, reviewCount: 900 });
    expect(sonesta.listings[0]).toMatchObject({ fromPrice: 99, start: "09:00", end: "21:00" });
    expect(homewood.onNappr).toBe("yes");
    expect(homewood.reasons[0]).toMatch(/^Already on Nappr’s public page/);
  });

  it("says whether a hotel is on Nappr is unknown when Nappr's page was not read", async () => {
    const scan = await scanWith(
      PHILLY,
      { string: fakeString({ credits: 0 }), store: new MemoryStore(), now },
      { deadlineMs: 1_000 },
      snapshot({ nappr: { status: "failed" } }),
    );
    expect(scan.rows.every((r) => r.onNappr === "unknown")).toBe(true);
    expect(scan.unread.find((u) => u.platform === "nappr")?.reason).toBe(
      "Nappr’s public page for Philadelphia was not read, so whether a hotel is on Nappr is unknown.",
    );
  });
});
