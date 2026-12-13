import { describe, expect, it } from "vitest";
import type { Listing, NapprInventory } from "../../shared/types";
import {
  allFixtureListings,
  HAS_LISTING_PAGES,
  dayuseListings,
  daybreakListings,
  napprListings,
} from "./fixture-listings.test-helper";
import { ROOM_PLATFORMS, UNNAMED_AGGREGATOR } from "../../shared/constants";
import type { CompetitorId } from "../../shared/types";
import { buildDemoInventory, NAPPR_ORIGIN } from "../adapters/nappr";
import { assignZone, detectBrand, isMotel, matchListings, nameKey, normalizeName, parseNapprProviders, resolveHotels } from "./index";

/** Every platform Nappr could get a hotel through, so no test singles one out. */
const SUPPLIERS: CompetitorId[] = ROOM_PLATFORMS.filter((p) => p !== "direct");

describe("normalizeName", () => {
  it.each([
    ["The Draper Tapestry Collection By Hilton", "draper"],
    ["The Draper New York, Tapestry Collection by Hilton", "draper"],
    ["Courtyard By Marriott New York JFK Airport", "courtyard jfk airport"],
    ["Courtyard New York JFK Airport", "courtyard jfk airport"],
    ["Le Méridien New York, Central Park", "le meridien central park"],
    ["Holiday Inn New York City - Times Square By IHG", "holiday inn times square"],
    ["Holiday Inn Wall Street, an IHG Hotel", "holiday inn wall street"],
    ["Hampton Inn Manhattan - Times Square South", "hampton inn times square south"],
    ["Romer Hell's Kitchen", "romer hells kitchen"],
    ["Hotel 57", "57"],
    ["The Hotel", "the hotel"],
  ])("%s -> %s", (name, expected) => {
    expect(normalizeName(name)).toBe(expected);
  });
});

describe("detectBrand", () => {
  it.each([
    ["TRYP By Wyndham Times Square South", "TRYP", "Wyndham", "franchise"],
    ["Hilton Garden Inn Midtown East", "Hilton Garden Inn", "Hilton", "franchise"],
    ["New York Hilton Midtown", "Hilton", "Hilton", "managed_chain"],
    ["The Bernic Hotel New York City, Tapestry Collection By Hilton", "Tapestry Collection", "Hilton", "soft_brand"],
    ["Aiden By Best Western Newark Airport", "Aiden", "Best Western", "soft_brand"],
    ["Courtyard By Marriott Long Island City/New York Manhattan View", "Courtyard", "Marriott", "franchise"],
    ["Hyatt Regency Times Square", "Hyatt Regency", "Hyatt", "managed_chain"],
    ["Romer Hell's Kitchen", undefined, undefined, "independent"],
  ])("%s", (name, brandName, parent, kind) => {
    expect(detectBrand(name).brand).toEqual({ name: brandName, parent, kind });
  });

  it("falls back to the platform's chain string when the name has no brand", () => {
    expect(detectBrand("The Bernic Hotel", [{ chain: "TAPESTRY COLLECTION", group: "HILTON WORLDWIDE" }]).brand.name).toBe(
      "Tapestry Collection",
    );
    expect(detectBrand("Red Roof Plus 3rd Avenue Brooklyn", [{ chain: "OTHER" }]).brand.name).toBe("Red Roof");
    expect(detectBrand("Essence Express Wayne", [{ chain: "ESSENCE", group: "ESSENCE HOTEL AND APARTMENTS" }]).brand.kind).toBe(
      "unknown",
    );
  });

  it("flags motels by name or category", () => {
    expect(isMotel("Sunrise Motel Queens")).toBe(true);
    expect(isMotel("Motel 6 Elizabeth")).toBe(true);
    expect(isMotel("Rodeway Inn Meadowlands", ["Motel"])).toBe(true);
    expect(isMotel("Hotel Motelli")).toBe(false);
  });
});

/** Coordinates from the fixtures (HotelsByDay data-lt/data-lg, Dayuse position). */
const side = (name: string, lat?: number, lng?: number, chain?: string) => ({ key: nameKey(name, [{ chain }]), lat, lng });

