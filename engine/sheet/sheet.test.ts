import { describe, expect, it } from "vitest";
import seed from "../../seed/seed.json";
import { PLATFORM_ORDER, ROOM_PLATFORMS, SHEET_MAX_NEIGHBOURS, SHEET_NEIGHBOUR_RADIUS_M, ZONES } from "../../shared/constants";
import { countHours, DAY_MASK, maskRanges, slotsMask } from "../../shared/hours";
import type { Hotel, Listing, PlatformId, PlatformPresence, Snapshot, ZoneId } from "../../shared/types";
import { distanceM } from "../resolve/zones";
import { buildDaySheet, formatMinutes, MIN_NEIGHBOUR_EXTRA_HOURS, joinAnd, neighbourText, sortSlots, unsoldPhrase, windowSpan } from "./index";

const AT = "2026-12-12T02:00:00.000Z"; // 9pm on Dec 11 in New York
const BANNED = /\b(missing out|revenue|demand|boost|unlock)\b|\$|\bundefined\b|\bNaN\b/i;
const M_PER_DEG_LAT = (Math.PI / 180) * 6371000;

const bits = (...hours: number[]) => hours.reduce((m, h) => m | (1 << h), 0);
const range = (from: number, to: number) => {
  let m = 0;
  for (let h = from; h < to; h++) m |= 1 << h;
  return m;
};

function presence(platform: PlatformId, windows: [string, string][], extra: Partial<PlatformPresence> = {}): PlatformPresence {
  return {
    platform,
    url: `https://example.com/${platform}`,
    slots: windows.map(([start, end]) => ({ start, end, durationMin: 0 })),
    offers: [],
    capturedAt: AT,
    ...extra,
  };
}

let seq = 0;
function hotel(presences: PlatformPresence[], extra: Partial<Hotel> = {}, zone: ZoneId = "midtown"): Hotel {
  const id = extra.id ?? `h${++seq}`;
  return {
    id,
    name: id,
    normalizedName: id,
    lat: 40.75,
    lng: -73.99,
    zone: { id: zone, label: ZONES[zone].label, priority: ZONES[zone].priority, basis: "coordinates", anchors: [] },
    brand: { kind: "independent" },
    isMotel: false,
    presence: presences,
    napprStatus: "not_on_nappr",
    matchConfidence: 1,
    sources: [],
    ...extra,
  };
}

/** A hotel `metres` due north of (40.75, -73.99). */
function north(metres: number, presences: PlatformPresence[], extra: Partial<Hotel> = {}): Hotel {
  return hotel(presences, { lat: 40.75 + metres / M_PER_DEG_LAT, lng: -73.99, ...extra });
}

describe("rows", () => {
  it("one per presence in canonical order, slots sorted and de-duplicated", () => {
    const h = hotel([
      presence("direct", [["09:00", "17:00"]], { evidence: "day rooms" }),
      presence("hotelsbyday", [
        ["11:00", "16:00"],
        ["10:00", "15:00"],
        ["10:00", "14:00"],
        ["11:00", "16:00"],
      ]),
      presence("resortpass", []),
      presence("nappr", [["10:00", "16:00"]]),
      presence("dayuse", [["08:00", "14:00"]], { fromPrice: 95 }),
    ]);
    const sheet = buildDaySheet(h, [h]);
    expect(sheet.rows.map((r) => r.platform)).toEqual(["nappr", "dayuse", "hotelsbyday", "resortpass", "direct"]);
    expect(sheet.rows[2].slots.map((s) => `${s.start}-${s.end}`)).toEqual(["10:00-14:00", "10:00-15:00", "11:00-16:00"]);
    expect(sheet.rows[1].fromPrice).toBe(95);
    expect("fromPrice" in sheet.rows[0]).toBe(false);
    expect(sheet.rows[1].url).toBe("https://example.com/dayuse");
    expect(sheet.rows[1].capturedAt).toBe(AT);
  });

  it("looks up `via` by platform and platform hotel id", () => {
    const h = hotel([
      presence("dayuse", [["10:00", "12:00"]], { platformHotelId: "42" }),
      presence("hotelsbyday", [["10:00", "12:00"]], { platformHotelId: "42" }),
      presence("daybreak", [["10:00", "12:00"]]),
    ]);
    const listing = (platform: PlatformId, platformHotelId: string, via: Listing["via"]): Listing => ({
      platform,
      platformHotelId,
      name: "x",
      url: "",
      slots: [],
      offers: [],
      capturedAt: AT,
      via,
    });
    const listings = [listing("dayuse", "42", "fetch"), listing("hotelsbyday", "43", "browser"), listing("daybreak", "", "fetch")];
    const rows = buildDaySheet(h, [h], { listings }).rows;
    expect(rows.map((r) => r.via)).toEqual(["fetch", undefined, undefined]);
    expect(buildDaySheet(h, [h]).rows.every((r) => !("via" in r))).toBe(true);
  });
});

