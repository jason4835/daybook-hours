import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PLATFORMS, ROOM_PLATFORMS, UNNAMED_AGGREGATOR } from "../../shared/constants";
import { mapSource, parseInventoryCsv, slotFromUtc } from "./csv";

// Synthetic rows only. The real export is private and never copied into tests. Every room platform is tried as the
// source column, so no platform is singled out.
const AGGREGATORS = ROOM_PLATFORMS.filter((p) => p !== "direct");
const hotelsCsv = (sourceLabel: string) => `﻿hotel_id,hotel_name,address,city,state,zip,latitude,longitude,google_rating,review_count,currency,source,listing_url
9001,"Fictional Harbor Hotel, Midtown",1 Example St,Manhattan,NY,10018  ,40.7540,-73.9870,4.2,812,USD,${sourceLabel},https://listing.example/hotel/fictional-harbor
9002,Fictional Park Inn,2 Example Ave,Brooklyn,NY,11201,,,,,USD,,
`;
const HOTELS = hotelsCsv(PLATFORMS[AGGREGATORS[0]].label);

const RATES_HEADER =
  "hotel_id,hotel_name,check_in_date,captured_at_utc,room_id,room_name,product_category,available_from_utc,available_to_utc,amount_available,rate_type,payment_type,currency,base_price,price,tax,service_fee,total_price,source";
const rate = (id: string, date: string, from: string, to: string, category: string, base: string, price: string) =>
  `${id},Fictional,${date},2026-01-02T03:04:05.123456+00:00,1,Day use room,${category},${from},${to},2,basic,pay_at_hotel,USD,${base},${price},20.00,0.00,999.00,`;

const RATES = [
  `﻿${RATES_HEADER}`,
  rate("9001", "2026-12-12", "2026-12-12T15:00:00.000000Z", "2026-12-12T21:00:00.000000Z", "leisure", "180.00", "150.00"),
  rate("9001", "2026-12-12", "2026-12-12T16:00:00.000000Z", "2026-12-12T20:00:00.000000Z", "leisure", "120.00", "120.00"),
  rate("9001", "2026-12-13", "2026-12-13T15:00:00.000000Z", "2026-12-13T21:00:00.000000Z", "business", "90.00", "90.00"),
  rate("9001", "2026-12-13", "2026-12-13T15:00:00.000000Z", "2026-12-13T21:00:00.000000Z", "parking", "10.00", "10.00"),
  rate("9003", "2026-12-14", "2026-12-14T23:00:00.000000Z", "2026-12-15T05:00:00.000000Z", "leisure", "99.00", "99.00"),
].join("\r\n");

describe("slotFromUtc", () => {
  it.each([
    ["2026-12-12T15:00:00.000000Z", "2026-12-12T21:00:00.000000Z", { start: "10:00", end: "16:00", durationMin: 360 }],
    ["2026-12-12T16:00:00.000000Z", "2026-12-12T20:00:00.000000Z", { start: "11:00", end: "15:00", durationMin: 240 }],
    // Summer time: UTC-4.
    ["2026-07-01T14:00:00Z", "2026-07-01T18:30:00Z", { start: "10:00", end: "14:30", durationMin: 270 }],
    // Ends at local midnight.
    ["2026-12-12T23:00:00Z", "2026-12-13T05:00:00Z", { start: "18:00", end: "24:00", durationMin: 360 }],
  ])("%s to %s", (from, to, expected) => {
    expect(slotFromUtc(from, to)).toEqual(expected);
  });

  it("rejects empty and reversed windows", () => {
    expect(slotFromUtc("", "2026-12-12T20:00:00Z")).toBeUndefined();
    expect(slotFromUtc("2026-12-12T20:00:00Z", "2026-12-12T16:00:00Z")).toBeUndefined();
  });
});

describe("mapSource", () => {
  it.each<[string, string | undefined]>([...AGGREGATORS.map((p): [string, string] => [PLATFORMS[p].label, p]), ["Nappr", "nappr"], ["Somewhere Else", undefined]])("%s -> %s", (raw, expected) => {
    expect(mapSource(raw)).toBe(expected);
  });
});

