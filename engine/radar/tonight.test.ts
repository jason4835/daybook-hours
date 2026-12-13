import { describe, expect, it } from "vitest";
import type { Hotel, Offer, OvernightRate, PlatformId, PlatformPresence, TimeSlot } from "../../shared/types";
import { assignZone } from "../resolve";
import { dayPrices, dayRatio, tonightMarket, windowOf } from "./prices";

// Read on the evening of Dec 12 in New York (Dec 13 in UTC): the read date is the New York one.
const AT = "2026-12-13T01:30:00.000Z";
const MIDTOWN = assignZone({ lat: 40.7555, lng: -73.9863 });
const FIDI = assignZone({ lat: 40.7075, lng: -74.0095 });

const s = (start: string, end: string): TimeSlot => {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return { start, end, durationMin: m(end) - m(start) };
};
const offer = (price: number, slot: TimeSlot, date?: string): Offer => ({ slot, price, currency: "USD", date });
const presence = (platform: PlatformId, over: Partial<PlatformPresence> = {}): PlatformPresence => ({
  platform,
  url: `https://example.test/${platform}/1`,
  slots: [],
  offers: [],
  capturedAt: AT,
  ...over,
});
// The night's rates are the ones the probe read for these hotels on Dec 12 (fixtures/googlehotels-hotel.json).
const night = (lowest: number, over: Partial<OvernightRate> = {}): OvernightRate => ({
  date: "2026-12-12",
  lowest,
  lowestSite: "Vio.com",
  currency: "USD",
  sites: 6,
  url: "https://www.google.com/travel/hotels/entity/x",
  capturedAt: AT,
  ...over,
});
function hotel(id: string, over: Partial<Hotel> = {}): Hotel {
  return {
    id,
    name: `Fictional ${id}`,
    normalizedName: id,
    zone: MIDTOWN,
    brand: { kind: "independent" },
    isMotel: false,
    presence: [],
    napprStatus: "not_on_nappr",
    matchConfidence: 1,
    sources: [],
    ...over,
  };
}

// Moxy's Dayuse offers as read on Dec 12, against its lowest overnight offer that night ($506 on Wego).
const moxy = hotel("moxy", {
  presence: [
    presence("dayuse", {
      fromPrice: 148,
      slots: [s("09:00", "16:00"), s("10:00", "16:00"), s("11:00", "16:00")],
      offers: [offer(169, s("09:00", "16:00"), "2026-12-12"), offer(159, s("10:00", "16:00"), "2026-12-12"), offer(148, s("11:00", "16:00"), "2026-12-12")],
    }),
    presence("daybreak", { fromPrice: 148, slots: [s("11:00", "16:00")], offers: [offer(148, s("11:00", "16:00"), "2026-12-12")] }),
  ],
  overnight: night(506, { lowestSite: "Wego" }),
});