describe("matchListings: real name pairs", () => {
  it.each([
    ["The Draper Tapestry Collection By Hilton", "The Draper New York, Tapestry Collection by Hilton"],
    ["Courtyard By Marriott New York JFK Airport", "Courtyard New York JFK Airport"],
    ["Le Méridien New York, Central Park", "Le Meridien New York Central Park"],
    ["Hampton Inn Times Square South", "Hampton Inn Manhattan - Times Square South"],
    ["Hilton Garden Inn Queens/JFK Airport", "Hilton Garden Inn Queens - JFK Airport"],
    ["Holiday Inn Wall Street", "Holiday Inn Wall Street, an IHG Hotel"],
    ["Nu Hotel - Brooklyn", "Nu Hotel Brooklyn"],
    ["DoubleTree by Hilton New York LaGuardia", "DoubleTree by Hilton New York LaGuardia Airport"],
    ["Wyndham Garden Chinatown NYC", "Wyndham Garden Chinatown"],
  ])("merges by name alone: %s ~ %s", (a, b) => {
    expect(matchListings(side(a), side(b)).confidence).toBeGreaterThan(0);
  });

  it.each([
    ["The Tillary Hotel", 40.6965268, -73.9844646, "The Tillary Hotel Brooklyn", 40.6965322, -73.984383],
    ["BKWAY HOTEL", 40.6797558, -73.8776235, "Bkway Hotel Brooklyn", 40.6797558, -73.8776235],
    ["Hilton Garden Inn Midtown East", 40.7566657, -73.9694679, "Hilton Garden Inn New York / Manhattan Midtown East", 40.7566332, -73.9694371],
  ])("merges with coordinate support: %s ~ %s", (a, alat, alng, b, blat, blng) => {
    const m = matchListings(side(a, alat, alng), side(b, blat, blng));
    expect(m.confidence).toBeGreaterThanOrEqual(0.7);
  });

  it("uses the platform chain to see that 'The Bernic Hotel' is the Tapestry property", () => {
    const hbd = side("The Bernic Hotel New York City, Tapestry Collection By Hilton", 40.754406, -73.972599);
    const dayuse = side("The Bernic Hotel", 40.7544191, -73.9726561, "TAPESTRY COLLECTION");
    expect(matchListings(hbd, dayuse).confidence).toBeGreaterThan(0.9);
  });

  it.each([
    ["Best Western Premier Empire State Hotel", 40.7454007, -73.9854761, "Best Western Premier Herald Square", 40.7503145, -73.9857187],
    ["Hampton Inn Times Square South", 40.7561916, -73.9928887, "La Quinta Times Square South", 40.755584, -73.9929977],
    ["Hampton Inn Times Square South", 40.7561916, -73.9928887, "TRYP By Wyndham Times Square South", 40.7537741, -73.9946268],
    ["La Quinta Times Square South", 40.755584, -73.9929977, "TRYP By Wyndham Times Square South", 40.7537741, -73.9946268],
    ["M Social Hotel Times Square", 40.7628016, -73.9836985, "M Social New York Downtown", 40.7114035, -74.0102252],
    ["Moxy NYC Times Square", 40.7523153, -73.9891286, "Moxy NYC Downtown", 40.7108154, -74.0078857],
    ["Moxy NYC Times Square", 40.7523153, -73.9891286, "Moxy NYC Chelsea", 40.7464653, -73.9909617],
    ["Moxy NYC Downtown", 40.7108154, -74.0078857, "Moxy NYC Chelsea", 40.7464653, -73.9909617],
    ["Holiday Inn New York City - Times Square By IHG", 40.7552389, -73.9917492, "Holiday Inn Manhattan 6th Ave - Chelsea", 40.7454176, -73.9922483],
    ["Holiday Inn New York City - Times Square By IHG", 40.7552389, -73.9917492, "Holiday Inn Wall Street", 40.7089843, -74.0091597],
    ["Holiday Inn Manhattan 6th Ave - Chelsea", 40.7454176, -73.9922483, "Holiday Inn Wall Street", 40.7089843, -74.0091597],
    ["Hilton Garden Inn New York/West 35th Street", 40.750364, -73.9864962, "Hilton Garden Inn Midtown East", 40.7566657, -73.9694679],
    ["Hilton Garden Inn New York/West 35th Street", 40.750364, -73.9864962, "Hilton Garden Inn Queens/JFK Airport", 40.6657371, -73.8062946],
    ["Hilton Garden Inn Midtown East", 40.7566657, -73.9694679, "Hilton Garden Inn Queens/JFK Airport", 40.6657371, -73.8062946],
    ["Courtyard By Marriott New York JFK Airport", 40.6672478, -73.7942091, "Marriott New York JFK Airport", 40.6702763, -73.7637384],
    ["New York Hilton Midtown", 40.7622752, -73.9792037, "Hilton New York Times Square", 40.7564269, -73.9888338],
    ["Aliz Hotel Times Square", 40.7561929, -73.991734, "Hampton Inn Times Square South", 40.7561916, -73.9928887],
    ["Phoenix Hotel Brooklyn Sunset Park", 40.6510853, -74.0033294, "Knights Inn Brooklyn Sunset Park", undefined, undefined],
  ])("never merges %s / %s", (a, alat, alng, b, blat, blng) => {
    expect(matchListings(side(a, alat, alng), side(b, blat, blng)).confidence).toBe(0);
  });

  it("never merges name-only near misses", () => {
    expect(matchListings(side("TRYP By Wyndham Times Square South"), side("TRYP by Wyndham New York City Times Square-Midtown")).confidence).toBe(0);
    expect(matchListings(side("Hotel 57"), side("Hotel 38, Tapestry Collection by Hilton")).confidence).toBe(0);
  });

  it("merges identical, distinctive names that platforms geocode up to 5 km apart (Marriott New York JFK Airport)", () => {
    const dayuse = side("Marriott New York JFK Airport", 40.6702763, -73.7637384);
    const daybreak = side("Marriott New York JFK Airport", 40.6673956, -73.796599);
    const m = matchListings(dayuse, daybreak);
    expect(m.distanceM).toBeGreaterThan(2700);
    expect(m.confidence).toBeGreaterThan(0.6);
    expect(m.confidence).toBeLessThan(0.75);
  });

  it("never merges identical names beyond 5 km, or a bare brand name beyond 600 m", () => {
    expect(matchListings(side("Marriott New York JFK Airport", 40.6702763, -73.7637384), side("Marriott New York JFK Airport", 40.72, -73.84)).confidence).toBe(0);
    expect(matchListings(side("Sleep Inn", 40.67, -73.76), side("Sleep Inn", 40.68, -73.78)).confidence).toBe(0);
  });

  it("ignores a trailing 'near <landmark>' when the rest of the name is distinctive (Hotel Opus Bronx)", () => {
    const m = matchListings(side("Hotel Opus Bronx", 40.876950685968374, -73.83926439999999), side("Hotel OPUS Bronx Near Bay Plaza Mall", 40.8769533, -73.8392669));
    expect(m.confidence).toBeGreaterThan(0.9);
    expect(matchListings(side("Hotel Opus Bronx"), side("Hotel OPUS Bronx Near Bay Plaza Mall")).confidence).toBeGreaterThan(0);
    // Only brand and place words before "near": the landmark is what identifies the hotel, so it stays.
    expect(nameKey("Super 8 by Wyndham Bronx Near Stadium").tokens).toContain("stadium");
  });

  it("keeps Millennium Hotel Broadway (145 W 44th) and Millennium Hotel Premier (133 W 44th) apart: one platform lists both, at two addresses and prices", () => {
    const broadway = { ...side("Millennium Hotel Broadway Times Square", 40.757156, -73.9846799), address: "145 W 44th St" };
    const premier = { ...side("Millennium Hotel Premier Times Square", 40.7569321, -73.9843791), address: "133 W 44th St" };
    expect(matchListings(broadway, premier).confidence).toBe(0);
    expect(matchListings(side("Millennium Hotel Broadway Times Square", 40.757156, -73.9846799), side("Millennium Hotel Premier Times Square", 40.7569321, -73.9843791)).confidence).toBe(0);
  });

  it("vetoes different street numbers", () => {
    const a = { key: nameKey("Hotel Hendricks"), address: "25 W 38th St" };
    const b = { key: nameKey("Hotel Hendricks"), address: "71 W 38th St" };
    expect(matchListings(a, b).confidence).toBe(0);
  });
});

