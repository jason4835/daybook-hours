import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nextHotelsByDayPage, parseHotelsByDay } from "./hotelsbyday";
import { fixtureOrEmpty, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("hotelsbyday-all.html");

const at = "2026-12-11T20:00:00.000Z";
const html = fixtureOrEmpty("hotelsbyday-all.html");

describe.skipIf(!HAS_PAGES)("HotelsByDay listing", () => {
  const listings = parseHotelsByDay(html, at);
  const byId = (id: string) => listings.find((l) => l.platformHotelId === id)!;

  it("reads all 80 cards from the six pages and skips the Mystery Hotel", () => {
    expect(listings).toHaveLength(80);
    expect(listings.some((l) => l.name === "Mystery Hotel")).toBe(false);
  });

  it("maps a card completely", () => {
    expect(byId("740")).toEqual({
      platform: "hotelsbyday",
      platformHotelId: "740",
      name: "AC Hotel New York Times Square",
      url: "https://www.hotelsbyday.com/en/hotels/united-states/manhattan/ac-hotel-new-york-times-square",
      city: "Manhattan",
      state: "NY",
      lat: 40.75550758612402,
      lng: -73.99006113247145,
      rating: 4.4,
      reviewCount: 1853,
      slots: [
        { start: "09:00", end: "16:00", durationMin: 420 },
        { start: "09:00", end: "17:00", durationMin: 480 },
        { start: "11:00", end: "15:00", durationMin: 240 },
      ],
      offers: [],
      fromPrice: 229,
      currency: "USD",
      labels: ["Day use room", "Workspace", "Cozy/Romantic", "Work Friendly"],
      capturedAt: at,
      via: "browser",
    });
  });

  it("reads windows written without a colon (1030AM, 3<sup>30</sup>PM) and ignores the Show More toggle", () => {
    expect(byId("284").slots).toEqual([{ start: "10:30", end: "14:30", durationMin: 240 }]);
    expect(byId("898").slots.map((s) => `${s.start}-${s.end}`)).toContain("11:00-15:30");
    expect(listings.every((l) => l.slots.every((s) => /^\d{2}:\d{2}$/.test(s.start) && s.durationMin > 0))).toBe(true);
  });

  it("only treats day-use-room prices between $25 and $700 as comparable", () => {
    expect(byId("77").fromPrice).toBeUndefined();
    expect(byId("77").labels).toContain("Parking Pass");
    expect(byId("2277").fromPrice).toBeUndefined();
    expect(byId("77")).toMatchObject({ city: "Newark", state: "NJ" });
  });

  it("never takes a 'Room selection' card's price as a from price (it prices whatever room the menu shows)", () => {
    for (const id of ["3026", "2045", "2347", "2936"]) {
      expect(byId(id).labels).toContain("Room selection");
      expect(byId(id).fromPrice).toBeUndefined();
    }
    // Hilton Brooklyn's plain day-use card keeps its $99.
    expect(byId("3550").fromPrice).toBe(99);
    expect(listings.filter((l) => l.labels?.includes("Room selection")).every((l) => l.fromPrice === undefined)).toBe(true);
  });

  it("keeps no windows from a card that shows a pass product (the Aiden Newark card), but keeps the hotel", () => {
    const aiden = listings.find((l) => /Aiden By Best Western Newark/.test(l.name))!;
    expect(aiden.labels).toEqual(expect.arrayContaining(["Day use room", "Parking Pass"]));
    expect(aiden.slots).toEqual([]);
    expect(aiden.fromPrice).toBeUndefined();
    // "services from" cards without a pass (workspace rooms) keep their windows.
    const ac = listings.find((l) => l.name === "AC Hotel New York Times Square")!;
    expect(ac.slots.length).toBeGreaterThan(0);
  });

  it("finds the next page link until the last page", () => {
    const pages = html.split(/<section data-page="\d+">/).slice(1);
    expect(pages).toHaveLength(6);
    expect(nextHotelsByDayPage(pages[0])).toBe("https://www.hotelsbyday.com/en/hotels/united-states/new-york?page=2");
    expect(nextHotelsByDayPage(pages[5])).toBeUndefined();
  });
});
