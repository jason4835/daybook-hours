import { describe, expect, it } from "vitest";
import seed from "../../seed/seed.json";
import { PRIORITY_ZONES, ROOM_PLATFORMS, ZONE_ORDER, ZONES } from "../../shared/constants";
import { DAY_HOURS, formatHour, rangeMask } from "../../shared/hours";
import type { Hotel, PlatformId, PlatformPresence, ZoneId } from "../../shared/types";
import { buildClock, fillsHours, findingText, hotelHours, napprBestHour, scaledShortfall, stretchAround, stretchText, zoneLeadIn, ZONE_LEAD_IN } from "./index";

const AT = "2026-12-12T02:00:00.000Z";

function slot(start: string, end: string) {
  return { start, end, durationMin: 0 };
}

function presence(platform: PlatformId, windows: [string, string][]): PlatformPresence {
  return { platform, url: `https://example.com/${platform}`, slots: windows.map(([a, b]) => slot(a, b)), offers: [], capturedAt: AT };
}

let seq = 0;
function hotel(zone: ZoneId, presences: PlatformPresence[], id = `h${++seq}`): Hotel {
  return {
    id,
    name: id,
    normalizedName: id,
    zone: { id: zone, label: ZONES[zone].label, priority: ZONES[zone].priority, basis: "coordinates", anchors: [] },
    brand: { kind: "independent" },
    isMotel: false,
    presence: presences,
    napprStatus: presences.some((p) => p.platform === "nappr") ? "direct" : "not_on_nappr",
    matchConfidence: 1,
    sources: [],
  };
}

const bits = (...hours: number[]) => hours.reduce((m, h) => m | (1 << h), 0);
const cell = (c: ReturnType<typeof buildClock>["all"], hour: number) => c.cells.find((x) => x.hour === hour)!;

describe("hotelHours", () => {
  it("unions every room platform and Nappr into the market, and keeps Nappr's own", () => {
    const h = hotel("midtown", [
      presence("dayuse", [["10:00", "12:00"]]),
      presence("hotelsbyday", [["14:00", "16:00"]]),
      presence("byhours", [["16:00", "17:00"]]),
      presence("daybreak", [["07:00", "08:00"]]),
      presence("direct", [["20:00", "21:00"]]),
      presence("nappr", [["10:00", "11:00"]]),
    ]);
    expect(hotelHours(h)).toEqual({ market: bits(7, 10, 11, 14, 15, 16, 20), nappr: bits(10) });
    const napprOnly = hotel("midtown", [presence("nappr", [["18:00", "20:00"]])]);
    expect(hotelHours(napprOnly)).toEqual({ market: bits(18, 19), nappr: bits(18, 19) });
  });

  it("never counts ResortPass toward the market", () => {
    const h = hotel("midtown", [presence("resortpass", [["08:00", "18:00"]])]);
    expect(hotelHours(h)).toEqual({ market: 0, nappr: 0 });
  });

  it("counts an hour only when a window covers all of it", () => {
    const h = hotel("midtown", [presence("dayuse", [["09:30", "15:00"]]), presence("nappr", [["10:15", "11:45"]])]);
    expect(hotelHours(h)).toEqual({ market: bits(10, 11, 12, 13, 14), nappr: 0 });
  });

  it("cuts a window past midnight at midnight", () => {
    const h = hotel("midtown", [presence("dayuse", [["20:00", "02:00"]])]);
    expect(hotelHours(h).market).toBe(bits(20, 21, 22, 23));
  });

  it("is empty for a hotel with no windows", () => {
    expect(hotelHours(hotel("midtown", [presence("dayuse", [])]))).toEqual({ market: 0, nappr: 0 });
  });
});