describe("assignZone", () => {
  it.each([
    ["Penn Station", 40.7506, -73.9935, "penn"],
    ["AC Hotel Times Square (600 m from Penn)", 40.7555076, -73.9900611, "penn"],
    ["Knickerbocker, Times Square", 40.7555831, -73.9862701, "midtown"],
    ["Le Méridien Central Park", 40.7646176, -73.9785138, "midtown"],
    ["Tribeca Hotel FiDi", 40.7084425, -74.0136594, "fidi"],
    ["Courtyard JFK", 40.6672478, -73.7942091, "jfk"],
    ["Astoria Inn LaGuardia", 40.7682039, -73.9116822, "lga"],
    ["DoubleTree Long Island City (Midtown latitude, across the river)", 40.7585552, -73.9434101, "queens"],
    ["Hyatt Union Square", 40.7333727, -73.9902484, "manhattan_other"],
    ["Hilton Brooklyn", 40.6894248, -73.9881249, "brooklyn"],
    ["BKWAY Hotel, Cypress Hills", 40.6797558, -73.8776235, "brooklyn"],
    ["Hotel 365 Bronx", 40.8151886, -73.9283815, "bronx"],
    ["DoubleTree Jersey City", 40.7236252, -74.0367752, "nj"],
    ["Crowne Plaza Englewood", 40.8838477, -73.984613, "nj"],
    ["Homewood Suites Cranford", 40.6410092, -74.2875743, "nj"],
  ])("%s -> %s", (_label, lat, lng, zone) => {
    const z = assignZone({ lat, lng });
    expect(z.id).toBe(zone);
    expect(z.basis).toBe("coordinates");
  });

  it("lists the nearest anchor of each kind, closest first", () => {
    const z = assignZone({ lat: 40.6672478, lng: -73.7942091 });
    expect(z.anchors[0]).toMatchObject({ kind: "airport", name: "JFK Airport" });
    expect(new Set(z.anchors.map((a) => a.kind)).size).toBe(z.anchors.length);
    expect(z.anchors.map((a) => a.distanceM)).toEqual([...z.anchors.map((a) => a.distanceM)].sort((a, b) => a - b));
  });

  it.each([
    [{ neighborhood: "Hell's Kitchen" }, "midtown", "neighborhood"],
    [{ neighborhood: "Financial District" }, "fidi", "neighborhood"],
    [{ address: "49-53 Ann St, New York, NY" }, "other", "unknown"],
    [{ zip: "10001 " }, "penn", "zip"],
    [{ zip: "11430" }, "jfk", "zip"],
    [{ zip: "11201" }, "brooklyn", "zip"],
    [{ address: "130 Main St, Long Island City, NY" }, "queens", "address"],
    [{ address: "155 E 50th St", city: "New York" }, "midtown", "address"],
    [{ address: "145 West 44th Street", zip: "10036" }, "midtown", "address"],
    [{ address: "345 West 35th Street", city: "New York" }, "penn", "address"],
    [{ address: "25 W 38th St", zip: "10018" }, "midtown", "address"],
    [{ address: "120 E 14th St", city: "Manhattan" }, "manhattan_other", "address"],
    [{ address: "1 United Nations Plaza", city: "New York" }, "midtown", "address"],
    [{ address: "830 E 50th St", city: "Brooklyn" }, "brooklyn", "address"],
    [{ address: "135-25 142nd Street", city: "New York City", zip: "11436" }, "jfk", "zip"],
  ])("falls back to text: %j", (place, zone, basis) => {
    const z = assignZone(place);
    expect([z.id, z.basis]).toEqual([zone, basis]);
  });
});