describe("sold and unsold hours", () => {
  it("unions every row, Nappr included, within the shown day; ResortPass never counts", () => {
    const h = hotel([
      presence("dayuse", [["09:30", "15:00"]]),
      presence("nappr", [["16:00", "17:00"]]),
      presence("resortpass", [["18:00", "19:00"]]),
      presence("hotelsbyday", [["02:00", "07:00"]]),
    ]);
    const s = buildDaySheet(h, [h]);
    expect(s.soldHours).toBe(bits(6, 10, 11, 12, 13, 14, 16));
    expect(s.unsoldHours).toBe(DAY_MASK & ~s.soldHours);
    expect(s.unsoldRanges).toEqual([
      { start: "07:00", end: "10:00" },
      { start: "15:00", end: "16:00" },
      { start: "17:00", end: "24:00" },
    ]);
    // ResortPass lists no hours: its row has no windows, whatever the presence carries.
    expect(s.rows.find((r) => r.platform === "resortpass")!.slots).toEqual([]);
  });

  it("a ResortPass-only hotel with windows sells no hours", () => {
    const h = hotel([presence("resortpass", [["08:00", "18:00"]])]);
    const s = buildDaySheet(h, [h]);
    expect(s.soldHours).toBe(0);
    expect(s.unsoldHours).toBe(DAY_MASK);
    expect(s.facts[0]).toBe("Your rooms are for sale by day on ResortPass, which lists no hours.");
    expect(s.checked.find((c) => c.platform === "resortpass")).toMatchObject({ status: "listed_no_hours", listed: false });
  });

  it("a neighbour's ResortPass hours do not count either, but the hotel's ResortPass hours leave room for neighbours", () => {
    const h = hotel([presence("dayuse", [["12:00", "17:00"]]), presence("resortpass", [["08:00", "12:00"]])]);
    const n = north(100, [presence("dayuse", [["08:00", "12:00"]])]);
    const [nb] = buildDaySheet(h, [h, n]).neighbours;
    expect(nb.extraHours).toBe(range(8, 12));
  });

  it("cuts a window past midnight at midnight", () => {
    const h = hotel([presence("dayuse", [["20:00", "02:00"]])]);
    const s = buildDaySheet(h, [h]);
    expect(s.soldHours).toBe(range(20, 24));
    expect(s.unsoldRanges).toEqual([{ start: "06:00", end: "20:00" }]);
  });

  it("everything unsold when there are no windows", () => {
    const h = hotel([presence("dayuse", [])]);
    const s = buildDaySheet(h, [h]);
    expect(s.soldHours).toBe(0);
    expect(s.unsoldHours).toBe(DAY_MASK);
    expect(s.unsoldRanges).toEqual([{ start: "06:00", end: "24:00" }]);
  });
});

