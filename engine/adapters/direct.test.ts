import { describe, expect, it } from "vitest";
import type { StringClient, StringFetchRequest, StringSearchRequest } from "../types";
import { checkDirectSeller, directSearchQuery, findDaytimeEvidence, isOwnSite, offersDayRoom, isThirdPartySite, pickWebsite, websiteFitsHotel } from "./direct";

const hit = (url: string, title = "t") => ({ position: 1, title, url, snippet: "" });

describe("pickWebsite", () => {
  it("returns the origin of the first result on the hotel's own domain", () => {
    const hits = [
      hit("https://www.booking.com/hotel/us/48lex.html"),
      hit("https://www.linkedin.com/company/hotel-48lex"),
      hit("https://hotel-48lex-new-york.at-hotels.com/"),
      hit("https://www.hotel48lex.com/rooms/suite?x=1"),
      hit("https://48lexcafe.com/"),
    ];
    expect(pickWebsite(hits, { name: "Hotel 48LEX New York" })).toBe("https://www.hotel48lex.com");
  });

  it("does not accept a reseller that carries the name in a subdomain, or a country domain", () => {
    for (const url of [
      "https://hotel-48lex-new-york.at-hotels.com/",
      "https://the-bernic.hotels-innewyork.com/",
      "https://bestwestern.worldexecutive.com/",
      "https://www.bestwestern.fi/",
      "https://starlight.al/",
    ]) {
      expect(pickWebsite([hit(url)], { name: "Hotel 48LEX Bernic Best Western Starlight" }), url).toBeUndefined();
    }
    expect(isThirdPartySite("https://www.freecancellations.com/search/x")).toBe(true);
    expect(isThirdPartySite("https://www.yotel.com/en/hotels/yotel-new-york")).toBe(false);
    expect(isThirdPartySite("not a url")).toBe(true);
  });

  it("does not accept a domain for a place word, a directory, or a name with nothing distinctive", () => {
    expect(pickWebsite([hit("https://www.timessquare.com/"), hit("https://manhattanhotels.com/")], { name: "Aliz Hotel Times Square" })).toBeUndefined();
    expect(pickWebsite([hit("https://rocketreach.co/aliz-hotel"), hit("https://www.zoominfo.com/c/aliz")], { name: "Aliz Hotel" })).toBeUndefined();
    expect(pickWebsite([hit("https://www.thehotel.com/")], { name: "The Hotel at Times Square" })).toBeUndefined();
    expect(pickWebsite([hit("javascript:aliz()")], { name: "Aliz Hotel" })).toBeUndefined();
  });

});

describe("isOwnSite", () => {
  it("excludes platforms, OTAs, review sites and social networks", () => {
    for (const url of [
      "https://www.dayuse.com/hotels/usa/aliz-hotel-times-square",
      "https://www.booking.com/hotel/us/aliz.html",
      "https://www.tripadvisor.com/Hotel_Review-aliz",
      "https://m.facebook.com/alizhotel",
      "https://www.instagram.com/alizhotel",
    ]) {
      expect(isOwnSite(hit(url), { name: "Aliz Hotel Times Square" })).toBe(false);
    }
  });

  it("matches the known website domain, subdomains included", () => {
    const hotel = { name: "Courtyard New York Manhattan", website: "https://www.marriott.com/en-us/hotels/nycmc/" };
    expect(isOwnSite(hit("https://www.marriott.com/en-us/hotels/nycmc/day-use"), hotel)).toBe(true);
    expect(isOwnSite(hit("https://offers.marriott.com/day"), hotel)).toBe(true);
    expect(isOwnSite(hit("https://www.alizhotel.com/day-use"), hotel)).toBe(false);
  });

  it("without a known website, needs a distinctive word of the name in the domain", () => {
    expect(isOwnSite(hit("https://www.alizhotel.com/day-use"), { name: "Aliz Hotel Times Square" })).toBe(true);
    expect(isOwnSite(hit("https://www.randomblog.com/aliz-day-use"), { name: "Aliz Hotel Times Square" })).toBe(false);
  });
});

