import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StringClient } from "../types";
import {
  hotelDetails,
  isOwnSite,
  mapGoogleRows,
  overnightFromRow,
  readOvernightRates,
  sameProperty,
  searchPriorityZones,
  tokenOf,
  type OvernightTarget,
} from "./google";
import { fixtureOrEmpty, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("googlehotels-hotel.json");

// Rows in the documented shape of googlehotels/search (docs: sites/googlehotels).
const row = (token: string, name: string, extra: Record<string, unknown> = {}) => ({
  position: 1,
  name,
  propertyToken: token,
  kind: "hotel",
  category: "hotel",
  url: `https://www.google.com/travel/hotels/entity/${token}`,
  hotelClass: 4,
  rating: 4.4,
  reviewCount: 2100,
  latitude: 40.75,
  longitude: -73.99,
  website: "https://www.example-hotel.com/",
  ...extra,
});

describe("mapGoogleRows", () => {
  it("maps rows, turns nulls into undefined and drops vacation rentals", () => {
    const mapped = mapGoogleRows(
      [row("t1", "Hotel One", { hotelClass: null }), row("t2", "Flat", { kind: "vacationRental" }), { name: "no token" }],
      "penn",
    );
    expect(mapped).toEqual([
      {
        propertyToken: "t1",
        name: "Hotel One",
        url: "https://www.google.com/travel/hotels/entity/t1",
        category: "hotel",
        stars: undefined,
        rating: 4.4,
        reviewCount: 2100,
        lat: 40.75,
        lng: -73.99,
        website: "https://www.example-hotel.com/",
        phone: undefined,
        address: undefined,
        neighborhood: undefined,
        zone: "penn",
      },
    ]);
    expect(mapGoogleRows(null, "penn")).toEqual([]);
  });
});

describe("integration calls", () => {
  function fake(responses: Record<string, unknown[]>) {
    const calls: { action: string; body: Record<string, unknown> }[] = [];
    const client = {
      hasKey: true,
      async integration(_site: string, action: string, body: Record<string, unknown>) {
        calls.push({ action, body });
        const key = action === "search" ? String(body.query) : action;
        return { ok: true, status: 200, data: responses[key] ?? [], cached: false, ms: 1 };
      },
    } as unknown as StringClient;
    return { client, calls };
  }

  it("searches each priority zone for one night of 3-5 star hotels, de-duplicated", async () => {
    const { client, calls } = fake({
      "Midtown Manhattan": [row("a", "A"), row("b", "B")],
      "Penn Station": [row("b", "B"), row("c", "C")],
    });
    const found = await searchPriorityZones(client, "2026-12-31", 2);
    expect(calls).toEqual([
      { action: "search", body: { query: "Midtown Manhattan", checkIn: "2026-12-31", checkOut: "2027-01-01", hotelClass: [3, 4, 5], limit: 40 } },
      { action: "search", body: { query: "Penn Station", checkIn: "2026-12-31", checkOut: "2027-01-01", hotelClass: [3, 4, 5], limit: 40 } },
    ]);
    expect(found.map((h) => `${h.propertyToken}:${h.zone}`)).toEqual(["a:midtown", "b:midtown", "c:penn"]);
  });

  it("adds address and phone from the hotel action", async () => {
    const { client, calls } = fake({ hotel: [row("a", "A", { address: "1 Main St, New York, NY 10001", phone: "(212) 555-0100" })] });
    const [a] = mapGoogleRows([row("a", "A")], "midtown");
    const [detailed] = await hotelDetails(client, [a], "2026-12-11");
    expect(calls[0].body).toEqual({ items: ["a"], checkIn: "2026-12-11", checkOut: "2026-12-12" });
    expect(detailed).toMatchObject({ zone: "midtown", address: "1 Main St, New York, NY 10001", phone: "(212) 555-0100" });
    expect(await hotelDetails(client, [], "2026-12-11")).toEqual([]);
  });
});

// One real googlehotels/hotel answer (five properties, the night of Dec 12, 2026), trimmed: fixtures/googlehotels-hotel.json.
const probe = JSON.parse(fixtureOrEmpty("googlehotels-hotel.json") || '{"checkIn":"","data":[]}') as { checkIn: string; data: Record<string, unknown>[] };
const rowNamed = (name: string) => probe.data.find((r) => String(r.name).startsWith(name))!;
const target = (name: string, over: Partial<OvernightTarget> = {}): OvernightTarget => ({
  hotelId: name.toLowerCase().replace(/\W+/g, "-"),
  name,
  token: String(rowNamed(name)?.propertyToken ?? "missing"),
  ...over,
});
const AT = "2026-12-12T22:48:47.952Z";

describe("tonight's rate from googlehotels/hotel", () => {
  it("reads the property token from a Google Hotels entity URL", () => {
    expect(tokenOf("https://www.google.com/travel/hotels/entity/ChcI2dnH6t3S16AYGgsvZy8xdnFtazhsdhAB")).toBe("ChcI2dnH6t3S16AYGgsvZy8xdnFtazhsdhAB");
    expect(tokenOf("https://www.dayuse.com/hotels/usa/x")).toBeUndefined();
  });

  it.skipIf(!HAS_PAGES)("takes the lowest offer across booking sites, the first listed on a tie", () => {
    const read = overnightFromRow(rowNamed("M Social Hotel New York Downtown"), target("M Social New York Downtown", { token: "x" }), probe.checkIn, AT);
    expect(read.rate).toMatchObject({ date: "2026-12-12", lowest: 458, lowestSite: "Vio.com", currency: "USD", sites: 6, capturedAt: AT });
    expect(read.rate!.ownSite).toBeUndefined();
    expect(read.rate!.url).toBe("https://www.google.com/travel/hotels/entity/ChYIj4SYh8n1gpH2ARoJL20vMGc3MG1mEAE");
  });

  it.skipIf(!HAS_PAGES)("finds the hotel's own website among the offers, named after the property", () => {
    const read = overnightFromRow(rowNamed("Best Western Premier Empire State"), target("Best Western Premier Empire State Hotel"), probe.checkIn, AT);
    expect(read.rate).toMatchObject({ lowest: 342, lowestSite: "Vio.com", ownSite: { site: "Best Western Premier Empire State Hotel", price: 420 } });
  });

  it("names a chain's own site after the brand, or by the booking link's domain", () => {
    const t: OvernightTarget = { hotelId: "h", name: "Moxy NYC Times Square", token: "t", website: "https://www.marriott.com/en-us/hotels/nycox/overview/", brands: ["Moxy", "Marriott"] };
    expect(isOwnSite({ bookingSite: "Marriott" }, t, "Moxy NYC Times Square")).toBe(true);
    expect(isOwnSite({ bookingSite: "Marriott.com" }, t, "Moxy NYC Times Square")).toBe(true);
    expect(isOwnSite({ bookingSite: "Official site", bookingLink: "https://www.marriott.com/reservation/x" }, t, "Moxy NYC Times Square")).toBe(true);
    expect(isOwnSite({ bookingSite: "Wego", bookingLink: "https://www.wego.com/hotels/searches/NYC" }, t, "Moxy NYC Times Square")).toBe(false);
    expect(isOwnSite({ bookingSite: "Booking.com" }, t, "Moxy NYC Times Square")).toBe(false);
  });

  it.skipIf(!HAS_PAGES)("never pairs a rate with a hotel of another name, even when the crawl matched them by place", () => {
    // In the dataset this token sits on "Tribeca Hotel FiDi"; Google says it is a Courtyard on the same block.
    const courtyard = rowNamed("Courtyard by Marriott New York World Trade Center");
    expect(overnightFromRow(courtyard, target("Tribeca Hotel FiDi", { token: "x" }), probe.checkIn, AT)).toEqual({ hotelId: "tribeca-hotel-fidi", missing: "name_differs" });
    expect(sameProperty("M Social Hotel New York Downtown", "M Social New York Downtown")).toBe(true);
    expect(sameProperty("Moxy NYC Times Square", "Moxy Times Square")).toBe(true);
    expect(sameProperty("Moxy NYC Times Square", "Moxy NYC Downtown")).toBe(false);
  });

  it("does not pair a hotel with a neighbour of a sister brand or a sibling property whose words it contains", () => {
    // Every word of the shorter name is in the longer one, but these are different hotels.
    expect(sameProperty("Hilton Garden Inn New York/Times Square Central", "Hilton Times Square")).toBe(false);
    expect(sameProperty("Holiday Inn Express New York City Times Square", "Holiday Inn Times Square")).toBe(false);
    expect(sameProperty("Hampton Inn Manhattan-Times Square North", "Hampton Inn Times Square")).toBe(false);
    // The same brand with filler words, or the brand only in Google's name, is still the same hotel.
    expect(sameProperty("Courtyard by Marriott New York World Trade Center", "Courtyard by Marriott New York World Trade Center Area")).toBe(true);
    expect(sameProperty("The Bernic Hotel, Tapestry Collection by Hilton", "The Bernic Hotel")).toBe(true);
    expect(sameProperty("Hampton Inn Manhattan-Times Square North", "Hampton Inn Times Square North")).toBe(true);
  });

  it.skipIf(!HAS_PAGES)("reports a property with no priced offer as missing a rate", () => {
    const courtyard = rowNamed("Courtyard by Marriott New York World Trade Center");
    expect(overnightFromRow(courtyard, target("Courtyard by Marriott New York World Trade Center Area"), probe.checkIn, AT).missing).toBe("no_rate");
    expect(overnightFromRow({ ...rowNamed("City Club Hotel"), currency: "EUR" }, target("City Club Hotel"), probe.checkIn, AT).missing).toBe("no_rate");
  });

  it.skipIf(!HAS_PAGES)("asks for every target in one call for one night, and reports a property Google did not return", async () => {
    const calls: { action: string; body: Record<string, unknown> }[] = [];
    const client = {
      hasKey: true,
      async integration(_site: string, action: string, body: Record<string, unknown>) {
        calls.push({ action, body });
        return { ok: true, status: 200, data: probe.data, cached: false, ms: 1 };
      },
    } as unknown as StringClient;
    const targets = [target("Moxy NYC Times Square"), target("City Club Hotel"), { hotelId: "gone", name: "Gone Hotel", token: "not-in-answer" }];
    const reads = await readOvernightRates(client, targets, "2026-12-12", AT);
    expect(calls).toEqual([{ action: "hotel", body: { items: [targets[0].token, targets[1].token, "not-in-answer"], checkIn: "2026-12-12", checkOut: "2026-12-13" } }]);
    expect(reads.map((r) => [r.hotelId, r.rate?.lowest ?? r.missing])).toEqual([
      ["moxy-nyc-times-square", 506],
      ["city-club-hotel", 413],
      ["gone", "not_returned"],
    ]);
    expect(await readOvernightRates(client, [], "2026-12-12", AT)).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it.skipIf(!HAS_PAGES)("fails loudly when Google Hotels does not answer, so the step is marked as an error", async () => {
    const client = { hasKey: true, integration: async () => ({ ok: false, status: 400, data: null, cached: false, ms: 1 }) } as unknown as StringClient;
    await expect(readOvernightRates(client, [target("City Club Hotel")], "2026-12-12", AT)).rejects.toThrow(/answered 400/);
  });
});