describe.skipIf(!HAS_LISTING_PAGES)("resolveHotels on the saved public pages", () => {
  const listings = HAS_LISTING_PAGES ? allFixtureListings() : [];
  const hotels = resolveHotels(listings, null);
  const find = (platform: string, id: string) =>
    hotels.find((h) => h.presence.some((p) => p.platform === platform && p.platformHotelId === id));

  it("collapses HotelsByDay's duplicate cards into one hotel each", () => {
    for (const name of ["New York Hilton Midtown", "Hilton Brooklyn New York"]) {
      expect(hotels.filter((h) => h.name === name)).toHaveLength(1);
    }
    expect(hotels.filter((h) => h.presence.some((p) => p.platform === "hotelsbyday"))).toHaveLength(78);
  });

  it("marks every Nappr card's hotel as on Nappr, naming no supplier when the deployment maps no codes", () => {
    for (const n of napprListings()) {
      const hotel = hotels.find((h) => h.presence.some((p) => p.platform === "nappr" && p.platformHotelId === n.platformHotelId));
      expect(hotel?.napprStatus).toBe("via_aggregator");
      expect(hotel?.napprVia).toBeUndefined();
    }
    const draper = find("hotelsbyday", "1561");
    expect(draper?.presence.map((p) => p.platform)).toEqual(["nappr", "dayuse", "hotelsbyday"]);
  });

  it("keeps hotels that are on competitors but not on Nappr as not_on_nappr", () => {
    const aliz = hotels.find((h) => h.name === "Aliz Hotel Times Square");
    expect(aliz?.napprStatus).toBe("not_on_nappr");
    expect(aliz?.presence.map((p) => p.platform)).toEqual(["dayuse"]);
  });

  it("merges the same property across Dayuse, HotelsByDay and DayBreak", () => {
    const hampton = find("hotelsbyday", "896");
    expect(hampton?.presence.map((p) => p.platform)).toEqual(["nappr", "dayuse", "hotelsbyday", "daybreak"]);
    const bernic = find("hotelsbyday", "3026");
    expect(bernic?.presence.map((p) => p.platform)).toEqual(["dayuse", "hotelsbyday", "daybreak"]);
  });

  it("resolves the 227 public cards into 124 hotels, 30 of them sold on two or more competitors", () => {
    expect(daybreakListings()).toHaveLength(20);
    expect(dayuseListings()).toHaveLength(50);
    expect(listings).toHaveLength(227);
    expect(hotels).toHaveLength(124);
    const multi = hotels.filter((h) => h.presence.filter((p) => p.platform !== "nappr").length >= 2);
    expect(multi).toHaveLength(30);
    for (const h of multi) expect(h.matchConfidence).toBeGreaterThanOrEqual(0.8);
  });

  it("produces stable, URL-safe, unique ids independent of input order", () => {
    const ids = hotels.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
    const reversed = resolveHotels([...listings].reverse(), null).map((h) => h.id);
    expect(reversed).toEqual(ids);
    expect(find("hotelsbyday", "1561")?.id).toBe("draper-manhattan");
  });
});

