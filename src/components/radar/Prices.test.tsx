import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { RadarResponse } from "@shared/api";
import type { PriceComparison, PricePoint } from "@shared/types";
import { flagView, gapVsNappr, priceCounts, priceText, stayText } from "@/lib/prices";
import { PriceRow, PricesTab, sortPrices } from "./Prices";

const point = (platform: PricePoint["platform"], price: number, start: string, end: string, hours: number, perHour = true): PricePoint => ({
  platform,
  price,
  perHour: perHour ? Math.round((price / hours) * 100) / 100 : undefined,
  slot: { start, end, durationMin: hours * 60 },
  basis: "from_price",
});

const row = (name: string, flag: PriceComparison["flag"], deltaPct: number, nappr: PricePoint, competitor: PricePoint): PriceComparison => ({
  hotelId: name.toLowerCase().replace(/\s+/g, "-"),
  name,
  zone: "midtown",
  nappr,
  competitor,
  deltaPct,
  flag,
});

const dearer = row("Alpha Hotel", "nappr_higher", 20, point("nappr", 120, "10:00", "18:00", 8), point("dayuse", 100, "10:00", "18:00", 8));
const cheaper = row("Bravo Hotel", "nappr_lower", -10, point("nappr", 90, "09:00", "17:00", 8), point("byhours", 100, "09:00", "17:00", 8));
const same = row("Charlie Hotel", "parity", 1, point("nappr", 101, "11:00", "17:00", 6), point("dayuse", 100, "11:00", "17:00", 6));
const window = row("Delta Hotel", "not_comparable", 80, point("nappr", 180, "06:00", "21:00", 15, false), point("dayuse", 100, "10:00", "15:00", 5));
const rows = [window, same, cheaper, dearer];

const html = (r: PriceComparison) => renderToStaticMarkup(
  <MemoryRouter>
    <table>
      <tbody>
        <PriceRow r={r} />
      </tbody>
    </table>
  </MemoryRouter>,
);

describe("price rows", () => {
  it("counts only like-for-like rows", () => {
    expect(priceCounts(rows)).toEqual({ all: 4, like: 3, higher: 1, lower: 1, same: 1, notComparable: 1 });
  });

  it("never says parity and never colours a different-length row", () => {
    for (const f of ["nappr_higher", "nappr_lower", "parity", "not_comparable"] as const) expect(flagView(f).label.toLowerCase()).not.toContain("parity");
    expect(flagView("parity").label).toBe("Within 5%");
    const h = html(window);
    expect(h).toContain("Different stay lengths");
    expect(h).not.toContain("text-bad");
    expect(h).not.toContain("text-good");
    expect(h).not.toContain("80%");
  });

  it("says the competitor's gap against Nappr's price: red when it is cheaper, green when dearer", () => {
    // 100 against Nappr's 120 is 16.7% below Nappr (the stored deltaPct, +20, is against the competitor's price).
    expect(html(dearer)).toContain("16.7%");
    expect(html(dearer)).toContain("cheaper than");
    expect(html(dearer)).toContain("text-bad");
    expect(html(cheaper)).toContain("11.1%");
    expect(html(cheaper)).toContain("more than");
    expect(html(cheaper)).toContain("text-good");
    expect(html(same)).toContain("Within 5%");
    expect(gapVsNappr(window)).toBeNull();
    expect(gapVsNappr(dearer)?.below).toBe(true);
    expect(priceText(dearer.nappr)).toBe("from $120");
    expect(priceText({ ...dearer.nappr, basis: "offer" })).toBe("$120");
  });

  it("shows each side's hours and length, and a dash for a difference it does not compare", () => {
    expect(stayText(dearer.nappr)).toBe("10am–6pm, 8\u00A0h");
    expect(stayText(window.nappr)).toBe("6am–9pm, 15\u00A0h window");
    const h = html(window);
    expect(h).toContain("6am–9pm, 15\u00A0h window");
    expect(h).toContain("10am–3pm, 5\u00A0h");
    expect(h).toContain("—");
    expect(h).not.toContain("bg-bad");
  });

  it("sorts rows with nothing to rank on to the bottom, both ways", () => {
    expect(sortPrices(rows, "delta", "desc").map((r) => r.name)).toEqual(["Alpha Hotel", "Charlie Hotel", "Bravo Hotel", "Delta Hotel"]);
    expect(sortPrices(rows, "delta", "asc").at(-1)?.name).toBe("Delta Hotel");
    expect(sortPrices(rows, "perhour", "asc").at(-1)?.name).toBe("Delta Hotel");
  });

  it("header counts like-for-like comparisons only", () => {
    const data = { radar: { prices: rows }, freshness: {}, map: [] } as unknown as RadarResponse;
    const h = renderToStaticMarkup(
      <MemoryRouter>
        <PricesTab data={data} />
      </MemoryRouter>,
    );
    expect(h).toContain("1 of 3 comparisons have a competitor cheaper than Nappr");
    expect(h).toContain("1 can’t be compared: different stay length");
    // One list: no filter chips, the different-length rows sit under their own heading.
    expect(h).not.toContain("Cheaper than Nappr");
    expect(h).not.toContain("aria-label=\"Show\"");
    expect(h).toContain("Price comparison");
    expect(h).toContain("“From” is the lowest price listed");
    expect(h).not.toContain("lowest listed price");
    expect(h).not.toContain("same hotel");
    // Different stay lengths sit under one band, not a pill on each row; the method is in the Difference header's hover.
    expect(h.match(/Different stay lengths: not compared/g)).toHaveLength(1);
    expect(h).toContain('data-tip="Measured against Nappr&#x27;s price');
    expect(h).not.toContain("Basis");
    expect(h).not.toContain("Per hour");
    const visible = h.replace(/<[^>]+>/g, " ").toLowerCase();
    for (const word of ["dearer", "parity", "seed data"]) expect(visible).not.toContain(word);
  });

  it("draws the difference as a bar from the centre, capped at 50%", () => {
    expect(html(dearer)).toContain("bg-bad");
    expect(html(cheaper)).toContain("bg-good");
    expect(html(same)).not.toMatch(/bg-(bad|good)/);
    expect(html(dearer)).toContain("width:16px");
    const huge = { ...dearer, nappr: { ...dearer.nappr, price: 400 } };
    expect(html(huge)).toContain("width:48px");
  });

  it("names the four flags exactly", () => {
    expect((["nappr_higher", "parity", "nappr_lower", "not_comparable"] as const).map((f) => flagView(f).label)).toEqual([
      "Nappr higher",
      "Within 5%",
      "Nappr lower",
      "Different stay lengths",
    ]);
  });
});