describe("fillsHours", () => {
  it("is true when the market sells an hour of the range that Nappr does not", () => {
    expect(fillsHours({ market: bits(18, 19), nappr: 0 }, { fromHour: 18, toHour: 22 })).toBe(true);
    expect(fillsHours({ market: bits(18, 19), nappr: bits(18) }, { fromHour: 18, toHour: 22 })).toBe(true);
  });
  it("is false when Nappr already sells every market hour in the range", () => {
    expect(fillsHours({ market: bits(18, 19), nappr: bits(18, 19) }, { fromHour: 18, toHour: 22 })).toBe(false);
  });
  it("is false outside the range, and the range end is exclusive", () => {
    expect(fillsHours({ market: bits(22), nappr: 0 }, { fromHour: 18, toHour: 22 })).toBe(false);
    expect(fillsHours({ market: bits(17), nappr: 0 }, { fromHour: 18, toHour: 22 })).toBe(false);
  });
  it("ignores hours outside the shown day", () => {
    expect(fillsHours({ market: bits(3, 4), nappr: 0 }, { fromHour: 0, toHour: 6 })).toBe(false);
  });
});

describe("buildClock rows and cells", () => {
  const hotels = [
    hotel("penn", [presence("dayuse", [["10:00", "12:00"]])]),
    hotel("penn", [presence("dayuse", [["10:00", "12:00"]]), presence("nappr", [["10:00", "11:00"]])]),
    hotel("midtown", [presence("nappr", [["11:00", "13:00"]])]),
    hotel("brooklyn", [presence("hotelsbyday", [["11:00", "12:00"]])]),
    hotel("queens", [presence("resortpass", [["10:00", "18:00"]])]),
    hotel("bronx", [presence("dayuse", [])]),
  ];
  const clock = buildClock(hotels, "demo", AT);

  it("carries the mode, time and market platforms", () => {
    expect(clock.generatedAt).toBe(AT);
    expect(clock.inventoryMode).toBe("demo");
    expect(clock.platforms).toEqual(ROOM_PLATFORMS);
  });

  it("puts the city row first, then zones with hotels in ZONE_ORDER", () => {
    expect(clock.all.zone).toBe("all");
    expect(clock.all.label).toBe("New York area");
    expect(clock.zones.map((r) => r.zone)).toEqual(["midtown", "penn", "brooklyn"]);
    expect(clock.zones.map((r) => r.label)).toEqual(["Midtown", "Penn Station", "Brooklyn"]);
    expect(clock.zones.map((r) => r.priority)).toEqual([true, true, false]);
  });

  it("counts only hotels with a window on a room platform or Nappr", () => {
    expect(clock.all.hotels).toBe(4);
    expect(clock.zones.map((r) => r.hotels)).toEqual([1, 2, 1]);
  });

  it("has one cell per shown hour, in order", () => {
    for (const row of [clock.all, ...clock.zones]) expect(row.cells.map((c) => c.hour)).toEqual([...DAY_HOURS]);
  });

  it("counts market, Nappr and the shortfall per hour", () => {
    expect(cell(clock.all, 10)).toEqual({ hour: 10, market: 2, nappr: 1, open: 1 });
    expect(cell(clock.all, 11)).toEqual({ hour: 11, market: 4, nappr: 1, open: 3 });
    expect(cell(clock.all, 12)).toEqual({ hour: 12, market: 1, nappr: 1, open: 0 });
    expect(cell(clock.all, 9)).toEqual({ hour: 9, market: 0, nappr: 0, open: 0 });
    const penn = clock.zones.find((r) => r.zone === "penn")!;
    expect(cell(penn, 10)).toEqual({ hour: 10, market: 2, nappr: 1, open: 1 });
    expect(cell(penn, 11)).toEqual({ hour: 11, market: 2, nappr: 0, open: 2 });
  });

  it("counts every hotel, and those with no hours to place on the clock", () => {
    expect(clock.hotelsTotal).toBe(6);
    expect(clock.hotelsWithoutHours).toBe(2);
    expect(clock.all.hotels + clock.hotelsWithoutHours!).toBe(clock.hotelsTotal);
  });

  it("is empty but well formed with no hotels", () => {
    const empty = buildClock([], "private", AT);
    expect(empty.zones).toEqual([]);
    expect(empty.findings).toEqual([]);
    expect(empty.all.hotels).toBe(0);
    expect(empty.all.cells.every((c) => c.market === 0 && c.nappr === 0 && c.open === 0)).toBe(true);
  });

  it("defaults generatedAt to an ISO time", () => {
    expect(Number.isNaN(Date.parse(buildClock([], "demo").generatedAt))).toBe(false);
  });
});