describe("header fields", () => {
  it("copies the hotel and dates the sheet in New York time", () => {
    const h = hotel(
      [
        presence("dayuse", [["10:00", "12:00"]], { capturedAt: "2026-12-12T03:00:00.000Z" }),
        presence("nappr", [["10:00", "12:00"]], { capturedAt: "2026-12-12T06:30:00.000Z" }),
        presence("byhours", [["10:00", "12:00"]], { capturedAt: "not a date" }),
      ],
      { name: "The Hotel  X, NYC", address: "1 Main St", neighborhood: "Murray Hill", stars: 4 },
      "penn",
    );
    const s = buildDaySheet(h, [h]);
    expect(s.hotelId).toBe(h.id);
    expect(s.name).toBe("The Hotel  X, NYC");
    expect(s.address).toBe("1 Main St");
    expect(s.neighborhood).toBe("Murray Hill");
    expect(s.stars).toBe(4);
    expect(s.zoneLabel).toBe("Penn Station");
    expect(s.capturedOn).toBe("2026-12-12");
    const earlier = hotel([presence("dayuse", [["10:00", "12:00"]], { capturedAt: "2026-12-12T03:00:00.000Z" })]);
    expect(buildDaySheet(earlier, []).capturedOn).toBe("2026-12-11");
  });

  it("leaves out absent optional fields", () => {
    const h = hotel([presence("dayuse", [["10:00", "12:00"]])]);
    const s = buildDaySheet(h, [h]);
    expect("address" in s).toBe(false);
    expect("neighborhood" in s).toBe(false);
    expect("stars" in s).toBe(false);
  });

  it("lists every site but the hotel's own website, with a status and the date each was read", () => {
    const h = hotel([
      presence("dayuse", [["10:00", "12:00"]]),
      presence("nappr", []),
      presence("resortpass", []),
      presence("direct", [["10:00", "12:00"]]),
    ]);
    const sources = {
      dayuse: { readOn: "2026-12-11", ok: true },
      hotelsbyday: { readOn: "2026-12-12", ok: true },
      byhours: { readOn: "2026-12-10", ok: false },
    };
    expect(buildDaySheet(h, [h], { sources }).checked).toEqual([
      { platform: "nappr", label: "Nappr", listed: false, status: "listed_no_hours", readOn: "2026-12-11" },
      { platform: "dayuse", label: "Dayuse", listed: true, status: "listed", readOn: "2026-12-11" },
      { platform: "hotelsbyday", label: "HotelsByDay", listed: false, status: "not_listed", readOn: "2026-12-12" },
      { platform: "byhours", label: "BYHOURS", listed: false, status: "not_read", readOn: "2026-12-10" },
      { platform: "daybreak", label: "DayBreakHotels", listed: false, status: "not_read" },
      { platform: "resortpass", label: "ResortPass", listed: false, status: "listed_no_hours", readOn: "2026-12-11" },
    ]);
  });

  it("gives a listing carried forward from an earlier reading its own read date, not the source's", () => {
    // Dayuse was read on Dec 13 in part; this hotel's listing was carried forward from the reading of Dec 11.
    const h = hotel([presence("dayuse", [["10:00", "12:00"]]), presence("byhours", [["10:00", "12:00"]], { capturedAt: "2026-12-13T15:00:00.000Z" })]);
    const sources = { dayuse: { readOn: "2026-12-13", ok: true }, byhours: { readOn: "2026-12-13", ok: true }, hotelsbyday: { readOn: "2026-12-13", ok: true } };
    const checked = buildDaySheet(h, [h], { sources }).checked;
    expect(checked.find((c) => c.platform === "dayuse")?.readOn).toBe("2026-12-11");
    expect(checked.find((c) => c.platform === "byhours")?.readOn).toBe("2026-12-13");
    // A site the hotel is not on still shows the date the site was read.
    expect(checked.find((c) => c.platform === "hotelsbyday")?.readOn).toBe("2026-12-13");
  });

  it("never says 'not listed' without a successful read", () => {
    const h = hotel([presence("dayuse", [["10:00", "12:00"]])]);
    const checked = buildDaySheet(h, [h]).checked;
    expect(checked.filter((c) => c.platform !== "dayuse").every((c) => c.status === "not_read")).toBe(true);
  });
});

