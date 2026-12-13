import { describe, expect, it } from "vitest";
import type { DayRatio, OvernightRate } from "@shared/types";
import { tonightLine } from "./tonight";

const night: OvernightRate = {
  date: "2026-12-12",
  lowest: 315,
  lowestSite: "Vio.com",
  currency: "USD",
  sites: 21,
  url: "https://www.google.com/travel/hotels/entity/x",
  capturedAt: "2026-12-12T22:48:00.000Z",
};
const sampleRatio: DayRatio = {
  hotelId: "alpha",
  name: "Alpha Hotel",
  zone: "midtown",
  day: { platform: "dayuse", price: 129, slot: { start: "09:00", end: "15:00", durationMin: 360 }, basis: "offer", date: "2026-12-12", url: "https://www.dayuse.com/hotels/alpha" },
  overnight: night,
  ratio: 0.41,
  windows: [],
};

describe("the day sheet's overnight line", () => {
  it("says the day price, the share and the night's lowest rate before taxes, with its date and site, in the past tense", () => {
    expect(tonightLine(sampleRatio)).toBe(
      "Your 9am–3pm room on Dayuse is listed at $129, 41% of the lowest overnight rate Google Hotels showed for the night of Dec 12 ($315 before taxes, on Vio.com).",
    );
  });

  it("names both dates when the day price is for another day than the night", () => {
    expect(tonightLine({ ...sampleRatio, day: { ...sampleRatio.day, date: "2026-12-13" } })).toBe(
      "Your 9am–3pm room on Dayuse is listed at $129 (for Dec 13), 41% of the lowest overnight rate Google Hotels showed for the night of Dec 12 ($315 before taxes, on Vio.com).",
    );
  });

  it("says 'from' for a price shown over several windows, and calls a direct sale the hotel's own website", () => {
    const from = { ...sampleRatio, day: { platform: "hotelsbyday" as const, price: 101.78, basis: "from_price" as const, date: "2026-12-12", url: "u" } };
    expect(tonightLine(from)).toMatch(/^Your day rooms on HotelsByDay are listed from \$101\.78, /);
    expect(tonightLine({ ...sampleRatio, day: { ...sampleRatio.day, platform: "direct" } })).toMatch(/^Your 9am–3pm room on your own website is listed at \$129, /);
  });

  it("names no other hotel, no Nappr and no commission or demand words", () => {
    const line = tonightLine(sampleRatio);
    expect(line).not.toMatch(/Nappr|commission|demand|occupan|revenue|earn/i);
  });
});