describe("resolveHotels merge rules", () => {
  const at = "2026-12-11T12:00:00.000Z";
  const listing = (over: Partial<Listing> & Pick<Listing, "platform" | "platformHotelId" | "name">): Listing => ({
    url: `https://example.test/${over.platform}/${over.platformHotelId}`,
    slots: [],
    offers: [],
    capturedAt: at,
    via: "fetch",
    ...over,
  });

  it("merges duplicate cards' windows and keeps the lower sane price", () => {
    const hotels = resolveHotels(
      [
        listing({
          platform: "hotelsbyday",
          platformHotelId: "2347",
          name: "New York Hilton Midtown",
          lat: 40.7622752,
          lng: -73.9792037,
          fromPrice: 10,
          slots: [{ start: "11:00", end: "15:00", durationMin: 240 }],
        }),
        listing({
          platform: "hotelsbyday",
          platformHotelId: "3279",
          name: "New York Hilton Midtown",
          lat: 40.7622437,
          lng: -73.9792008,
          fromPrice: 189,
          slots: [{ start: "09:00", end: "17:00", durationMin: 480 }],
        }),
      ],
      null,
    );
    expect(hotels).toHaveLength(1);
    const hbd = hotels[0].presence[0];
    expect(hbd.fromPrice).toBe(189);
    expect(hbd.slots.map((s) => s.start)).toEqual(["09:00", "11:00"]);
  });

  it("prefers the rating with the most reviews and records its source", () => {
    const [h] = resolveHotels(
      [
        listing({ platform: "hotelsbyday", platformHotelId: "740", name: "AC Hotel New York Times Square", rating: 4.4, reviewCount: 1853 }),
        listing({ platform: "dayuse", platformHotelId: "1", name: "AC Hotel New York Times Square", rating: 4.6, reviewCount: 120 }),
      ],
      null,
    );
    expect([h.rating, h.reviewCount, h.ratingSource]).toEqual([4.4, 1853, "hotelsbyday"]);
  });

  it.each(SUPPLIERS)("sets Nappr status from inventory: direct contract vs a supplying site (%s)", (supplier) => {
    const inventory: NapprInventory = {
      mode: "private",
      capturedAt: at,
      hotels: [
        { hotelId: "740", name: "AC Hotel New York Times Square", source: supplier, slots: [], offers: [], fromPrice: 199 },
        { hotelId: "D1", name: "Fictional Direct Partner Hotel", source: "nappr", slots: [], offers: [] },
      ],
    };
    const hotels = resolveHotels(
      [
        listing({ platform: supplier, platformHotelId: "740", name: "AC Hotel New York Times Square", fromPrice: 229 }),
        listing({ platform: supplier === "dayuse" ? "daybreak" : "dayuse", platformHotelId: "9", name: "Fictional Direct Partner Hotel" }),
        listing({ platform: supplier === "dayuse" ? "daybreak" : "dayuse", platformHotelId: "10", name: "Fictional Unlisted Hotel" }),
      ],
      inventory,
    );
    const status = Object.fromEntries(hotels.map((h) => [h.name, [h.napprStatus, h.napprVia ?? null]]));
    expect(status).toEqual({
      "AC Hotel New York Times Square": ["via_aggregator", supplier],
      "Fictional Direct Partner Hotel": ["direct", null],
      "Fictional Unlisted Hotel": ["not_on_nappr", null],
    });
    const ac = hotels.find((h) => h.name === "AC Hotel New York Times Square");
    expect(ac?.presence.find((p) => p.platform === "nappr")?.fromPrice).toBe(199);
  });

  it("merges the Dayuse and DayBreak 'Marriott New York JFK Airport' into one JFK hotel", () => {
    const hotels = resolveHotels(
      [
        listing({ platform: "dayuse", platformHotelId: "18030", name: "Marriott New York JFK Airport", lat: 40.6702763, lng: -73.7637384, fromPrice: 179 }),
        listing({ platform: "daybreak", platformHotelId: "17123", name: "Marriott New York JFK Airport", address: "135-25 142nd Street", zip: "11436", lat: 40.6673956, lng: -73.796599, fromPrice: 179 }),
        listing({ platform: "dayuse", platformHotelId: "9949", name: "Courtyard by Marriott New York JFK Airport", lat: 40.6672478, lng: -73.7942091, chain: "COURTYARD" }),
      ],
      null,
    );
    expect(hotels).toHaveLength(2);
    const marriott = hotels.find((h) => h.name === "Marriott New York JFK Airport");
    expect(marriott?.presence.map((p) => p.platform)).toEqual(["dayuse", "daybreak"]);
    expect(marriott?.zone.id).toBe("jfk");
  });

  it("zones a hotel with no coordinates or address from a place in its name (Millennium Hilton One UN Plaza)", () => {
    const [h] = resolveHotels([listing({ platform: "resortpass", platformHotelId: "m", name: "Millennium Hilton New York One UN Plaza", city: "New York", state: "NY" })], null);
    expect(h.zone.id).toBe("midtown");
  });

  it.each(SUPPLIERS)("keeps inventory hotels that match no listing as hotels of their own (%s)", (supplier) => {
    const hotels = resolveHotels([], {
      mode: "private",
      capturedAt: at,
      hotels: [{ hotelId: "5", name: "Fictional Inventory Hotel", source: supplier, slots: [], offers: [], lat: 40.71, lng: -74.009 }],
    });
    expect(hotels).toHaveLength(1);
    expect(hotels[0]).toMatchObject({ napprStatus: "via_aggregator", napprVia: supplier, zone: { id: "fidi" } });
  });

  it("keeps an inventory row from an unnamed aggregator on Nappr via an aggregator, naming none", () => {
    const [h] = resolveHotels([], {
      mode: "private",
      capturedAt: at,
      hotels: [{ hotelId: "5", name: "Fictional Inventory Hotel", source: UNNAMED_AGGREGATOR, slots: [], offers: [], lat: 40.71, lng: -74.009 }],
    });
    expect(h.napprStatus).toBe("via_aggregator");
    expect(h.napprVia).toBeUndefined();
  });
});