describe("findings", () => {
  const many = (n: number, zone: ZoneId, dayuse: [string, string], nappr?: [string, string]) =>
    Array.from({ length: n }, () => hotel(zone, [presence("dayuse", [dayuse]), ...(nappr ? [presence("nappr", [nappr])] : [])]));
  /** 20 hotels on Nappr at noon and 1pm: Nappr's best hour is noon, with a share of 20 of 20. */
  const noon = () => many(20, "brooklyn", ["12:00", "14:00"], ["12:00", "14:00"]);

  it("finds Nappr's best citywide hour and ranks hours by shortfall against its share", () => {
    const clock = buildClock([...noon(), ...many(30, "brooklyn", ["18:00", "22:00"]), ...many(20, "brooklyn", ["07:00", "10:00"]), ...many(5, "brooklyn", ["07:00", "10:00"], ["07:00", "10:00"])], "demo", AT);
    expect(napprBestHour(clock.all)).toEqual({ hour: 12, nappr: 20, market: 20 });
    expect(clock.findings.map((f) => [f.zone, f.hour, f.fromHour, f.toHour, f.market, f.nappr])).toEqual([
      ["all", 18, 18, 22, 30, 0],
      ["all", 7, 7, 10, 25, 5],
    ]);
    expect(clock.findings[0].text).toBe("At 6pm, 30 New York area hotels sell a day room somewhere. Nappr’s public page shows none of them.");
    expect(clock.findings[0].context).toBe("At noon it shows 20 of 20.");
    expect(clock.findings[1].context).toBeUndefined();
    expect(clock.findings[1].text).toBe("At 7am, 25 New York area hotels sell a day room somewhere. Nappr’s public page shows 5 of them.");
  });

  it("names the one hour Nappr falls furthest short, with that hour's counts, not a stretch's", () => {
    // Nappr's best hour: 25 of 100 at noon (a quarter). In the evening 80 hotels sell 5pm and Nappr has 20 of them, its
    // usual quarter; 20 of those also sell 10pm, where Nappr has none. A 5pm-to-9pm count would read 80 and 20, the
    // 5pm hour; the hour that falls short is 10pm.
    const base = [...many(25, "brooklyn", ["12:00", "14:00"], ["12:00", "14:00"]), ...many(75, "brooklyn", ["12:00", "14:00"])];
    const late = many(20, "brooklyn", ["17:00", "23:00"], ["17:00", "22:00"]);
    const early = many(60, "brooklyn", ["17:00", "18:00"]);
    const clock = buildClock([...base, ...late, ...early], "demo", AT);
    expect(clock.findings.map((f) => [f.zone, f.hour, f.market, f.nappr])).toEqual([["all", 22, 20, 0]]);
    expect(cell(clock.all, 22)).toMatchObject({ market: 20, nappr: 0 });
    // Its stretch is the best-ranked 2-to-4-hour stretch holding 10pm (11pm has no hotels): 7pm to 11pm.
    expect([clock.findings[0].fromHour, clock.findings[0].toHour]).toEqual([19, 23]);
    expect(clock.findings[0].text).toBe("At 10pm, 20 New York area hotels sell a day room somewhere. Nappr’s public page shows none of them.");
  });

  it("writes the private-mode sentence and context", () => {
    const clock = buildClock([...noon(), ...many(22, "brooklyn", ["18:00", "20:00"]), ...many(2, "brooklyn", ["18:00", "20:00"], ["18:00", "20:00"])], "private", AT);
    expect(clock.findings.map((f) => [f.text, f.context])).toEqual([
      ["At 6pm, 24 New York area hotels sell a day room somewhere. Nappr sells 2 of them.", "At noon it sells 20 of 20."],
    ]);
  });

  it("no findings when nothing falls short of Nappr's best share, or Nappr sells nothing", () => {
    expect(buildClock(noon(), "demo", AT).findings).toEqual([]);
    expect(buildClock(many(30, "brooklyn", ["18:00", "22:00"]), "demo", AT).findings).toEqual([]);
  });

  it("needs 20 hotels on the market in a city hour and 5 in a zone hour", () => {
    expect(buildClock([...noon(), ...many(19, "brooklyn", ["18:00", "22:00"])], "demo", AT).findings).toEqual([]);
    expect(buildClock([...noon(), ...many(4, "penn", ["18:00", "22:00"])], "demo", AT).findings).toEqual([]);
    const five = buildClock([...noon(), ...many(5, "penn", ["18:00", "22:00"])], "demo", AT).findings;
    expect(five.map((f) => [f.zone, f.hour, f.fromHour, f.toHour, f.market])).toEqual([["penn", 18, 18, 22, 5]]);
    expect(five[0].text).toBe("Near Penn Station at 6pm, 5 hotels sell a day room. Nappr’s public page shows none of them.");
    expect(five[0].context).toBe("At noon it shows 20 of 20.");
  });

  it("links a lone hour to itself, and a longer run of hours to a stretch of at most four", () => {
    const lone = buildClock([...noon(), ...many(25, "brooklyn", ["18:00", "19:00"])], "demo", AT).findings;
    expect(lone.map((x) => [x.hour, x.fromHour, x.toHour, x.market])).toEqual([[18, 18, 19, 25]]);
    const f = buildClock([...noon(), ...many(25, "brooklyn", ["15:00", "22:00"])], "demo", AT).findings;
    expect(f.map((x) => [x.hour, x.fromHour, x.toHour])).toEqual([[15, 15, 19]]);
  });

  it("only gives zone findings for priority zones", () => {
    expect(buildClock([...noon(), ...many(6, "queens", ["18:00", "22:00"])], "demo", AT).findings).toEqual([]);
  });

  it("ranks by hotels short, not by share: 10 with 4 on Nappr beats 5 with none", () => {
    const hotels = [...noon(), ...many(6, "midtown", ["18:00", "20:00"]), ...many(4, "midtown", ["18:00", "20:00"], ["18:00", "20:00"]), ...many(5, "penn", ["18:00", "20:00"])];
    const f = buildClock(hotels, "demo", AT).findings;
    expect(f.map((x) => [x.zone, x.hour, x.market, x.nappr])).toEqual([
      ["midtown", 18, 10, 4],
      ["penn", 18, 5, 0],
    ]);
  });

  it("scales the expected count by Nappr's best-hour share", () => {
    // Best hour: 10 of 40 on Nappr (a quarter). A stretch of 20 with 5 on Nappr is exactly at that share.
    const base = [...many(10, "brooklyn", ["12:00", "14:00"], ["12:00", "14:00"]), ...many(30, "brooklyn", ["12:00", "14:00"])];
    expect(buildClock([...base, ...many(15, "brooklyn", ["18:00", "20:00"]), ...many(5, "brooklyn", ["18:00", "20:00"], ["18:00", "20:00"])], "demo", AT).findings.filter((x) => x.fromHour === 18)).toEqual([]);
    // 4 on Nappr instead of 5 is one hotel short: kept.
    const short = buildClock([...base, ...many(16, "brooklyn", ["18:00", "20:00"]), ...many(4, "brooklyn", ["18:00", "20:00"], ["18:00", "20:00"])], "demo", AT).findings;
    expect(short.map((x) => [x.hour, x.market, x.nappr])).toEqual([[18, 20, 4]]);
    expect(scaledShortfall({ market: 20, nappr: 4 }, { hour: 12, nappr: 10, market: 40 })).toBe(40);
    expect(short[0].context).toBe("At noon it shows 10 of 40.");
  });

  it("prefers the larger market on an equal shortfall, then the earlier hour", () => {
    const tie = buildClock([...noon(), ...many(5, "penn", ["08:00", "10:00"]), ...many(5, "penn", ["14:00", "16:00"])], "demo", AT);
    expect(tie.findings.filter((f) => f.zone === "penn").map((f) => f.hour)).toEqual([8]);
    const bigger = buildClock([...noon(), ...many(6, "penn", ["08:00", "09:00"]), ...many(12, "penn", ["14:00", "15:00"], ["14:00", "15:00"]), ...many(6, "penn", ["14:00", "15:00"])], "demo", AT);
    // 8am: 6 with none on Nappr (6 short at a share of 1). 2pm: 18 with 12 on Nappr (6 short): the larger market wins.
    expect(bigger.findings.filter((f) => f.zone === "penn").map((f) => [f.hour, f.market, f.nappr])).toEqual([[14, 18, 12]]);
  });

  it("picks the stretch around the hour as the best-ranked stretch holding it, or the hour alone", () => {
    const hotels = [...noon(), ...many(25, "brooklyn", ["17:00", "20:00"]), ...many(25, "brooklyn", ["22:00", "23:00"])];
    const clock = buildClock(hotels, "demo", AT);
    const best = napprBestHour(clock.all)!;
    const hours = hotels.map(hotelHours);
    expect(stretchAround(clock.all, hours, 20, 18, best)).toEqual({ fromHour: 17, toHour: 20 });
    expect(stretchAround(clock.all, hours, 20, 22, best)).toEqual({ fromHour: 22, toHour: 23 });
  });

  it("puts the city first on a tie, orders by shortfall and stops at six", () => {
    const hotels = [
      ...noon(),
      ...many(40, "brooklyn", ["06:00", "08:00"]),
      ...many(30, "brooklyn", ["20:00", "22:00"]),
      ...many(9, "midtown", ["16:00", "18:00"]),
      ...many(8, "penn", ["16:00", "18:00"]),
      ...many(7, "fidi", ["16:00", "18:00"]),
      ...many(6, "jfk", ["16:00", "18:00"]),
      ...many(5, "lga", ["16:00", "18:00"]),
    ];
    const { findings } = buildClock(hotels, "demo", AT);
    expect(findings).toHaveLength(6);
    expect(findings.map((f) => [f.zone, f.market])).toEqual([
      ["all", 40],
      ["all", 35],
      ["midtown", 9],
      ["penn", 8],
      ["fidi", 7],
      ["jfk", 6],
    ]);
    expect(findings.filter((f) => f.context)).toHaveLength(1);
  });

  it("Nappr is a subset of the market in every finding", () => {
    // A hotel on Nappr only, at hours no other site sells: it still counts toward the market.
    const hotels = [...noon(), ...many(20, "brooklyn", ["18:00", "20:00"]), hotel("brooklyn", [presence("nappr", [["18:00", "20:00"]])])];
    const [f] = buildClock(hotels, "demo", AT).findings;
    expect([f.market, f.nappr]).toEqual([21, 1]);
  });

  it("is deterministic regardless of hotel order", () => {
    const hotels = [...noon(), ...many(6, "penn", ["12:00", "16:00"]), ...many(2, "penn", ["12:00", "16:00"], ["13:00", "14:00"]), ...many(25, "lga", ["06:00", "09:00"])];
    const a = buildClock(hotels, "demo", AT);
    const b = buildClock([...hotels].reverse(), "demo", AT);
    expect(b).toEqual(a);
  });
});

