import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { RadarResponse } from "@shared/api";
import { PLATFORMS } from "@shared/constants";
import type { CompetitorId, PlatformId, PricePoint, SupplierTrace, SupplierTraceRow } from "@shared/types";
import { filterSupplierRows, singleSupplierText, sortSupplierRows, supplierHeadline, supplierReconcile, SuppliersTab, SupplierRow } from "./Suppliers";

const point = (platform: PricePoint["platform"], price: number, start: string, end: string, hours: number, perHour = true): PricePoint => ({
  platform,
  price,
  perHour: perHour ? Math.round((price / hours) * 100) / 100 : undefined,
  slot: { start, end, durationMin: hours * 60 },
  basis: "from_price",
});

/** Every platform that could supply Nappr: the tab is tested with each as the main supplier, so none is singled out. */
const SUPPLIERS = (Object.keys(PLATFORMS) as PlatformId[]).filter((p): p is CompetitorId => p !== "nappr" && p !== "direct");

describe.each(SUPPLIERS)("with %s as the main supplier", (main) => {
const second = SUPPLIERS.find((p) => p !== main)!;
/** A room site that supplies nothing here, listed beside the supplier. */
const alsoSite = SUPPLIERS.find((p) => p !== main && p !== second && p !== "resortpass")!;
const alsoLabel = PLATFORMS[alsoSite].label;
const mainLabel = PLATFORMS[main].label;

const dearer: SupplierTraceRow = {
  hotelId: "alpha",
  name: "Alpha Hotel",
  zone: "midtown",
  supplier: main,
  nappr: point("nappr", 120, "10:00", "18:00", 8),
  supplierPrice: point(main, 100, "10:00", "18:00", 8),
  deltaPct: 20,
  flag: "nappr_higher",
  alsoOn: [alsoSite, "resortpass"],
};
const notComparable: SupplierTraceRow = {
  hotelId: "bravo",
  name: "Bravo Hotel",
  zone: "penn",
  supplier: second,
  nappr: point("nappr", 180, "06:00", "21:00", 15, false),
  supplierPrice: point(second, 60, "10:00", "13:00", 3),
  deltaPct: 200,
  flag: "not_comparable",
  alsoOn: [],
};
const cheaper: SupplierTraceRow = { ...dearer, hotelId: "charlie", name: "Charlie Hotel", deltaPct: -5, flag: "nappr_lower", alsoOn: [] };

const trace = (rows: SupplierTraceRow[], comparable: number, dearerN: number): SupplierTrace => ({
  share: [
    { supplier: main, hotels: 30, pct: 75 },
    { supplier: second, hotels: 10, pct: 25 },
  ],
  rows,
  comparable,
  dearer: dearerN,
});

const data = (t: SupplierTrace | undefined): RadarResponse =>
  ({
    radar: { generatedAt: "", inventoryMode: "demo", platforms: [], coverage: [], gaps: [], prices: [], slots: [] },
    freshness: { snapshotDate: "2026-12-11", capturedAt: "2026-12-11T12:00:00Z", source: "seed" },
    map: [],
    supplierTrace: t,
  }) as RadarResponse;

const render = (d: RadarResponse, url = "/radar?tab=suppliers") =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[url]}>
      <SuppliersTab data={d} />
    </MemoryRouter>,
  );

const row = (r: SupplierTraceRow) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <table>
        <tbody>
          <SupplierRow r={r} />
        </tbody>
      </table>
    </MemoryRouter>,
  );

const BANNED = /parity|violation|undercut/i;