describe("findDaytimeEvidence", () => {
  it("returns the sentence that offers a daytime stay", () => {
    const md = "# Offers\n\nWelcome to our hotel.\n\n**Day Use Rooms** are available from 10am to 5pm, book directly with us. Parking is extra.";
    expect(findDaytimeEvidence(md)).toBe("Day Use Rooms are available from 10am to 5pm, book directly with us.");
  });

  it("ignores passing mentions that offer nothing", () => {
    expect(findDaytimeEvidence("We were featured in a day pass roundup.")).toBeUndefined();
    expect(findDaytimeEvidence("Our rooftop is lovely in the summer and we serve brunch daily.")).toBeUndefined();
  });

  it("does not count a day pass to a pool or other amenity as a day room", () => {
    // Margaritaville Resort Times Square's rooftop pool page, once credited as a direct day-use seller in the bundled dataset (removed for #66).
    const pool =
      "While the pool is primarily reserved for hotel guests, a limited number of day passes and lounge seating may be available for non-guests on select dates.";
    expect(findDaytimeEvidence(pool)).toBeUndefined();
    expect(findDaytimeEvidence("Cabana day passes are available to book from $150, with poolside service.")).toBeUndefined();
    expect(findDaytimeEvidence("Our spa day pass includes the sauna and fitness centre, available daily from 9am.")).toBeUndefined();
    expect(findDaytimeEvidence("Enjoy a rooftop day pass with a room for your things, available weekends.")).toBeUndefined();
  });

  it("counts day passes and day rates that are for a room or a stay", () => {
    expect(findDaytimeEvidence(`Pool day passes are sold out. Book a dayroom from 10am to 5pm and check out by 6pm.`)).toBe(
      "Book a dayroom from 10am to 5pm and check out by 6pm.",
    );
    expect(findDaytimeEvidence("Day stays are available from 9am to 6pm at our day rate.")).toBe("Day stays are available from 9am to 6pm at our day rate.");
    // "Day use" on the hotel's own site is a room even when the sentence does not say "room".
    expect(findDaytimeEvidence("Day use is available from 10am to 5pm. Book directly with us.")).toBe("Day use is available from 10am to 5pm.");
    // A day pass with nothing about a room is still not one.
    expect(findDaytimeEvidence("A limited number of day passes may be available for non-guests on select dates.")).toBeUndefined();
    expect(findDaytimeEvidence("Our day use rooms include access to the pool, available from 11am to 4pm.")).toBe(
      "Our day use rooms include access to the pool, available from 11am to 4pm.",
    );
  });
});

describe("websiteFitsHotel", () => {
  const candlewood = { name: "Candlewood Suites Times Square", brand: { name: "Candlewood Suites", parent: "IHG", kind: "franchise" as const } };
  const fairfield = {
    name: "Fairfield Inn & Suites New York Manhattan/Times Square South",
    brand: { name: "Fairfield Inn", parent: "Marriott", kind: "franchise" as const },
  };
  const tribeca = { name: "Tribeca Hotel FiDi", brand: { kind: "independent" as const } };

  it("rejects another group's page, and a chain hotel's site that carries neither its brand nor its name", () => {
    expect(websiteFitsHotel("https://www.hilton.com/en/hotels/nycswdt-doubletree-new-york-times-square-west/", candlewood)).toBe(false);
    expect(websiteFitsHotel("https://www.staypineapple.com/midtown-new-york", fairfield)).toBe(false);
    expect(websiteFitsHotel("https://www.marriott.com/en-us/hotels/nycgc-courtyard-new-york-world-trade-center-area/overview/", tribeca)).toBe(false);
    expect(websiteFitsHotel("https://www.examplehospitalitygroup.com/", fairfield)).toBe(false);
  });

  it("accepts the hotel's own group, a domain with its brand or name, and an independent's own domain", () => {
    expect(websiteFitsHotel("https://www.ihg.com/candlewood/hotels/us/en/new-york/nycts/hoteldetail", candlewood)).toBe(true);
    expect(websiteFitsHotel("https://www.marriott.com/en-us/hotels/nycts-fairfield-inn/overview/", fairfield)).toBe(true);
    // A platform names the group at length: Dayuse's "Staypineapple Group" is still the group behind staypineapple.com.
    const staypineapple = {
      name: "Staypineapple, An Artful Hotel, Midtown New York",
      brand: { name: "Staypineapple Group", parent: "Staypineapple Group", kind: "unknown" as const },
    };
    expect(websiteFitsHotel("https://www.staypineapple.com/midtown-new-york", staypineapple)).toBe(true);
    expect(websiteFitsHotel("https://www.fairfieldinntimessquare.com/", fairfield)).toBe(true);
    expect(websiteFitsHotel("https://www.tribecahotelfidi.com/", tribeca)).toBe(true);
    expect(websiteFitsHotel("https://www.alizhotel.com/", { name: "Aliz Hotel Times Square" })).toBe(true);
  });
});

