import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MarketRow } from "../../shared/lucy";
import { parseResortPass } from "../adapters/resortpass";
import { marketDef, marketUrl } from "./catalog";
import { crawlCounts, crawlMarketRow, marketRow, orderMarketRows, rankMarkets } from "./index";
import {
  looksBlocked,
  parseResortPassHtml,
  readByhoursPage,
  readDaybreakPage,
  readDayusePage,
  readHotelsByDayPage,
  readNapprPage,
  readResortPassHtmlPage,
} from "./read";
import snapshotJson from "./snapshot.json";
import type { MarketsSnapshot, SavedMarket } from "./snapshot";
import { fixture, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("markets", "resortpass.html", "resortpass.md");

const at = "2026-12-12T18:40:00.000Z";
const page = (name: string) => fixture(`markets/${name}`);
const philly = marketDef("philadelphia")!;
const NB = " ";

describe("city-page parsers on the saved Philadelphia pages", () => {
  it.skipIf(!HAS_PAGES)("Dayuse: the existing parser reads another city's page, with its stated total", () => {
    const read = readDayusePage(page("dayuse-philadelphia.html"), at)!;
    expect(read.stated).toBe(37);
    expect(read.lastPage).toBe(1);
    expect(read.hotels).toHaveLength(37);
    expect(read.hotels[0]).toMatchObject({
      n: "Residence Inn by Marriott Philadelphia Center City",
      nb: "Center City West",
      s: 3,
      p: 116,
      u: "/hotels/usa/residence-inn-by-marriott-philadelphia-center-city",
    });
    expect(read.hotels[0].h).toContain("09:00-17:00");
  });

  it.skipIf(!HAS_PAGES)("DayBreakHotels: every result from page 1, map markers linking to the city page", () => {
    const cityUrl = marketUrl(philly, "daybreak")!;
    const read = readDaybreakPage(page("daybreak-philadelphia.html"), at, cityUrl)!;
    expect(read.stated).toBe(10);
    expect(read.hotels).toHaveLength(10);
    expect(read.hotels.find((h) => h.n === "Hilton Philadelphia at Penn's Landing")).toMatchObject({ s: 4, p: 279, h: ["09:00-17:00"] });
  });

  it.skipIf(!HAS_PAGES)("HotelsByDay: cards with ratings, reviews and hours", () => {
    const read = readHotelsByDayPage(page("hotelsbyday-philadelphia.html"), at)!;
    expect(read.hotels).toHaveLength(11);
    expect(read.next).toBeUndefined();
    expect(read.hotels[0]).toMatchObject({ n: "Hilton Garden Inn Camden Waterfront Philadelphia", r: 4.4, rc: 1199, h: ["07:00-18:00"] });
  });

  it.skipIf(!HAS_PAGES)("ResortPass: the rendered page gives the same cards the Markdown parser gives", () => {
    const read = readResortPassHtmlPage(page("resortpass-philadelphia.html"), at)!;
    expect(read.hotels.map((h) => h.n)).toContain("Philadelphia Airport Marriott");
    expect(read.hotels).toHaveLength(4);
    expect(read.hotels[0]).toMatchObject({ r: 4.5, rc: 38, p: 165 });
    // New York's saved page, rendered, against String's Markdown of it.
    const html = parseResortPassHtml(fixture("resortpass.html"), at);
    const md = parseResortPass(fixture("resortpass.md"), at);
    const shape = (l: { name: string; fromPrice?: number; rating?: number; reviewCount?: number; city?: string }) =>
      `${l.name}|${l.fromPrice}|${l.rating}|${l.reviewCount}|${l.city}`;
    expect(html.map(shape)).toEqual(md.map(shape));
  });

  it.skipIf(!HAS_PAGES)("Nappr: names and the count the page states, nothing more", () => {
    const read = readNapprPage(page("nappr-philadelphia.html"), at)!;
    expect(read.stated).toBe(4);
    expect(read.names).toEqual([
      "Sonesta Philadelphia Rittenhouse Square",
      "Homewood Suites By Hilton University City",
      "Hyatt Select Philadelphia Airport",
      "Waterfront Inn PHL Airport",
    ]);
  });

  it.skipIf(!HAS_PAGES)("BYHOURS (no Philadelphia page): Boston from the page and its own search response", () => {
    const saved = JSON.parse(page("byhours-boston-search.json"));
    const read = readByhoursPage(page("byhours-boston.html"), [{ url: saved.url, body: saved.body }], at)!;
    expect(read.hotels).toHaveLength(1);
    expect(read.hotels[0]).toMatchObject({ s: 4, p: 119.79, u: "/en/boston-marriott-newton-29513.html" });
    expect(read.hotels[0].h!.length).toBeGreaterThan(1);
  });

  it.skipIf(!HAS_PAGES)("tells a block page from a listing", () => {
    expect(looksBlocked(200, page("dayuse-philadelphia.html"))).toBe(false);
    expect(looksBlocked(403, "")).toBe(true);
    expect(looksBlocked(200, "<html><title>Just a moment...</title></html>")).toBe(true);
  });
});

describe("rankMarkets", () => {
  const saved = (sites: SavedMarket["sites"]): SavedMarket => ({ id: "x", sites });
  const row = (id: string, sites: SavedMarket["sites"]): MarketRow => marketRow(marketDef(id)!, saved(sites));

  it("builds a row from city-page counts, with a plain sentence", () => {
    const r = row("philadelphia", {
      dayuse: { status: "read", count: 37, readOn: "2026-12-12" },
      daybreak: { status: "read", count: 10, readOn: "2026-12-12" },
      hotelsbyday: { status: "blocked" },
      byhours: { status: "not-covered" },
      nappr: { status: "read", count: 4, readOn: "2026-12-12" },
    });
    expect(r.counts).toEqual({ dayuse: 37, daybreak: 10, hotelsbyday: null });
    expect(r).toMatchObject({ competitorHotels: 37, napprPublic: 4, gap: 33, source: "saved", readOn: "2026-12-12" });
    expect(r.text).toBe(`Dayuse lists 37${NB}hotels by the day in Philadelphia. Nappr’s public page shows 4.`);
  });

  it("says when a count is a floor and when Nappr's page was not read", () => {
    const r = row("los-angeles", { resortpass: { status: "read", count: 20, floor: true }, nappr: { status: "failed" } });
    expect(r).toMatchObject({ competitorHotels: 20, napprPublic: null, gap: null });
    expect(r.text).toBe(`ResortPass lists at least 20${NB}hotels by the day in Los Angeles. Nappr’s public page for Los Angeles was not read.`);
  });

  it("never gives a negative gap", () => {
    expect(row("austin", { dayuse: { status: "read", count: 2 }, nappr: { status: "read", count: 5 } }).gap).toBe(0);
  });

  it("orders by gap, then puts unknown Nappr counts last by competitor count", () => {
    const rows = orderMarketRows([
      row("boston", { dayuse: { status: "read", count: 24 }, nappr: { status: "read", count: 13 } }),
      row("chicago", { dayuse: { status: "read", count: 79 } }),
      row("miami", { dayuse: { status: "read", count: 62 }, nappr: { status: "read", count: 7 } }),
      row("denver", { dayuse: { status: "read", count: 17 } }),
      row("seattle", { dayuse: { status: "read", count: 27 }, nappr: { status: "read", count: 4 } }),
    ]);
    expect(rows.map((r) => r.market.id)).toEqual(["miami", "seattle", "boston", "chicago", "denver"]);
  });

  it("ranks the bundled snapshot, New York included as a city-page row like the others", async () => {
    const { rows, readOn } = await rankMarkets(25);
    const snapshot = snapshotJson as unknown as MarketsSnapshot;
    expect(readOn).toBe(snapshot.readOn);
    expect(rows.length).toBeGreaterThanOrEqual(15);
    expect(rows.find((r) => r.market.id === "new-york")).toMatchObject({ source: "saved", market: { crawled: true } });
    for (let i = 1; i < rows.length; i++) {
      const [a, b] = [rows[i - 1], rows[i]];
      if (a.gap !== null && b.gap !== null) expect(a.gap).toBeGreaterThanOrEqual(b.gap);
      if (a.gap === null) expect(b.gap).toBeNull();
    }
    expect((await rankMarkets(3)).rows).toHaveLength(3);
    for (const r of rows) expect(r.text).not.toMatch(/unsold|empty|demand|revenue/i);
  });

  it("takes New York's counts from the crawl's dataset when given, as Radar counts them, and leaves other cities alone", async () => {
    const seed = JSON.parse(readFileSync("seed/seed.json", "utf8")) as { snapshot: Parameters<typeof crawlCounts>[0]; radar: { platforms: { platform: string; total: number }[] } };
    const crawl = crawlCounts(seed.snapshot);
    expect(crawl.readOn).toBe(seed.snapshot.date);
    for (const p of seed.radar.platforms) if (p.platform !== "direct") expect(crawl.sites[p.platform as keyof typeof crawl.sites]).toBe(p.total);
    const { rows } = await rankMarkets(25, crawl);
    const ny = rows.find((r) => r.market.id === "new-york")!;
    expect(ny).toMatchObject({ source: "dataset", readOn: seed.snapshot.date, napprPublic: crawl.sites.nappr });
    expect(rows.filter((r) => r.market.id !== "new-york").every((r) => r.source === "saved")).toBe(true);
    // A site the crawl could not read is "not read", never a zero.
    const failed = crawlMarketRow(marketDef("new-york")!, { sites: { dayuse: 10, nappr: null }, readOn: "2026-12-12" });
    expect(failed).toMatchObject({ napprPublic: null, gap: null, counts: { dayuse: 10 } });
  });

  it("keeps the bundled snapshot small and free of raw pages", () => {
    const text = readFileSync("engine/markets/snapshot.json", "utf8");
    expect(Buffer.byteLength(text)).toBeLessThan(500 * 1024);
    expect(text).not.toMatch(/<html|<script|commission/i);
    // Nappr's page is kept as names and a count only.
    const snapshot = snapshotJson as unknown as MarketsSnapshot;
    for (const m of snapshot.markets) expect(m.sites.nappr?.hotels).toBeUndefined();
  });
});
