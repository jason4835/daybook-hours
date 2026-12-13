import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StringClient } from "../types";
import { applyDayuseDetail, crawlDayuseHotel, dayuseListingUrl, parseDayuseHotel, parseDayuseListing } from "./dayuse";
import { fixtureOrEmpty, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("dayuse-s.html", "dayuse-hotel.html");

const at = "2026-12-11T20:00:00.000Z";
const listingHtml = fixtureOrEmpty("dayuse-s.html");
const hotelHtml = fixtureOrEmpty("dayuse-hotel.html");

describe.skipIf(!HAS_PAGES)("Dayuse listing", () => {
  const page = parseDayuseListing(listingHtml, at)!;

  it("reads 50 hotels and the pagination of 235 hotels over 5 pages", () => {
    expect(page.listings).toHaveLength(50);
    expect(page).toMatchObject({ page: 1, total: 235, lastPage: 5 });
    expect(dayuseListingUrl(2)).toBe("https://www.dayuse.com/s/united-states/new-york?sort=distanceAsc&page=2");
  });

  it("maps a card to a listing with the real hotel URL, place, rating, windows and prices", () => {
    const draper = page.listings.find((l) => l.platformHotelId === "15974")!;
    expect(draper).toMatchObject({
      platform: "dayuse",
      name: "The Draper Tapestry Collection by Hilton",
      url: "https://www.dayuse.com/hotels/usa/the-draper-hotel",
      city: "New York",
      state: "NY",
      neighborhood: "Midtown South",
      lat: 40.7503734,
      lng: -73.9836689,
      stars: 3,
      rating: 4.7,
      reviewCount: 293,
      chain: "HILTON",
      group: "HILTON WORLDWIDE",
      fromPrice: 95,
      currency: "USD",
      offers: [],
      via: "fetch",
      capturedAt: at,
    });
    expect(draper.slots).toEqual([
      { start: "07:00", end: "12:00", durationMin: 300 },
      { start: "10:00", end: "15:00", durationMin: 300 },
      { start: "12:00", end: "17:00", durationMin: 300 },
    ]);
  });

  it("leaves the rating out when Dayuse shows 0 (no reviews yet), and reads New Jersey hotels", () => {
    const aloft = page.listings.find((l) => l.platformHotelId === "23611")!;
    expect(aloft.rating).toBeUndefined();
    expect(aloft.reviewCount).toBeUndefined();
    const newark = page.listings.find((l) => l.name === "Hilton Newark Airport")!;
    expect(newark).toMatchObject({ state: "NJ", city: "Elizabeth" });
  });

  it("keeps every rating on the 0-5 scale", () => {
    expect(page.listings.every((l) => l.rating === undefined || (l.rating > 0 && l.rating <= 5))).toBe(true);
  });

  it("returns undefined for a page without listing data", () => {
    expect(parseDayuseListing("<html>blocked</html>", at)).toBeUndefined();
  });
});

describe.skipIf(!HAS_PAGES)("Dayuse hotel page", () => {
  const detail = parseDayuseHotel(hotelHtml, "2026-12-11")!;

  it("reads the address, postal code and every priced window", () => {
    expect(detail).toMatchObject({
      platformHotelId: "10617",
      address: "310 West 40th Street, New York, NY 10018",
      zip: "10018",
      rating: 4.5,
      reviewCount: 324,
    });
    expect(detail.offers).toHaveLength(5);
    expect(detail.offers[0]).toEqual({
      slot: { start: "07:00", end: "15:00", durationMin: 480 },
      price: 122,
      priceBeforeFees: 114,
      comparePrice: 340,
      currency: "USD",
      roomName: "Standard Double Room",
      date: "2026-12-11",
    });
    expect(detail.offers.map((o) => `${o.slot.start}-${o.slot.end} $${o.price}`)).toEqual([
      "07:00-15:00 $122",
      "08:00-16:00 $122",
      "10:00-18:00 $138",
      "12:00-20:00 $122",
      "14:00-22:00 $160",
    ]);
  });

  it("never carries commission data", () => {
    expect(JSON.stringify(detail).toLowerCase()).not.toContain("commission");
  });

  it("adds the detail to the listing and prices it from the cheapest exact offer", () => {
    const aliz = parseDayuseListing(listingHtml, at)!.listings.find((l) => l.platformHotelId === "10617")!;
    const merged = applyDayuseDetail(aliz, detail);
    expect(merged).toMatchObject({ address: detail.address, zip: "10018", fromPrice: 122 });
    expect(merged.offers).toHaveLength(5);
    expect(merged.slots.length).toBeGreaterThanOrEqual(5);
  });

  it("only attaches a hotel page to the listing it belongs to (old URLs can redirect elsewhere)", async () => {
    const string = {
      fetch: async ({ url }: { url: string }) => ({ ok: true, status: 200, finalUrl: url, body: hotelHtml, cached: false, ms: 1 }),
    } as unknown as StringClient;
    const listings = parseDayuseListing(listingHtml, at)!.listings;
    const aliz = listings.find((l) => l.platformHotelId === "10617")!;
    const draper = listings.find((l) => l.platformHotelId === "15974")!;
    expect(await crawlDayuseHotel(string, aliz, "2026-12-11")).toMatchObject({ platformHotelId: "10617" });
    expect(await crawlDayuseHotel(string, draper, "2026-12-11")).toBeUndefined();
  });
});
