import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ROOM_PLATFORMS, UNNAMED_AGGREGATOR } from "../../shared/constants";
import type { Listing } from "../../shared/types";
import type { StringClient } from "../types";
import { buildDemoInventory, crawlNappr, NAPPR_LISTING_URL, NAPPR_ORIGIN, napprHotelRef, parseNapprListing } from "./nappr";
import { fixture, fixtureOrEmpty, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("nappr-listing.html");

const at = "2026-12-11T20:00:00.000Z";
const listings = parseNapprListing(fixtureOrEmpty("nappr-listing.html"), at);

describe("Nappr public listing", () => {
  it.skipIf(!HAS_PAGES)("reads all 69 cards", () => {
    expect(listings).toHaveLength(69);
  });

  it.skipIf(!HAS_PAGES)("maps a card by structure, ARIA and text", () => {
    expect(listings[0]).toEqual({
      platform: "nappr",
      platformHotelId: "1603",
      name: "Aloft Manhattan Downtown - Financial District",
      url: expect.stringMatching(/^https:\/\/www\.nappr\.io\/hotel\/1603\/[^/]+\/us\/new-york-ny-usa\/aloft-manhattan-downtown-financial-district\?date=2026-12-12$/),
      address: "49-53 Ann St",
      city: "New York",
      state: "NY",
      rating: 3.9,
      reviewCount: 1198,
      slots: [{ start: "09:00", end: "17:00", durationMin: 480 }],
      offers: [],
      fromPrice: 125,
      currency: "USD",
      capturedAt: at,
      via: "browser",
    });
  });

  it.skipIf(!HAS_PAGES)("reads half-hour bands and price ranges (lowest price wins)", () => {
    const halfHour = listings.filter((l) => l.slots.some((s) => s.start.endsWith(":30")));
    expect(halfHour.length).toBe(2);
    expect(listings.every((l) => l.slots.length === 1)).toBe(true);
    expect(listings.every((l) => l.fromPrice === undefined || l.fromPrice >= 25)).toBe(true);
  });

  it.skipIf(!HAS_PAGES)("drops a from price under $25: the Aiden's 'from $10' is its parking pass, not a room", () => {
    const aiden = listings.find((l) => l.platformHotelId === "77");
    expect(aiden?.name).toMatch(/Aiden/);
    expect(aiden?.fromPrice).toBeUndefined();
    expect(listings.filter((l) => l.fromPrice === undefined)).toHaveLength(1);
  });

  it("parses the provider segment of hotel URLs", () => {
    expect(napprHotelRef("/hotel/123/7/us/new-york-ny-usa/hotel-example?date=2026-12-12")).toEqual({ id: "123", provider: "7" });
    expect(napprHotelRef("https://www.nappr.io/hotels/us/new-york-ny-usa")).toBeUndefined();
  });
});

describe("buildDemoInventory", () => {
  // Synthetic cards: one carries a provider code in its hotel link, one has no hotel link.
  const card: Listing = {
    platform: "nappr",
    platformHotelId: "123",
    name: "Hotel Example Midtown",
    url: `${NAPPR_ORIGIN}/hotel/123/7/us/new-york-ny-usa/hotel-example?date=2026-12-12`,
    address: "1 Example St",
    city: "New York",
    state: "NY",
    rating: 4.1,
    reviewCount: 200,
    slots: [{ start: "09:00", end: "17:00", durationMin: 480 }],
    offers: [],
    fromPrice: 125,
    currency: "USD",
    capturedAt: at,
    via: "browser",
  };
  const noLink: Listing = { ...card, platformHotelId: "9", url: NAPPR_LISTING_URL };

  it("builds Nappr's side from the public listing; without a mapping a provider code means an unnamed aggregator", () => {
    const inventory = buildDemoInventory([card, noLink]);
    expect(inventory.mode).toBe("demo");
    expect(inventory.capturedAt).toBe(at);
    expect(inventory.hotels[0]).toEqual({
      hotelId: "123",
      name: "Hotel Example Midtown",
      address: "1 Example St",
      city: "New York",
      state: "NY",
      zip: undefined,
      lat: undefined,
      lng: undefined,
      rating: 4.1,
      reviewCount: 200,
      source: UNNAMED_AGGREGATOR,
      listingUrl: card.url,
      slots: [{ start: "09:00", end: "17:00", durationMin: 480 }],
      offers: [],
      fromPrice: 125,
    });
    expect(inventory.hotels[1].source).toBe("nappr");
  });

  it.each(ROOM_PLATFORMS.filter((p) => p !== "direct"))("names %s as the aggregator when the deployment maps the card's provider code to it", (platform) => {
    const inventory = buildDemoInventory([card, noLink], { "7": platform });
    expect(inventory.hotels.map((h) => h.source)).toEqual([platform, "nappr"]);
    // A code the mapping does not name stays an unnamed aggregator.
    expect(buildDemoInventory([card], { "8": platform }).hotels[0].source).toBe(UNNAMED_AGGREGATOR);
  });

  it.skipIf(!HAS_PAGES)("covers every card of the saved page, each from an unnamed aggregator without a mapping", () => {
    const inventory = buildDemoInventory(listings);
    expect(inventory.hotels).toHaveLength(69);
    expect(inventory.hotels.every((h) => h.source === UNNAMED_AGGREGATOR)).toBe(true);
  });
});

describe("crawlNappr", () => {
  it.skipIf(!HAS_PAGES)("asks for the given stay date and says so in the detail", async () => {
    const visited: string[] = [];
    const page = {
      goto: async (url: string) => void visited.push(url),
      waitForSelector: async () => undefined,
      waitForTimeout: async () => undefined,
      locator: () => ({ count: async () => 69 }),
      mouse: { wheel: async () => undefined },
      content: async () => fixture("nappr-listing.html"),
      getByText: () => ({ first: () => ({ textContent: async () => "69 places in New York" }) }),
    };
    const client = { browser: async (_o: unknown, fn: (s: { page: unknown }) => Promise<unknown>) => fn({ page }) };
    const out = await crawlNappr(client as unknown as StringClient, { capturedAt: at, date: "2026-12-12" });
    expect(visited).toEqual(["https://www.nappr.io/hotels/us/new-york-ny-usa?date=2026-12-12"]);
    expect(out.detail).toBe("69 of 69 hotels on Nappr's public listing for stays on 2026-12-12");
  });
});