describe("facts", () => {
  const facts = (h: Hotel, others: Hotel[] = []) => buildDaySheet(h, [h, ...others]).facts;

  it("where and when, and the hours no site sells", () => {
    const h = hotel([presence("hotelsbyday", [["11:00", "17:00"]]), presence("dayuse", [["10:00", "16:00"]])]);
    expect(facts(h)).toEqual([
      "Your rooms are for sale by day on Dayuse and HotelsByDay, between 10am and 5pm.",
      "No site we checked sells a day room at your hotel before 10am or after 5pm.",
    ]);
  });

  it("gives exact minutes when a window does not start on the hour", () => {
    const h = hotel([presence("dayuse", [["09:30", "17:00"]])]);
    expect(facts(h)[0]).toBe("Your rooms are for sale by day on Dayuse, between 9:30am and 5pm.");
    expect(facts(h)[1]).toBe("No site we checked sells a day room at your hotel before 10am or after 5pm.");
  });

  it("lists Nappr, three sites with commas, and the hotel's own website", () => {
    const h = hotel([
      presence("direct", [["08:00", "12:00"]]),
      presence("nappr", [["10:00", "12:00"]]),
      presence("byhours", [["10:00", "12:30"]]),
    ]);
    expect(facts(h)[0]).toBe("Your rooms are for sale by day on Nappr, BYHOURS and your own website, between 8am and 12:30pm.");
  });

  it("names ResortPass among the sites, without hours", () => {
    const h = hotel([presence("dayuse", [["10:00", "12:00"]]), presence("resortpass", [["08:00", "18:00"]])]);
    expect(facts(h)).toEqual([
      "Your rooms are for sale by day on Dayuse, between 10am and noon, and on ResortPass, which lists no hours.",
      "Of the sites that list hours, none sells a day room at your hotel before 10am or after noon.",
    ]);
    const two = hotel([presence("dayuse", [["10:00", "12:00"]]), presence("resortpass", []), presence("byhours", [])]);
    expect(facts(two)[0]).toBe("Your rooms are for sale by day on Dayuse, between 10am and noon, and on BYHOURS and ResortPass, which list no hours.");
  });

  it("a window past midnight ends the day at midnight", () => {
    const h = hotel([presence("dayuse", [["18:00", "01:00"]])]);
    expect(facts(h)).toEqual([
      "Your rooms are for sale by day on Dayuse, between 6pm and midnight.",
      "No site we checked sells a day room at your hotel before 6pm.",
    ]);
  });

  it("a gap in the middle of the day", () => {
    const h = hotel([presence("dayuse", [["06:00", "14:00"], ["16:00", "24:00"]])]);
    expect(facts(h)[1]).toBe("No site we checked sells a day room at your hotel between 2pm and 4pm.");
  });

  it("three parts at most, joined with commas and 'or'", () => {
    const h = hotel([presence("dayuse", [["08:00", "14:00"], ["16:00", "20:00"]])]);
    expect(facts(h)[1]).toBe("No site we checked sells a day room at your hotel before 8am, between 2pm and 4pm or after 8pm.");
  });

  it("every hour sold, by one site or between several", () => {
    const one = hotel([presence("dayuse", [["06:00", "24:00"]])]);
    expect(facts(one)[1]).toBe("Dayuse sells your rooms for every hour from 6am to midnight.");
    const two = hotel([presence("dayuse", [["06:00", "15:00"]]), presence("hotelsbyday", [["15:00", "24:00"]])]);
    expect(facts(two)[1]).toBe("Between them, these sites sell your rooms for every hour from 6am to midnight.");
  });

  it("windows that cover no whole hour", () => {
    const h = hotel([presence("dayuse", [["10:30", "11:15"]])]);
    expect(facts(h)).toEqual([
      "Your rooms are for sale by day on Dayuse, between 10:30am and 11:15am.",
      "No site we checked sells a day room at your hotel for a whole hour between 6am and midnight.",
    ]);
  });

  it("no site sells a day room: states it, with the scope of the sites read", () => {
    const h = hotel([]);
    const ok = { readOn: "2026-12-11", ok: true };
    const sources = { nappr: ok, dayuse: ok, hotelsbyday: ok, byhours: ok, daybreak: ok, resortpass: { readOn: "2026-12-11", ok: false } };
    expect(buildDaySheet(h, [h], { sources }).facts).toEqual([
      "No site we checked sells a day room at your hotel.",
      "We checked Nappr, Dayuse, HotelsByDay, BYHOURS and DayBreakHotels on December 11, 2026.",
    ]);
    // With no record of when the sites were read, the sheet names them without a date.
    expect(buildDaySheet(h, [h]).facts[1]).not.toMatch(/\d{4}/);
    const listedNoHours = hotel([presence("dayuse", [])]);
    expect(facts(listedNoHours)).toEqual([
      "Your rooms are for sale by day on Dayuse, which lists no hours.",
      "We checked Dayuse on December 11, 2026.",
    ]);
  });

  it("a ResortPass-only hotel", () => {
    const h = hotel([presence("resortpass", [])], { lat: undefined, lng: undefined });
    const s = buildDaySheet(h, [h]);
    expect(s.facts).toEqual([
      "Your rooms are for sale by day on ResortPass, which lists no hours.",
      "We checked ResortPass on December 11, 2026.",
    ]);
    expect(s.checked.every((c) => !c.listed)).toBe(true);
    expect(JSON.stringify(s)).not.toMatch(/\bpass(es)?\b/i);
    expect(s.rows.map((r) => r.platform)).toEqual(["resortpass"]);
  });

  it("an equal gap at both ends reports the end", () => {
    const h = hotel([presence("hotelsbyday", [["12:00", "17:00"]]), presence("dayuse", [["10:00", "15:00"]])]);
    expect(facts(h)[2]).toBe("HotelsByDay sells your rooms until 5pm; Dayuse stops at 3pm.");
  });

  it("sites that stop at different times", () => {
    const h = hotel([presence("dayuse", [["10:00", "20:00"]]), presence("hotelsbyday", [["10:00", "17:00"]])]);
    expect(facts(h)[2]).toBe("Dayuse sells your rooms until 8pm; HotelsByDay stops at 5pm.");
  });

  it("sites that open at different times", () => {
    const h = hotel([presence("dayuse", [["08:00", "17:00"]]), presence("hotelsbyday", [["10:00", "17:00"]])]);
    expect(facts(h)[2]).toBe("Dayuse opens at 8am; HotelsByDay at 10am.");
    const direct = hotel([presence("direct", [["07:30", "17:00"]]), presence("nappr", [["10:00", "17:00"]])]);
    expect(facts(direct)[2]).toBe("Your own website opens at 7:30am; Nappr at 10am.");
  });

  it("picks the larger difference", () => {
    const h = hotel([presence("dayuse", [["07:00", "17:00"]]), presence("hotelsbyday", [["10:00", "15:00"]])]);
    expect(facts(h)[2]).toBe("Dayuse opens at 7am; HotelsByDay at 10am.");
    const later = hotel([presence("dayuse", [["08:00", "21:00"]]), presence("hotelsbyday", [["10:00", "15:00"]])]);
    expect(facts(later)[2]).toBe("Dayuse sells your rooms until 9pm; HotelsByDay stops at 3pm.");
  });

  it("no disagreement under two hours, with equal masks or a single site", () => {
    const close = hotel([presence("dayuse", [["10:00", "18:30"]]), presence("hotelsbyday", [["10:00", "17:00"]])]);
    expect(facts(close)).toHaveLength(2);
    const same = hotel([presence("dayuse", [["10:00", "17:00"]]), presence("hotelsbyday", [["10:00", "17:00"]])]);
    expect(facts(same)).toHaveLength(2);
    const rp = hotel([presence("dayuse", [["10:00", "17:00"]]), presence("resortpass", [["06:00", "22:00"]])]);
    expect(facts(rp)).toHaveLength(2);
  });

  it("the nearest neighbour with extra hours comes last", () => {
    const h = hotel([presence("dayuse", [["10:00", "17:00"]]), presence("hotelsbyday", [["10:00", "20:00"]])]);
    const n = north(301, [presence("dayuse", [["07:00", "12:00"]]), presence("hotelsbyday", [["07:00", "12:00"]])], { name: "Hotel Hendricks" });
    expect(facts(h, [n])).toEqual([
      "Your rooms are for sale by day on Dayuse and HotelsByDay, between 10am and 8pm.",
      "No site we checked sells a day room at your hotel before 10am or after 8pm.",
      "HotelsByDay sells your rooms until 8pm; Dayuse stops at 5pm.",
      "Hotel Hendricks, 300\u00A0m away, sells 7am to noon on Dayuse and HotelsByDay.",
    ]);
  });

  it("a hotel with nothing for sale still gets its neighbour", () => {
    const h = hotel([]);
    const n = north(120, [presence("daybreak", [["09:00", "12:00"]])], { name: "Pod 51" });
    expect(facts(h, [n])).toEqual([
      "No site we checked sells a day room at your hotel.",
      "Pod 51, 120\u00A0m away, sells 9am to noon on DayBreakHotels.",
    ]);
  });
});