describe("checkDirectSeller", () => {
  function fakeString(hits: { url: string; title: string }[], pages: Record<string, string>) {
    const fetched: string[] = [];
    const searched: string[] = [];
    const client = {
      hasKey: false,
      async search(req: StringSearchRequest) {
        searched.push(req.query);
        return { ok: true, cached: false, ms: 1, hits: hits.map((h, i) => ({ ...h, position: i + 1, snippet: "" })) };
      },
      async fetch(req: StringFetchRequest) {
        fetched.push(req.url);
        const body = pages[req.url];
        return { ok: body !== undefined, status: body ? 200 : 404, finalUrl: req.url, body: body ?? "", cached: false, ms: 1 };
      },
    } as unknown as StringClient;
    return { client, fetched, searched };
  }

  it("searches, skips third-party hits, and confirms on the hotel's own page", async () => {
    const { client, fetched, searched } = fakeString(
      [
        { url: "https://www.dayuse.com/hotels/usa/aliz-hotel-times-square", title: "Aliz on Dayuse" },
        { url: "https://www.alizhotel.com/offers/day-use", title: "Day Use | Aliz Hotel" },
      ],
      { "https://www.alizhotel.com/offers/day-use": "Book a day use room from 9am to 5pm at our Times Square hotel." },
    );
    const result = await checkDirectSeller(client, { name: "Aliz Hotel Times Square" });
    expect(searched).toEqual([directSearchQuery("Aliz Hotel Times Square")]);
    expect(searched[0]).toBe('"Aliz Hotel Times Square" "day use" OR "day stay" OR "day pass" OR "daycation"');
    expect(fetched).toEqual(["https://www.alizhotel.com/offers/day-use"]);
    expect(result).toEqual({
      url: "https://www.alizhotel.com/offers/day-use",
      evidence: "Book a day use room from 9am to 5pm at our Times Square hotel.",
    });
  });

  it("returns null when the own-site page does not confirm it", async () => {
    const { client } = fakeString([{ url: "https://www.alizhotel.com/", title: "Aliz" }], { "https://www.alizhotel.com/": "Rooms and suites." });
    expect(await checkDirectSeller(client, { name: "Aliz Hotel Times Square" })).toBeNull();
  });
});

describe("the bundled dataset", () => {
  it("credits no own-site sale whose evidence today's rules reject (#66)", async () => {
    const { readFileSync } = await import("node:fs");
    const seed = JSON.parse(readFileSync("seed/seed.json", "utf8")) as { snapshot: { listings: { platform: string; labels?: string[] }[] } };
    for (const l of seed.snapshot.listings.filter((x) => x.platform === "direct")) expect(!l.labels?.length || offersDayRoom(l.labels[0])).toBe(true);
  });
});
