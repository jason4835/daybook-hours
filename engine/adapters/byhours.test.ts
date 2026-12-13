import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StringClient } from "../types";
import {
  byhoursAddress,
  byhoursApiExtras,
  byhoursDetail,
  byhoursMergeDetail,
  byhoursSearchListings,
  byhoursStatedTotal,
  crawlByhours,
  mergeByhours,
  parseByhours,
  parseByhoursAll,
  parseByhoursDom,
  parseSavedByhours,
} from "./byhours";
import { fixture, fixtureOrEmpty, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("byhours-listing.html", "byhours-search.json");

const at = "2026-12-11T20:00:00.000Z";
const html = fixtureOrEmpty("byhours-listing.html");

describe.skipIf(!HAS_PAGES)("BYHOURS rendered list", () => {
  const listings = parseByhours(html, [], at);

  it("reads every row", () => {
    expect(listings.map((l) => l.name)).toEqual([
      "Da Vinci Hotel",
      "Liberty View Brooklyn Hotel",
      "Best Western Plus Newark Airport West",
      "Astoria Inn LaGuardia Hotel",
      "Best Western Premier Herald Square",
      "Moxy NYC Downtown",
      "Best Western Premier Empire State Hotel",
      "La Quinta Times Square South",
    ]);
  });

  it("maps a row: id from the URL, stars from the icons, window and from-price", () => {
    expect(listings[0]).toEqual({
      platform: "byhours",
      platformHotelId: "29328",
      name: "Da Vinci Hotel",
      url: "https://www.byhours.com/en/da-vinci-hotel-29328.html",
      city: "New York City",
      stars: 4,
      slots: [{ start: "11:30", end: "14:30", durationMin: 180 }],
      offers: [],
      fromPrice: 79.05,
      currency: "USD",
      capturedAt: at,
      via: "browser",
    });
  });
});

describe("BYHOURS stated total", () => {
  it.skipIf(!HAS_PAGES)("reads 'View the 12 hotels' and says only 8 of them were rendered", () => {
    expect(byhoursStatedTotal(html)).toBe(12);
    expect(byhoursDetail(html, 8)).toBe("8 of 12 hotels (the rest load on scroll)");
    expect(byhoursDetail(html, 12)).toBe("12 hotels");
    expect(byhoursDetail("<p>no total</p>", 3)).toBe("3 hotels");
  });
});

describe("BYHOURS API capture (shape unverified)", () => {
  it.skipIf(!HAS_PAGES)("adds coordinates, address and ratings for matching ids, whatever the nesting", () => {
    const payload = {
      data: {
        hotels: [
          { id: 29328, name: "Da Vinci Hotel", latitude: "40.7637", longitude: -73.9836, address: "244 W 56th St", rating: 8.6, reviews_count: 120 },
          { hotel_id: 1, name: "Unlisted", location: { lat: 1, lng: 2 } },
        ],
      },
    };
    const [first] = parseByhours(html, [payload], at);
    expect(first).toMatchObject({ lat: 40.7637, lng: -73.9836, address: "244 W 56th St", rating: 4.3, reviewCount: 120 });
    expect(byhoursApiExtras([payload]).get("1")).toMatchObject({ lat: 1, lng: 2 });
  });

  it.skipIf(!HAS_PAGES)("never throws on unexpected shapes and then adds nothing", () => {
    const odd: unknown[] = [null, 42, "text", [[[]]], { id: "x", name: 5 }, { results: { a: { b: { c: {} } } } }];
    const cyclic: Record<string, unknown> = { id: 29328, name: "Da Vinci Hotel" };
    cyclic.self = cyclic;
    expect(() => parseByhours(html, [...odd, cyclic], at)).not.toThrow();
    expect(parseByhours(html, odd, at)).toEqual(parseByhours(html, [], at));
  });
});

describe("crawlByhours", () => {
  it.skipIf(!HAS_PAGES)("scrolls until the row count stops growing and keeps the API responses the scroll triggers", async () => {
    const counts = [8, 12, 12, 12];
    let wheels = 0;
    let onResponse: ((res: unknown) => void) | undefined;
    const page = {
      on: (_event: string, fn: (res: unknown) => void) => void (onResponse = fn),
      goto: async () => undefined,
      waitForSelector: async () => undefined,
      waitForLoadState: async () => undefined,
      waitForTimeout: async () => undefined,
      locator: () => ({
        count: async () => counts[Math.min(wheels, counts.length - 1)],
        last: () => ({ scrollIntoViewIfNeeded: async () => undefined, boundingBox: async () => ({ x: 0, y: 500, width: 300, height: 100 }) }),
      }),
      evaluate: async () => undefined,
      mouse: {
        move: async () => undefined,
        wheel: async () => {
          wheels++;
          onResponse?.({
            ok: () => true,
            url: () => `https://www.byhours.com/api/search?page=${wheels}`,
            json: async () => ({ hotels: [{ id: 1, name: "x" }] }),
          });
        },
      },
      content: async () => html,
    };
    const client = { browser: async (_o: unknown, fn: (s: { page: unknown }) => Promise<unknown>) => fn({ page }) };
    const out = await crawlByhours(client as unknown as StringClient, { capturedAt: at });
    expect(wheels).toBe(2);
    expect(out.listings.length).toBe(8);
    expect(out.detail).toMatch(/; 2 data responses read/);
  });

  it.skipIf(!HAS_PAGES)("stops scrolling after a bounded number of tries", async () => {
    let wheels = 0;
    const page = {
      on: () => undefined,
      goto: async () => undefined,
      waitForSelector: async () => undefined,
      waitForLoadState: async () => undefined,
      waitForTimeout: async () => undefined,
      locator: () => ({
        count: async () => 8 + wheels,
        last: () => ({ scrollIntoViewIfNeeded: async () => undefined, boundingBox: async () => null }),
      }),
      evaluate: async () => undefined,
      mouse: { move: async () => undefined, wheel: async () => void wheels++ },
      content: async () => html,
    };
    const client = { browser: async (_o: unknown, fn: (s: { page: unknown }) => Promise<unknown>) => fn({ page }) };
    await crawlByhours(client as unknown as StringClient, { capturedAt: at });
    expect(wheels).toBe(15);
  });
});

describe.skipIf(!HAS_PAGES)("the page's own search response", () => {
  const search = JSON.parse(fixtureOrEmpty("byhours-search.json") || "{}") as { url: string; body: unknown };
  const data = byhoursSearchListings([search], at);

  it("is scrubbed and holds every available hotel", () => {
    expect(JSON.stringify(search).toLowerCase()).not.toContain("commission");
    expect(data).toHaveLength(11);
    expect(new Set(data.map((l) => l.platformHotelId)).size).toBe(11);
  });

  it("reads id, name, street, ZIP, coordinates, stars, windows and prices", () => {
    const davinci = data.find((l) => l.platformHotelId === "29328")!;
    expect(davinci).toMatchObject({
      platform: "byhours",
      name: "Da Vinci Hotel",
      url: "https://www.byhours.com/en/da-vinci-hotel-29328.html",
      address: "244 West 56th Street",
      zip: "10019",
      lat: 40.7656037,
      lng: -73.9830226,
      stars: 4,
      fromPrice: 79.05,
      currency: "USD",
      via: "browser",
    });
    expect(davinci.slots).toEqual([
      { start: "11:00", end: "14:00", durationMin: 180 },
      { start: "11:30", end: "14:30", durationMin: 180 },
    ]);
    expect(davinci.offers.map((o) => [o.slot.start, o.price, o.roomName, o.date])).toEqual([
      ["11:00", 79.05, "Double Room", "2026-12-12"],
      ["11:30", 79.05, "Double Room", "2026-12-12"],
    ]);
  });

  it("reads 6-hour stays and leaves out stays longer than a day stay", () => {
    const six = data.find((l) => l.platformHotelId === "29331")!;
    expect(six.slots.map((s) => `${s.start}-${s.end}`)).toEqual(["09:00-15:00", "09:30-15:30", "10:00-16:00", "10:30-16:30"]);
    expect(six.fromPrice).toBe(129.79);
    for (const l of data) expect(l.slots.every((s) => s.durationMin <= 12 * 60)).toBe(true);
  });

  it("keeps nothing it should not: no taxes, stock, payment or exchange fields", () => {
    const json = JSON.stringify(data);
    for (const word of ["num_rooms", "tax", "tpv", "exchange", "base_price", "commission"]) expect(json).not.toContain(word);
  });

  it("splits the localised address", () => {
    expect(byhoursAddress("Da Vinci Hotel, 244 West 56th Street, Nueva York, Nueva York 10019, Estados Unidos de América", "Da Vinci Hotel")).toEqual({
      address: "244 West 56th Street",
      zip: "10019",
    });
    expect(byhoursAddress(undefined, "x")).toEqual({});
  });
});

describe.skipIf(!HAS_PAGES)("merging the search response with the rendered rows", () => {
  const search = JSON.parse(fixtureOrEmpty("byhours-search.json") || "{}") as { url: string; body: unknown };

  it("payload only", () => {
    const parsed = parseByhoursAll("<html></html>", [search], at);
    expect(parsed).toMatchObject({ fromData: 11, rendered: 0, domOnly: 0 });
    expect(parsed.listings).toHaveLength(11);
    expect(byhoursMergeDetail("<html></html>", parsed)).toBe("11 of 11 hotels: 11 from the page's own data responses, 0 rendered in its list");
  });

  it("DOM only (the saved page, or no responses)", () => {
    const parsed = parseByhoursAll(html, [], at);
    expect(parsed).toMatchObject({ fromData: 0, rendered: 8, domOnly: 8 });
    expect(parsed.listings).toEqual(parseByhoursDom(html, at));
    expect(byhoursMergeDetail(html, parsed)).toBe("8 of 12 hotels (the rest load on scroll)");
  });

  it("both, with overlap: data first, rows fill gaps, rows the data lacks are kept", () => {
    const parsed = parseByhoursAll(html, [search], at);
    // 7 of the 8 rows on Dec 11 are in the response; La Quinta Times Square South is only in the list.
    expect(parsed).toMatchObject({ fromData: 11, rendered: 8, domOnly: 1 });
    expect(parsed.listings).toHaveLength(12);
    expect(parsed.listings.at(-1)!.name).toBe("La Quinta Times Square South");
    const davinci = parsed.listings.find((l) => l.platformHotelId === "29328")!;
    expect(davinci.slots).toHaveLength(2);
    expect(davinci.lat).toBe(40.7656037);
    expect(davinci.url).toBe("https://www.byhours.com/en/da-vinci-hotel-29328.html");
    expect(byhoursMergeDetail(html, parsed)).toBe(
      "12 of 12 hotels: 11 from the page's own data responses, 8 rendered in its list, 1 only in the list",
    );
  });

  it("matches by normalised name when the ids differ", () => {
    const dom = parseByhoursDom(html, at).slice(0, 1).map((l) => ({ ...l, platformHotelId: "1", city: "New York" }));
    const data = byhoursSearchListings([search], at).filter((l) => l.name === "Da Vinci Hotel");
    const merged = mergeByhours(dom, data);
    expect(merged.listings).toHaveLength(1);
    expect(merged.listings[0]).toMatchObject({ platformHotelId: "29328", city: "New York", url: data[0].url });
  });

  it.each([
    ["not JSON-shaped", "garbage"],
    ["null", null],
    ["an unexpected shape", { data: { search: { hotels: "nope" } } }],
    ["hotels without ids or names", { data: { search: { hotels: [{}, { id: "x" }, { name: "No id" }, null, 7] } } }],
    ["odd fields", { data: { search: { hotels: [{ id: 5, name: "Odd", latitude: "north", stars: "x", checkin_times: { 3: { "25:99": true, "10:00": "yes" } }, rooms: [1] }] } } }],
  ])("a malformed payload (%s) falls back to the DOM", (_label, body) => {
    const parsed = parseByhoursAll(html, [{ url: "https://www.byhours.com/api/search?date=2026-12-12", body }], at);
    const names = parsed.listings.map((l) => l.name);
    expect(names).toEqual(expect.arrayContaining(parseByhoursDom(html, at).map((l) => l.name)));
    for (const l of parsed.listings) expect(l.slots.every((s) => s.durationMin > 0)).toBe(true);
    if (parsed.fromData) expect(parsed.listings.find((l) => l.name === "Odd")).toMatchObject({ slots: [], offers: [] });
  });
});

describe.skipIf(!HAS_PAGES)("the no-key fallback: saved page plus saved data response", () => {
  const dataText = fixtureOrEmpty("byhours-search.json");

  it("merges both and says where the hours came from and for which stay date", () => {
    const out = parseSavedByhours(html, dataText, "2026-12-11T12:00:00.000Z");
    expect(out.listings).toHaveLength(12);
    expect(out.detail).toBe(
      "12 of 12 hotels from the saved page and its saved data response (captured Dec 11; hours and prices for stays on Dec 12); 1 only on the page",
    );
    expect(out.listings).toEqual(parseByhoursAll(html, [JSON.parse(dataText)], "2026-12-11T12:00:00.000Z").listings);
  });

  it("omits the stay date when it is the capture date", () => {
    const sameDay = dataText.replace("date=2026-12-12", "date=2026-12-11");
    expect(parseSavedByhours(html, sameDay, "2026-12-11T12:00:00.000Z").detail).toMatch(/\(captured Dec 11\); 1 only/);
  });

  it.each([
    ["missing", undefined],
    ["not JSON", "{oops"],
    ["the wrong shape", JSON.stringify({ hotels: [] })],
  ])("falls back to the page alone when the response is %s", (_label, text) => {
    const out = parseSavedByhours(html, text, "2026-12-11T12:00:00.000Z");
    expect(out.listings).toHaveLength(8);
    expect(out.detail).toBe("8 of 12 hotels (the rest load on scroll) from the saved page");
  });

  it("scrubs the saved text again before reading it", () => {
    const dirty = dataText.replace('"slug": "da-vinci-hotel"', '"slug": "da-vinci-hotel", "commission_pct": 18');
    const out = parseSavedByhours(html, dirty, "2026-12-11T12:00:00.000Z");
    expect(dirty).toContain("commission_pct");
    expect(JSON.stringify(out)).not.toMatch(/commission/);
    expect(out.listings).toHaveLength(12);
  });
});
