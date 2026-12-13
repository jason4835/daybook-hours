import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { daybreakListingUrl, parseDaybreakHtml, parseDaybreakMarkdown } from "./daybreak";
import { fixtureOrEmpty, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("daybreak.html", "daybreak.md");

const at = "2026-12-11T20:00:00.000Z";

describe.skipIf(!HAS_PAGES)("DayBreakHotels page data (HTML)", () => {
  const page = parseDaybreakHtml(fixtureOrEmpty("daybreak.html"), at)!;

  it("covers all 39 properties: 20 full cards and 19 map markers", () => {
    expect(page.total).toBe(39);
    expect(page.detailed).toBe(20);
    expect(page.listings).toHaveLength(39);
    expect(daybreakListingUrl(2)).toBe("https://www.daybreakhotels.com/US/en-US/29/day-use-hotel-room/new-york-city/2");
  });

  it("reads a card's address, coordinates and every package as an exact offer", () => {
    const fairfield = page.listings.find((l) => l.platformHotelId === "10316")!;
    expect(fairfield).toMatchObject({
      platform: "daybreak",
      name: "Fairfield Inn & Suites New York Manhattan/Times Square South",
      city: "New York City",
      state: "NY",
      zip: "10018",
      stars: 3,
      rating: 4.42,
      fromPrice: 116,
    });
    expect(fairfield.url).toBe(
      "https://www.daybreakhotels.com/US/en-US/66/day-use-New-York-City-(NY)/Fairfield-Inn-e-Suites-by-Marriott-New-York-ManhattanTimes-Square-South",
    );
    expect(fairfield.offers.map((o) => `${o.slot.start}-${o.slot.end} $${o.price} (night $${o.comparePrice})`)).toEqual([
      "09:00-14:00 $138 (night $207)",
      "10:00-16:00 $116 (night $173)",
    ]);
    expect(fairfield.offers[0].date).toBe("2026-12-12");
  });

  it("drops overnight packages (check-out the next day) and cleans postal codes", () => {
    const marco = page.listings.find((l) => l.name === "Marco LaGuardia Hotel")!;
    expect(marco.slots).toEqual([{ start: "09:00", end: "17:00", durationMin: 480 }]);
    expect(marco.zip).toBe("11354");
  });

  it("keeps map-marker hotels with their window and min price", () => {
    const barclay = page.listings.find((l) => l.platformHotelId === "8869")!;
    expect(barclay).toMatchObject({ stars: 4, fromPrice: 244, offers: [] });
    expect(barclay.slots).toEqual([{ start: "10:00", end: "17:00", durationMin: 420 }]);
  });

  it("returns undefined without page data", () => {
    expect(parseDaybreakHtml("<html></html>", at)).toBeUndefined();
  });
});

describe.skipIf(!HAS_PAGES)("DayBreakHotels Markdown fallback", () => {
  const page = parseDaybreakMarkdown(fixtureOrEmpty("daybreak.md"), at);

  it("reads the 20 cards on the page and the 39 total", () => {
    expect(page.total).toBe(39);
    expect(page.listings).toHaveLength(20);
  });

  it("splits slot strings that run together and takes the day price after the struck-through one", () => {
    const fairfield = page.listings[0];
    expect(fairfield).toMatchObject({
      name: "Fairfield Inn & Suites New York Manhattan/Times Square South",
      city: "New York City",
      state: "NY",
      rating: 4.4,
      fromPrice: 116,
    });
    expect(fairfield.slots.map((s) => `${s.start}-${s.end}`)).toEqual(["09:00-14:00", "10:00-16:00"]);
    const hgi = page.listings.find((l) => l.name === "Hilton Garden Inn Queens - JFK Airport")!;
    expect(hgi.slots.map((s) => `${s.start}-${s.end}`)).toEqual(["09:00-17:00", "10:00-14:30", "12:00-16:30"]);
    expect(page.listings.find((l) => l.name === "Hotel Hendricks")).toMatchObject({ fromPrice: 100, rating: undefined });
  });
});