describe("finding sentences", () => {
  const h = (market: number, nappr: number) => ({ hour: 16, market, nappr });
  it("uses the singular for one hotel", () => {
    expect(findingText("all", h(1, 0), "demo")).toBe("At 4pm, 1 New York area hotel sells a day room somewhere. Nappr’s public page shows none of them.");
    expect(findingText("penn", h(1, 1), "demo")).toBe("Near Penn Station at 4pm, 1 hotel sells a day room. Nappr’s public page shows 1 of them.");
  });
  it("names one hour, in both modes", () => {
    expect(findingText("all", { hour: 22, market: 40, nappr: 4 }, "demo")).toBe(
      "At 10pm, 40 New York area hotels sell a day room somewhere. Nappr’s public page shows 4 of them.",
    );
    expect(findingText("lga", { hour: 9, market: 18, nappr: 3 }, "demo")).toBe("Near LaGuardia at 9am, 18 hotels sell a day room. Nappr’s public page shows 3 of them.");
    expect(findingText("penn", { hour: 12, market: 14, nappr: 2 }, "private")).toBe("Near Penn Station at noon, 14 hotels sell a day room. Nappr sells 2 of them.");
    expect(findingText("all", { hour: 7, market: 24, nappr: 0 }, "private")).toBe("At 7am, 24 New York area hotels sell a day room somewhere. Nappr sells none of them.");
  });
  it("words a stretch the reader chose as a stretch", () => {
    expect(stretchText("all", { fromHour: 18, toHour: 22, market: 101, nappr: 24 }, "demo")).toBe(
      "From 6pm to 10pm, 101 New York area hotels sell a day room somewhere. Nappr’s public page shows 24 of them.",
    );
    expect(stretchText("penn", { fromHour: 16, toHour: 18, market: 14, nappr: 2 }, "private")).toBe(
      "Near Penn Station, 14 hotels sell a day room between 4pm and 6pm. Nappr sells 2 of them.",
    );
    expect(stretchText("jfk", { fromHour: 22, toHour: 24, market: 1, nappr: 0 }, "private")).toBe(
      "Near JFK, 1 hotel sells a day room between 10pm and midnight. Nappr sells none of them.",
    );
  });
  it("has a lead-in for each priority zone", () => {
    expect(Object.keys(ZONE_LEAD_IN).sort()).toEqual([...PRIORITY_ZONES].sort());
    expect(PRIORITY_ZONES.map(zoneLeadIn)).toEqual([
      "In Midtown",
      "Near Penn Station",
      "In the Financial District",
      "Near JFK",
      "Near LaGuardia",
    ]);
    expect(zoneLeadIn("brooklyn")).toBe("In Brooklyn");
  });
});