describe("supplier trace", () => {
  it("leads with the two numbers that matter", () => {
    expect(supplierHeadline(trace([dearer], 41, 12), true)).toBe("Of 41 hotels with a like-for-like price, Nappr’s public price is above the supplier’s own on 12.");
    expect(supplierHeadline(trace([dearer], 41, 12), false)).toContain("Nappr’s price is above");
  });

  it("shows a dearer row as above the supplier's own price, with its other sites and a link to the lead", () => {
    const h = row(dearer);
    expect(h).toContain("Above the supplier’s own price");
    expect(h).toContain("+20");
    expect(h).toContain("text-bad");
    expect(h).toContain('href="/leads/alpha"');
    expect(h).toContain(alsoLabel);
    expect(h).toContain(PLATFORMS.resortpass.label);
    expect(h).not.toMatch(/passes/i);
    expect(h).not.toMatch(BANNED);
  });

  it("keeps a not-comparable row neutral: no delta, no red or green", () => {
    const h = row(notComparable);
    expect(h).toContain("Different stay lengths");
    expect(h).not.toContain("text-bad");
    expect(h).not.toContain("text-good");
    expect(h).not.toContain("+200");
    expect(h).toContain("Only this supplier");
  });

  it("filters and orders rows", () => {
    const rows = [notComparable, cheaper, dearer];
    expect(filterSupplierRows(rows, "above").map((r) => r.hotelId)).toEqual(["alpha"]);
    expect(filterSupplierRows(rows, "elsewhere").map((r) => r.hotelId)).toEqual(["alpha"]);
    expect(filterSupplierRows(rows, "all")).toHaveLength(3);
    expect(sortSupplierRows(rows)[0].hotelId).toBe("alpha");
  });

  it("renders the tab with the share bar, the quiet line and the filters", () => {
    const h = render(data(trace([dearer, notComparable], 1, 1)));
    expect(h).toContain("Check your supplier agreement before approaching these hotels directly.");
    expect(h).toContain("Nappr’s 40 New York hotels by the site that supplies them");
    expect(h).toContain(`${mainLabel} 30`);
    expect(h).toContain("Nappr above supplier");
    expect(h).toContain("Also sells elsewhere");
    expect(h).toContain('data-label="Also sells on"');
    expect(h).not.toMatch(BANNED);
  });

  it("applies the filter from the URL", () => {
    const h = render(data(trace([dearer, notComparable], 1, 1)), "/radar?tab=suppliers&show=above");
    expect(h).toContain("Alpha Hotel");
    expect(h).not.toContain("Bravo Hotel");
  });

  it("has an empty state when there are no rows or no trace", () => {
    for (const d of [data(trace([], 0, 0)), data(undefined)]) {
      const h = render(d);
      expect(h).toContain("No Nappr hotels traced to a supplier yet");
      expect(h).not.toContain("<table");
    }
  });

  it("replaces the bar with a sentence when one supplier supplies every hotel", () => {
    const one: SupplierTrace = { ...trace([dearer], 1, 1), share: [{ supplier: main, hotels: 40, pct: 100 }] };
    expect(singleSupplierText(one.share)).toBe(`All 40 of Nappr’s traced New York hotels arrive through ${mainLabel}.`);
    const h = render(data(one));
    expect(h).toContain(`arrive through ${mainLabel}`);
    expect(h).not.toContain('role="img"');
    expect(singleSupplierText(trace([], 0, 0).share)).toBeNull();
    expect(render(data(trace([dearer], 1, 1)))).toContain('role="img"');
  });

  it("reconciles the headline count with the table from the data", () => {
    // 40 traced, 2 with prices on both sides, 1 like-for-like.
    const t = trace([dearer, notComparable], 1, 1);
    expect(supplierReconcile(t)).toBe(
      "40 Nappr hotels are traced to a supplier; 2 of them show a price on both Nappr and the supplier in this crawl and are listed below. 1 is like-for-like and counted above; 1 is sold in stays of different lengths and not counted.",
    );
    const all: SupplierTrace = { ...trace([dearer, cheaper], 2, 1), share: [{ supplier: main, hotels: 2, pct: 100 }] };
    expect(supplierReconcile(all)).toBe("2 hotels show a price on both Nappr and the supplier in this crawl and are listed below. All of them are like-for-like.");
    expect(render(data(t))).toContain("2 of them show a price on both");
  });
});
});