describe("Nappr provider codes", () => {
  const at = "2026-12-11T12:00:00.000Z";
  const card = (id: string, name: string, code = "7"): Listing => ({
    platform: "nappr",
    platformHotelId: id,
    name,
    url: `${NAPPR_ORIGIN}/hotel/${id}/${code}/us/new-york-ny-usa/hotel-example?date=2026-12-12`,
    slots: [],
    offers: [],
    capturedAt: at,
    via: "browser",
  });
  const own = (platform: Listing["platform"], id: string, name: string): Listing => ({
    platform,
    platformHotelId: id,
    name,
    url: `https://listing.example/${platform}/${id}`,
    slots: [],
    offers: [],
    capturedAt: at,
    via: "fetch",
  });

  it("parses DAYBOOK_NAPPR_PROVIDERS, ignoring unknown platforms, Nappr itself and malformed entries", () => {
    const raw = SUPPLIERS.map((p, i) => `${i}=${p}`).join(", ");
    expect(parseNapprProviders(raw)).toEqual(Object.fromEntries(SUPPLIERS.map((p, i) => [String(i), p])));
    expect(parseNapprProviders(undefined)).toEqual({});
    expect(parseNapprProviders("")).toEqual({});
    expect(parseNapprProviders("1=nowhere,2=nappr,=dayuse,3,4=")).toEqual({});
  });

  it.each(SUPPLIERS)("with a mapping to %s: fills napprVia and joins the Nappr card to that platform's card on the shared id", (supplier) => {
    const providers = parseNapprProviders(`7=${supplier}`);
    // Differently worded names: the shared id joins them, sanity-checked by name.
    const hotels = resolveHotels([card("555", "Hotel Example Midtown"), own(supplier, "555", "The Example, Midtown Manhattan")], null, providers);
    expect(hotels).toHaveLength(1);
    expect(hotels[0]).toMatchObject({ napprStatus: "via_aggregator", napprVia: supplier });
    expect(hotels[0].presence.map((p) => p.platform).sort()).toEqual(["nappr", supplier].sort());
  });

  it.each(SUPPLIERS)("without a mapping, a Nappr card is matched by name like any other and names no aggregator (%s listing)", (platform) => {
    const hotels = resolveHotels([card("555", "Hotel Example Midtown"), own(platform, "555", "Hotel Example Midtown")], null);
    expect(hotels).toHaveLength(1);
    expect(hotels[0].napprStatus).toBe("via_aggregator");
    expect(hotels[0].napprVia).toBeUndefined();
    const unjoined = resolveHotels([card("555", "Hotel Example Midtown"), own(platform, "555", "The Example, Midtown Manhattan")], null);
    expect(unjoined.find((h) => h.presence.some((p) => p.platform === "nappr"))?.napprVia).toBeUndefined();
  });

  it("buildDemoInventory and resolveHotels together: a mapped code names the aggregator, an unmapped one does not", () => {
    for (const supplier of SUPPLIERS) {
      const listings = [card("555", "Hotel Example Midtown"), own(supplier, "555", "Hotel Example Midtown")];
      const providers = parseNapprProviders(`7=${supplier}`);
      const mapped = resolveHotels(listings, buildDemoInventory([listings[0]], providers), providers);
      expect(mapped.map((h) => h.napprVia)).toEqual([supplier]);
      const unmapped = resolveHotels(listings, buildDemoInventory([listings[0]]));
      expect(unmapped.map((h) => [h.napprStatus, h.napprVia])).toEqual([["via_aggregator", undefined]]);
    }
  });
});