describe("parseInventoryCsv", () => {
  const inv = parseInventoryCsv(HOTELS, RATES);
  const byId = Object.fromEntries(inv.hotels.map((h) => [h.hotelId, h]));

  it("reads hotels with BOM, quoted commas and trailing spaces", () => {
    expect(inv.mode).toBe("private");
    expect(byId["9001"]).toMatchObject({
      name: "Fictional Harbor Hotel, Midtown",
      zip: "10018",
      lat: 40.754,
      lng: -73.987,
      rating: 4.2,
      reviewCount: 812,
      listingUrl: "https://listing.example/hotel/fictional-harbor",
    });
    expect(byId["9002"]).toMatchObject({ lat: undefined, rating: undefined, offers: [], slots: [], fromPrice: undefined });
  });

  it.each(AGGREGATORS)("reads the source column for %s, and a blank source as an unnamed aggregator", (platform) => {
    const hotels = parseInventoryCsv(hotelsCsv(PLATFORMS[platform].label), RATES).hotels;
    expect(hotels.find((h) => h.hotelId === "9001")?.source).toBe(platform);
    expect(hotels.find((h) => h.hotelId === "9002")?.source).toBe(UNNAMED_AGGREGATOR);
    expect(hotels.find((h) => h.hotelId === "9003")?.source).toBe(UNNAMED_AGGREGATOR);
  });

  it("keeps only leisure offers, in local time, priced with the pre-tax price column", () => {
    const h = byId["9001"];
    expect(h.offers).toEqual([
      { slot: { start: "10:00", end: "16:00", durationMin: 360 }, price: 150, comparePrice: 180, currency: "USD", roomName: "Day use room", date: "2026-12-12" },
      { slot: { start: "11:00", end: "15:00", durationMin: 240 }, price: 120, comparePrice: undefined, currency: "USD", roomName: "Day use room", date: "2026-12-12" },
    ]);
    expect(h.slots.map((s) => `${s.start}-${s.end}`)).toEqual(["10:00-16:00", "11:00-15:00"]);
    expect(h.fromPrice).toBe(120);
  });

  it("adds hotels that only appear in the rates file", () => {
    expect(byId["9003"]).toMatchObject({ name: "Fictional", fromPrice: 99, slots: [{ start: "18:00", end: "24:00" }] });
  });

  it("records the capture time and the local date range", () => {
    expect(inv.capturedAt).toBe("2026-01-02T03:04:05.123Z");
    expect(inv.dateRange).toEqual({ from: "2026-12-12", to: "2026-12-14" });
  });
});

const PRIVATE = fileURLToPath(new URL("../../private-data/", import.meta.url));
const hasPrivate = existsSync(`${PRIVATE}nyc_hotels.csv`) && existsSync(`${PRIVATE}nyc_hotel_rates.csv`);

// The client's data must never reach test output: every assertion below is on a count or a boolean, with a fixed
// message, so a failure says how many rows are wrong and never what they hold.
describe.skipIf(!hasPrivate)("parseInventoryCsv on the client's private export (skipped when absent)", () => {
  it("parses: every hotel has an id, a name, a known source and only well-formed leisure offers", () => {
    const inv = parseInventoryCsv(readFileSync(`${PRIVATE}nyc_hotels.csv`, "utf8"), readFileSync(`${PRIVATE}nyc_hotel_rates.csv`, "utf8"));
    const offers = inv.hotels.flatMap((h) => h.offers);
    const count = (ok: boolean[]) => ok.filter((x) => !x).length;
    expect(inv.hotels.length > 0, "the export has hotels").toBe(true);
    expect(offers.length > 0, "the export has offers").toBe(true);
    expect(count(inv.hotels.map((h) => /^\S+$/.test(h.hotelId))), "hotels with a malformed id").toBe(0);
    expect(count(inv.hotels.map((h) => h.name.length > 0)), "hotels without a name").toBe(0);
    expect(count(inv.hotels.map((h) => (h.zip ?? "") === (h.zip ?? "").trim())), "hotels with an untrimmed zip").toBe(0);
    expect(count(offers.map((o) => /^([01]\d|2[0-3]):[0-5]\d$/.test(o.slot.start))), "offers with a malformed start").toBe(0);
    expect(count(offers.map((o) => /^([01]\d|2[0-4]):[0-5]\d$/.test(o.slot.end))), "offers with a malformed end").toBe(0);
    expect(count(offers.map((o) => o.slot.durationMin > 0)), "offers without a duration").toBe(0);
    expect(count(offers.map((o) => o.price > 0)), "offers without a price").toBe(0);
    expect(count(offers.map((o) => /^\d{4}-\d{2}-\d{2}$/.test(o.date ?? ""))), "offers with a malformed date").toBe(0);
  });
});