describe("neighbours", () => {
  const base = () => hotel([presence("dayuse", [["10:00", "17:00"]])], { id: "base" });

  it("keeps hotels within the radius, nearest first, at most three", () => {
    const h = base();
    const sells = () => [presence("dayuse", [["07:00", "09:00"]])];
    expect(MIN_NEIGHBOUR_EXTRA_HOURS).toBe(2);
    const others = [
      north(500, sells(), { id: "c" }),
      north(100, sells(), { id: "a" }),
      north(799.6, sells(), { id: "edge-in" }),
      north(800.6, sells(), { id: "edge-out" }),
      north(300, sells(), { id: "b" }),
    ];
    const all = buildDaySheet(h, [h, ...others]).neighbours;
    expect(all.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(all.map((n) => n.distanceM)).toEqual([100, 300, 500]);
    expect(SHEET_MAX_NEIGHBOURS).toBe(3);
    const few = buildDaySheet(h, [h, others[2], others[3]]).neighbours;
    expect(few.map((n) => [n.id, n.distanceM])).toEqual([["edge-in", 800]]);
  });

  it("rounds the distance to 10 m and breaks ties by name", () => {
    const h = base();
    const n1 = north(234, [presence("dayuse", [["07:00", "09:00"]])], { id: "z", name: "Zed" });
    const n2 = north(234, [presence("dayuse", [["07:00", "09:00"]])], { id: "y", name: "Alpha" });
    const ns = buildDaySheet(h, [n1, h, n2]).neighbours;
    expect(ns.map((n) => [n.name, n.distanceM])).toEqual([
      ["Alpha", 230],
      ["Zed", 230],
    ]);
  });

  it("orders by most extra hours, then nearest", () => {
    const h = base();
    const two = north(100, [presence("dayuse", [["07:00", "09:00"]])], { id: "two" });
    const four = north(600, [presence("dayuse", [["06:00", "10:00"]])], { id: "four" });
    const three = north(300, [presence("hotelsbyday", [["17:00", "20:00"]])], { id: "three" });
    const threeNear = north(200, [presence("daybreak", [["17:00", "20:00"]])], { id: "three-near" });
    const ns = buildDaySheet(h, [h, two, four, three, threeNear]).neighbours;
    expect(ns.map((n) => n.id)).toEqual(["four", "three-near", "three"]);
    expect(buildDaySheet(h, [h, two, four]).facts[2]).toBe(`${four.name}, 600\u00A0m away, sells 6am to 10am on Dayuse.`);
  });

  it("needs at least two extra hours", () => {
    const h = base();
    const one = north(100, [presence("dayuse", [["09:00", "17:00"]])]);
    const split = north(110, [presence("dayuse", [["09:00", "10:00"], ["17:00", "18:00"]])]);
    expect(buildDaySheet(h, [h, one]).neighbours).toEqual([]);
    const [nb] = buildDaySheet(h, [h, split]).neighbours;
    expect(nb.extraHours).toBe(bits(9, 17));
    expect(nb.text).toBe("Sells 9am to 10am on Dayuse, and later.");
  });

  it("leaves out hotels that sell no hour this hotel does not", () => {
    const h = base();
    const same = north(100, [presence("dayuse", [["10:00", "17:00"]])]);
    const viaNappr = north(110, [presence("nappr", [["06:00", "10:00"]])]);
    const viaResortPass = north(120, [presence("resortpass", [["06:00", "10:00"]])]);
    const partial = north(130, [presence("dayuse", [["06:30", "07:45"]])]);
    const night = north(140, [presence("dayuse", [["01:00", "05:00"]])]);
    expect(buildDaySheet(h, [h, same, viaNappr, viaResortPass, partial, night]).neighbours).toEqual([]);
  });

  it("measures extra hours against everything the hotel sells, Nappr included", () => {
    const h = hotel([presence("dayuse", [["10:00", "17:00"]]), presence("nappr", [["17:00", "20:00"]])]);
    const n = north(200, [presence("hotelsbyday", [["15:00", "22:00"]])]);
    const [only] = buildDaySheet(h, [h, n]).neighbours;
    expect(only.extraHours).toBe(bits(20, 21));
    expect(only.text).toBe("Sells 3pm to 10pm on HotelsByDay.");
    const short = north(200, [presence("hotelsbyday", [["15:00", "21:00"]])]);
    expect(buildDaySheet(h, [h, short]).neighbours).toEqual([]);
  });

  it("shows the neighbour's room-platform rows and the sites that sell its extra hours", () => {
    const h = base();
    const n = north(
      200,
      [
        presence("nappr", [["06:00", "09:00"]]),
        presence("hotelsbyday", [["11:00", "16:00"]]),
        presence("resortpass", [["06:00", "09:00"]]),
        presence("dayuse", [["18:00", "22:00"], ["07:00", "09:00"]]),
        presence("direct", [["17:00", "19:00"]]),
        presence("daybreak", []),
      ],
      { stars: 4 },
    );
    const [nb] = buildDaySheet(h, [h, n]).neighbours;
    expect(nb.rows.map((r) => r.platform)).toEqual(["dayuse", "hotelsbyday", "direct"]);
    expect(nb.rows[0].slots.map((s) => s.start)).toEqual(["07:00", "18:00"]);
    expect(nb.extraHours).toBe(bits(7, 8, 17, 18, 19, 20, 21));
    expect(nb.text).toBe("Sells 6pm to 10pm on Dayuse, and earlier.");
    expect(nb.stars).toBe(4);
    expect(nb.name).toBe(n.name);
  });

  it("no neighbours without coordinates, and skips neighbours without them", () => {
    const lost = hotel([presence("dayuse", [["10:00", "17:00"]])], { lat: undefined, lng: undefined });
    const n = north(100, [presence("dayuse", [["07:00", "09:00"]])]);
    expect(buildDaySheet(lost, [lost, n]).neighbours).toEqual([]);
    const h = base();
    expect(buildDaySheet(h, [h, lost]).neighbours).toEqual([]);
  });

  it("never lists the hotel itself", () => {
    const h = base();
    expect(buildDaySheet(h, [h, { ...h }]).neighbours).toEqual([]);
  });
});

describe("small helpers", () => {
  it("neighbourText names the neighbour's own window that covers most extra hours", () => {
    const row = (platform: PlatformId, windows: [string, string][]) => ({
      platform,
      slots: windows.map(([start, end]) => ({ start, end, durationMin: 0 })),
    });
    // The whole window is named, not the difference.
    expect(neighbourText([row("dayuse", [["09:00", "17:00"]])], range(9, 10) | range(16, 17))).toBe("Sells 9am to 5pm on Dayuse.");
    // Every platform selling that exact window, in canonical order; direct is "its own website".
    expect(
      neighbourText(
        [row("direct", [["9:00", "17:00"]]), row("hotelsbyday", [["09:00", "17:00"]]), row("dayuse", [["09:00", "17:00"], ["10:00", "12:00"]])],
        range(15, 17),
      ),
    ).toBe("Sells 9am to 5pm on Dayuse, HotelsByDay and its own website.");
    // The window covering most wins; a second window that adds hours says where they are.
    expect(neighbourText([row("dayuse", [["06:00", "08:00"], ["07:00", "12:00"]])], range(6, 10))).toBe(
      "Sells 7am to noon on Dayuse, and earlier.",
    );
    expect(neighbourText([row("dayuse", [["07:00", "12:00"]]), row("byhours", [["18:00", "20:00"]])], range(7, 10) | range(18, 20))).toBe(
      "Sells 7am to noon on Dayuse, and later.",
    );
    // A window that adds nothing beyond the best one is not mentioned.
    expect(neighbourText([row("dayuse", [["07:00", "12:00"], ["08:00", "10:00"]])], range(7, 10))).toBe("Sells 7am to noon on Dayuse.");
    // Minutes and past-midnight windows.
    expect(neighbourText([row("daybreak", [["18:30", "02:00"]])], range(20, 24))).toBe("Sells 6:30pm to midnight on DayBreakHotels.");
    expect(neighbourText([row("dayuse", [["06:00", "08:00"], ["11:00", "14:00"], ["08:00", "11:00"]])], range(6, 14))).toBe(
      "Sells 8am to 11am on Dayuse, and at other hours.",
    );
    expect(neighbourText([], range(7, 9))).toBe("");
  });

  it("unsoldPhrase keeps the first, the last and the longest middle range when there are more than three", () => {
    expect(unsoldPhrase(range(6, 8) | range(10, 11) | range(13, 16) | range(18, 24))).toBe(
      "before 8am, between 1pm and 4pm or after 6pm",
    );
    expect(unsoldPhrase(range(7, 8) | range(10, 11) | range(13, 16) | range(18, 19) | range(21, 22))).toBe(
      "between 7am and 8am, between 10am and 11am or between 1pm and 4pm",
    );
    expect(unsoldPhrase(range(6, 10))).toBe("before 10am");
    expect(unsoldPhrase(range(17, 24))).toBe("after 5pm");
  });

  it("formatMinutes", () => {
    expect([600, 570, 720, 765, 1440, 0, 30].map(formatMinutes)).toEqual([
      "10am",
      "9:30am",
      "noon",
      "12:45pm",
      "midnight",
      "midnight",
      "12:30am",
    ]);
  });

  it("windowSpan", () => {
    expect(windowSpan([])).toBeUndefined();
    expect(windowSpan([{ start: "x", end: "y", durationMin: 0 }])).toBeUndefined();
    expect(windowSpan([{ start: "20:00", end: "02:00", durationMin: 0 }, { start: "09:15", end: "12:00", durationMin: 0 }])).toEqual({
      start: 555,
      end: 1440,
    });
  });

  it("joinAnd and sortSlots", () => {
    expect([[], ["a"], ["a", "b"], ["a", "b", "c"]].map(joinAnd)).toEqual(["", "a", "a and b", "a, b and c"]);
    const s = (start: string, end: string) => ({ start, end, durationMin: 1 });
    expect(sortSlots([s("9:00", "12:00"), s("10:00", "11:00"), s("09:00", "11:00"), s("10:00", "11:00")])).toEqual([
      s("09:00", "11:00"),
      s("9:00", "12:00"),
      s("10:00", "11:00"),
    ]);
  });
});

describe("day sheets over the real seed", () => {
  const snapshot = (seed as unknown as { snapshot: { hotels: Hotel[]; listings: Listing[]; sources?: Snapshot["sources"] } }).snapshot;
  const hotels = snapshot.hotels;
  // Built as the API builds them: with the listings and with when each source was read.
  const sheets = hotels.map((h) => buildDaySheet(h, hotels, { listings: snapshot.listings, sources: snapshot.sources }));
  const roomSet = new Set<PlatformId>(ROOM_PLATFORMS);

  it("covers every hotel", () => {
    expect(sheets).toHaveLength(hotels.length);
    expect(hotels.length).toBeGreaterThan(200);
  });

  it("sold and unsold hours partition the shown day", () => {
    for (const s of sheets) {
      expect(s.soldHours | s.unsoldHours).toBe(DAY_MASK);
      expect(s.soldHours & s.unsoldHours).toBe(0);
      expect(s.unsoldRanges).toEqual(
        maskRanges(s.unsoldHours).map((r) => ({
          start: `${String(r.fromHour).padStart(2, "0")}:00`,
          end: `${String(r.toHour).padStart(2, "0")}:00`,
        })),
      );
    }
  });

  it("rows follow PLATFORM_ORDER and every hotel has a New York capture date", () => {
    for (const s of sheets) {
      const idx = s.rows.map((r) => PLATFORM_ORDER.indexOf(r.platform));
      expect([...idx].sort((a, b) => a - b)).toEqual(idx);
      expect(s.capturedOn, s.name).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // A hotel no day-use site lists (found through Google Hotels) has no rows; every other hotel says how it was read.
      if (s.rows.length > 0) expect(s.rows.some((r) => r.via !== undefined), s.name).toBe(true);
    }
  });

  it("dates a hotel no site lists by the latest successful read of the sites", () => {
    const unlisted: Hotel = { ...hotels[0], id: "unlisted-test", name: "Unlisted Test Hotel", presence: [], napprStatus: "not_on_nappr" };
    const sources: Snapshot["sources"] = {
      dayuse: { readOn: "2026-12-12", ok: true, via: "fetch" },
      hotelsbyday: { readOn: "2026-12-11", ok: true, via: "saved" },
      byhours: { readOn: "2026-12-13", ok: false },
    };
    const sheet = buildDaySheet(unlisted, hotels, { listings: snapshot.listings, sources });
    expect(sheet.rows).toEqual([]);
    expect(sheet.capturedOn).toBe("2026-12-12");
    expect(buildDaySheet(unlisted, hotels, { listings: snapshot.listings }).capturedOn).toBe("");
  });

  it("two to four plain facts, none with a banned word", () => {
    for (const s of sheets) {
      expect(s.facts.length, s.name).toBeGreaterThanOrEqual(2);
      expect(s.facts.length, s.name).toBeLessThanOrEqual(4);
      for (const f of s.facts) {
        expect(f, s.name).not.toMatch(BANNED);
        expect(f).toMatch(/\.$/);
      }
    }
  });

  it("neighbours are real, near and add hours", () => {
    const byId = new Map(hotels.map((h) => [h.id, h]));
    for (const [i, s] of sheets.entries()) {
      const self = hotels[i];
      expect(s.neighbours.length).toBeLessThanOrEqual(SHEET_MAX_NEIGHBOURS);
      if (self.lat === undefined || self.lng === undefined) expect(s.neighbours).toEqual([]);
      let last: [number, number] = [Number.POSITIVE_INFINITY, -1];
      for (const n of s.neighbours) {
        const other = byId.get(n.id)!;
        expect(n.id).not.toBe(self.id);
        expect(n.name).toBe(other.name);
        expect(countHours(n.extraHours)).toBeGreaterThanOrEqual(2);
        expect(n.text).toMatch(/^Sells \S+ to \S+ on .+\.$/);
        expect(n.extraHours & s.soldHours).toBe(0);
        expect(n.extraHours & ~DAY_MASK).toBe(0);
        const d = distanceM({ lat: self.lat!, lng: self.lng! }, { lat: other.lat!, lng: other.lng! });
        expect(d).toBeLessThanOrEqual(SHEET_NEIGHBOUR_RADIUS_M);
        expect(n.distanceM).toBeLessThanOrEqual(SHEET_NEIGHBOUR_RADIUS_M);
        expect(n.distanceM).toBe(Math.round(d / 10) * 10);
        // Most extra hours first, then nearest.
        const extra = countHours(n.extraHours);
        expect(extra).toBeLessThanOrEqual(last[0]);
        if (extra === last[0]) expect(d).toBeGreaterThanOrEqual(last[1]);
        last = [extra, d];
        expect(n.rows.every((r) => roomSet.has(r.platform))).toBe(true);
        expect(slotsMask(n.rows.flatMap((r) => r.slots)) & n.extraHours).toBe(n.extraHours);
        expect(n.text).not.toMatch(BANNED);
      }
    }
  });

  it("serialises without NaN or undefined strings", () => {
    const json = JSON.stringify(sheets);
    expect(json).not.toMatch(/NaN|undefined|null/);
  });
});

describe("tonight's rate on the sheet", () => {
  const night = { date: "2026-12-11", lowest: 315, lowestSite: "Vio.com", currency: "USD", sites: 12, url: "https://www.google.com/travel/hotels/entity/x", capturedAt: AT };
  const dayuse = presence("dayuse", [], { fromPrice: 129, slots: [{ start: "09:00", end: "15:00", durationMin: 360 }] });

  it("carries the day price against the night's rate only when both exist", () => {
    const both = hotel([dayuse], { overnight: night });
    const sheet = buildDaySheet(both, [both]);
    expect(sheet.tonight).toMatchObject({ day: { platform: "dayuse", price: 129, slot: { start: "09:00", end: "15:00" } }, overnight: night, ratio: 0.41 });
    const noNight = hotel([dayuse]);
    expect(buildDaySheet(noNight, [noNight])).not.toHaveProperty("tonight");
    const noDay = hotel([presence("resortpass", [], { fromPrice: 99 })], { overnight: night });
    expect(buildDaySheet(noDay, [noDay])).not.toHaveProperty("tonight");
  });

  it("keeps the ratio out of the facts, which outreach drafts reuse and which never carry a price", () => {
    const h = hotel([dayuse], { overnight: night });
    const without = hotel([dayuse], { id: h.id });
    expect(buildDaySheet(h, [h]).facts).toEqual(buildDaySheet(without, [without]).facts);
  });
});
