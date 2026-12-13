import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseResortPass } from "./resortpass";
import { fixtureOrEmpty, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("resortpass.md");

const at = "2026-12-11T20:00:00.000Z";

describe.skipIf(!HAS_PAGES)("ResortPass day rooms", () => {
  const listings = parseResortPass(fixtureOrEmpty("resortpass.md"), at);

  it("reads the 20 hotels with day rooms", () => {
    expect(listings).toHaveLength(20);
    expect(new Set(listings.map((l) => l.platformHotelId)).size).toBe(20);
  });

  it("maps a card, with the 0-10 score normalized to 0-5", () => {
    expect(listings[0]).toEqual({
      platform: "resortpass",
      platformHotelId: "aliz-hotel-times-square",
      name: "Aliz Hotel Times Square",
      url: "https://www.resortpass.com/hotels/aliz-hotel-times-square?product_category=day+room",
      city: "New York",
      state: "NY",
      rating: 4.7,
      reviewCount: 6,
      slots: [],
      offers: [],
      fromPrice: 109,
      currency: "USD",
      labels: ["Day room"],
      capturedAt: at,
      via: "fetch",
    });
    expect(listings.find((l) => l.name === "The William Vale")).toMatchObject({ rating: 4.3, reviewCount: 512, fromPrice: 349, city: "Brooklyn" });
  });

  it("handles cards without a score", () => {
    expect(listings.find((l) => l.name === "Romer Hell's Kitchen")).toMatchObject({ rating: undefined, fromPrice: 199 });
  });

  it("ignores products that are not day rooms", () => {
    const md = [
      "## [Day Rooms at Test Hotel](https://www.resortpass.com/hotels/test-hotel?product_category=day+room)",
      "",
      "New York, NY",
      "[",
      "",
      "Pool Pass",
      "",
      "From",
      "",
      "$45",
      "",
      "](https://www.resortpass.com/experiences/pool-pass-1)",
      "[",
      "",
      "Day Room",
      "",
      "From",
      "",
      "$150",
      "",
      "](https://www.resortpass.com/experiences/day-room-2)",
      "",
      "## [Day Rooms at Spa Only](https://www.resortpass.com/hotels/spa-only)",
      "[",
      "",
      "Spa Pass",
      "",
      "From",
      "",
      "$80",
      "",
      "](https://www.resortpass.com/experiences/spa-pass-3)",
    ].join("\n");
    const parsed = parseResortPass(md, at);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ name: "Test Hotel", fromPrice: 150 });
  });
});