describe("day prices against tonight's rate", () => {
  it("windows a day room by when it starts", () => {
    expect(windowOf(s("09:00", "16:00"))).toBe("morning");
    expect(windowOf(s("11:00", "16:00"))).toBe("midday");
    expect(windowOf(s("14:00", "18:00"))).toBe("afternoon");
    expect(windowOf(s("18:00", "22:00"))).toBe("evening");
  });

  it("puts the lowest exact day price against the night's lowest rate, preferring Dayuse on a tie", () => {
    const r = dayRatio(moxy)!;
    expect(r.day).toMatchObject({ platform: "dayuse", price: 148, basis: "offer", slot: s("11:00", "16:00"), date: "2026-12-12" });
    expect(r.ratio).toBe(0.292);
    expect(r.windows).toEqual([
      { window: "morning", day: expect.objectContaining({ price: 159 }), ratio: 0.314 },
      { window: "midday", day: expect.objectContaining({ price: 148 }), ratio: 0.292 },
    ]);
  });

  it("never uses Nappr's own price, and never ResortPass, which shows no hours", () => {
    const h = hotel("h", {
      napprStatus: "via_aggregator",
      presence: [
        presence("nappr", { fromPrice: 60, slots: [s("10:00", "14:00")] }),
        presence("resortpass", { fromPrice: 50 }),
        presence("hotelsbyday", { fromPrice: 99, slots: [s("10:00", "14:00")] }),
      ],
      overnight: night(300),
    });
    expect(dayPrices(h).map((d) => d.platform)).toEqual(["hotelsbyday"]);
    expect(dayRatio(h)).toMatchObject({ day: { platform: "hotelsbyday", price: 99, basis: "from_price" }, ratio: 0.33 });
  });

  it("names no window for a from price shown over several windows, and leaves it out of the windows", () => {
    const h = hotel("h", { presence: [presence("hotelsbyday", { fromPrice: 89, slots: [s("11:00", "13:00"), s("14:00", "17:00")] })], overnight: night(356) });
    const r = dayRatio(h)!;
    expect(r.day).toEqual({ platform: "hotelsbyday", price: 89, basis: "from_price", date: "2026-12-12", url: "https://example.test/hotelsbyday/1" });
    expect(r.ratio).toBe(0.25);
    expect(r.windows).toEqual([]);
  });

  it("needs both prices, in dollars, for nights no more than a day apart", () => {
    expect(dayRatio({ ...moxy, overnight: undefined })).toBeUndefined();
    expect(dayRatio(hotel("h", { overnight: night(300) }))).toBeUndefined();
    expect(dayRatio({ ...moxy, overnight: night(506, { currency: "EUR" }) })).toBeUndefined();
    expect(dayRatio({ ...moxy, overnight: night(506, { date: "2026-12-13" }) })).toBeDefined();
    expect(dayRatio({ ...moxy, overnight: night(506, { date: "2026-12-15" }) })).toBeUndefined();
  });

  it("gives the median by zone and window, each hotel counted once per cell, and says how many were read", () => {
    const a = hotel("a", { presence: [presence("dayuse", { fromPrice: 100, slots: [s("10:00", "16:00")] })], overnight: night(400, { ownSite: { site: "A", price: 420 } }) });
    const b = hotel("b", { presence: [presence("dayuse", { fromPrice: 150, slots: [s("18:00", "22:00")] })], overnight: night(300) });
    const c = hotel("c", { zone: FIDI, presence: [presence("byhours", { fromPrice: 120, slots: [s("12:00", "16:00")] })], overnight: night(240) });
    const noDay = hotel("d", { overnight: night(500) });
    const market = tonightMarket([a, b, c, noDay, hotel("e")]);
    expect(market).toMatchObject({ read: 4, nights: ["2026-12-12"], ownSite: 1 });
    expect(market.hotels.map((r) => [r.hotelId, r.ratio])).toEqual([
      ["a", 0.25],
      ["b", 0.5],
      ["c", 0.5],
    ]);
    const cell = (zone: string, window: string) => market.cells.find((x) => x.zone === zone && x.window === window);
    expect(cell("all", "any")).toEqual({ zone: "all", window: "any", hotels: 3, median: 0.5, low: 0.25, high: 0.5 });
    expect(cell("midtown", "any")).toEqual({ zone: "midtown", window: "any", hotels: 2, median: 0.375, low: 0.25, high: 0.5 });
    expect(cell("midtown", "evening")).toMatchObject({ hotels: 1, median: 0.5 });
    expect(cell("fidi", "midday")).toMatchObject({ hotels: 1, median: 0.5 });
    expect(cell("fidi", "morning")).toBeUndefined();
  });

  it("is empty, not zero, before any overnight rate has been read", () => {
    expect(tonightMarket([moxy].map((h) => ({ ...h, overnight: undefined })))).toEqual({ read: 0, nights: [], ownSite: 0, hotels: [], cells: [] });
  });
});