describe("the clock over the real seed", () => {
  const hotels = (seed as unknown as { snapshot: { hotels: Hotel[] } }).snapshot.hotels;
  const clock = buildClock(hotels, "demo", AT);

  it("reads the seed", () => {
    expect(hotels.length).toBeGreaterThan(200);
    expect(clock.all.hotels).toBeGreaterThan(200);
  });

  it("city row equals the sum of zone rows, hour by hour", () => {
    expect(clock.zones.reduce((n, r) => n + r.hotels, 0)).toBe(clock.all.hotels);
    for (const hour of DAY_HOURS) {
      for (const key of ["market", "nappr", "open"] as const) {
        const sum = clock.zones.reduce((n, r) => n + cell(r, hour)[key], 0);
        expect(sum, `${key} at ${hour}`).toBe(cell(clock.all, hour)[key]);
      }
    }
  });

  it("zones are in ZONE_ORDER and every cell has open <= market", () => {
    const order = clock.zones.map((r) => ZONE_ORDER.indexOf(r.zone as ZoneId));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const row of [clock.all, ...clock.zones]) {
      expect(row.cells).toHaveLength(DAY_HOURS.length);
      for (const c of row.cells) {
        expect(c.open).toBeLessThanOrEqual(c.market);
        expect(c.market).toBeLessThanOrEqual(row.hotels);
        expect(c.nappr).toBeLessThanOrEqual(row.hotels);
      }
    }
  });

  it("findings are at most six and each sentence matches its hour's numbers", () => {
    expect(clock.findings.length).toBeGreaterThan(0);
    expect(clock.findings.length).toBeLessThanOrEqual(6);
    const best = napprBestHour(clock.all)!;
    for (const f of clock.findings) {
      const row = f.zone === "all" ? clock.all : clock.zones.find((r) => r.zone === f.zone)!;
      expect(row).toBeDefined();
      const min = f.zone === "all" ? 20 : 5;
      // The hour is inside its stretch; the stretch is the hour alone or 2 to 4 hours, each over the floor.
      expect(f.fromHour <= f.hour && f.hour < f.toHour).toBe(true);
      const len = f.toHour - f.fromHour;
      expect(len === 1 || (len >= 2 && len <= 4)).toBe(true);
      for (let h = f.fromHour; h < f.toHour; h++) expect(cell(row, h).market).toBeGreaterThanOrEqual(min);
      // The counts are the hour's own cell, recounted from the hotels themselves.
      expect([f.market, f.nappr]).toEqual([cell(row, f.hour).market, cell(row, f.hour).nappr]);
      const mask = rangeMask(f.hour, f.hour + 1);
      const inRow = hotels.filter((h) => f.zone === "all" || h.zone.id === f.zone).map(hotelHours);
      const market = inRow.filter((h) => (h.market & mask) !== 0);
      expect(f.market).toBe(market.length);
      expect(f.nappr).toBe(market.filter((h) => (h.nappr & mask) !== 0).length);
      expect(scaledShortfall(f, best)).toBeGreaterThanOrEqual(best.market);
      // No other hour of the row (or of the city's half-day) over the floor falls further short.
      const half = (h: number) => (f.zone === "all" ? h < 12 === f.hour < 12 : true);
      for (const c of row.cells.filter((c) => c.market >= min && half(c.hour))) {
        expect(scaledShortfall(c, best), `${f.zone} ${c.hour}`).toBeLessThanOrEqual(scaledShortfall(f, best));
      }
      const n = f.nappr === 0 ? "none" : String(f.nappr);
      const hotelsWord = f.market === 1 ? "hotel sells" : "hotels sell";
      const expected =
        f.zone === "all"
          ? `At ${formatHour(f.hour)}, ${f.market} New York area ${hotelsWord} a day room somewhere. Nappr’s public page shows ${n} of them.`
          : `${zoneLeadIn(f.zone)} at ${formatHour(f.hour)}, ${f.market} ${hotelsWord} a day room. Nappr’s public page shows ${n} of them.`;
      expect(f.text).toBe(expected);
      expect(f.text).not.toMatch(/undefined|NaN|unsold|empty/);
    }
    const cityCount = clock.findings.filter((f) => f.zone === "all").length;
    expect(clock.findings.slice(0, cityCount).every((f) => f.zone === "all")).toBe(true);
    expect(cityCount).toBeLessThanOrEqual(2);
    expect(clock.findings[0].context).toMatch(/^At \S+ it shows \d+ of \d+\.$/);
    expect(clock.findings.slice(1).every((f) => f.context === undefined)).toBe(true);
  });

  it("Nappr is a subset of the market in every cell of every row", () => {
    for (const row of [clock.all, ...clock.zones]) {
      for (const c of row.cells) expect(c.nappr, `${row.zone} ${c.hour}`).toBeLessThanOrEqual(c.market);
    }
    for (const h of hotels) {
      const hours = hotelHours(h);
      expect(hours.nappr & ~hours.market).toBe(0);
    }
  });

  it("states how many hotels are not on the clock", () => {
    expect(clock.hotelsTotal).toBe(hotels.length);
    expect(clock.hotelsWithoutHours).toBe(hotels.filter((h) => h.presence.length > 0).length - clock.all.hotels);
  });

  it("every hotel's hours agree with fillsHours", () => {
    for (const h of hotels) {
      const hours = hotelHours(h);
      expect(fillsHours(hours, { fromHour: 6, toHour: 24 })).toBe((hours.market & ~hours.nappr & rangeMask(6, 24)) !== 0);
    }
  });
});
