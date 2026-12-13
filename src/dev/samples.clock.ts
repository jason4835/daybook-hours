/**
 * DEV ONLY. A market clock for UI tests and the dev gallery. Never imported by a shipped screen.
 * The city and Midtown hour counts are the demo dataset's (Dec 11); Penn Station's mornings and the other zones'
 * shapes are illustrative, kept small so they read as samples.
 */
import type { ClockCell, ClockFinding, ClockRow, HotelHours, MarketClock, ZoneId } from "@shared/types";
// Relative, not @shared: the mock Vite config loads this file, and the config loader has no aliases.
import { DAY_HOURS, rangeMask } from "../../shared/hours";
import { ZONES } from "../../shared/constants";

function cells(market: number[], nappr: number[]): ClockCell[] {
  return DAY_HOURS.map((hour, i) => ({ hour, market: market[i] ?? 0, nappr: nappr[i] ?? 0, open: Math.max(0, (market[i] ?? 0) - (nappr[i] ?? 0)) }));
}

function row(zone: ZoneId | "all", hotels: number, market: number[], nappr: number[]): ClockRow {
  return {
    zone,
    label: zone === "all" ? "New York area" : ZONES[zone].label,
    priority: zone === "all" ? false : ZONES[zone].priority,
    hotels,
    cells: cells(market, nappr),
  };
}

// 6am .. 11pm
const CITY_MARKET = [10, 25, 86, 137, 241, 253, 256, 257, 248, 229, 169, 127, 96, 88, 72, 56, 39, 4];
const CITY_NAPPR = [2, 3, 16, 31, 60, 66, 68, 69, 66, 56, 40, 26, 18, 16, 13, 9, 3, 0];
const MIDTOWN_MARKET = [2, 2, 11, 12, 44, 49, 49, 49, 47, 46, 29, 15, 8, 7, 6, 4, 3, 1];
const MIDTOWN_NAPPR = [1, 1, 3, 3, 18, 20, 20, 20, 19, 15, 9, 2, 1, 1, 1, 0, 0, 0];
const PENN_MARKET = [0, 1, 4, 6, 14, 15, 15, 15, 14, 12, 9, 6, 5, 4, 3, 2, 0, 0];
const PENN_NAPPR = [0, 0, 1, 2, 6, 7, 7, 7, 6, 4, 2, 1, 0, 0, 0, 0, 0, 0];
const FIDI_MARKET = [1, 2, 6, 9, 18, 19, 19, 19, 18, 17, 12, 8, 5, 4, 3, 2, 1, 0];
const FIDI_NAPPR = [0, 0, 1, 2, 5, 6, 6, 6, 6, 5, 3, 2, 1, 1, 0, 0, 0, 0];
const JFK_MARKET = [3, 5, 9, 10, 12, 12, 12, 12, 12, 11, 9, 8, 7, 7, 6, 5, 4, 1];
const JFK_NAPPR = [0, 1, 2, 3, 4, 4, 4, 4, 4, 4, 3, 3, 2, 2, 1, 1, 0, 0];
const BROOKLYN_MARKET = [0, 1, 5, 9, 17, 18, 18, 18, 17, 16, 11, 7, 5, 4, 3, 2, 1, 0];
const BROOKLYN_NAPPR = [0, 0, 1, 2, 4, 4, 4, 4, 4, 3, 2, 1, 0, 0, 0, 0, 0, 0];

/** What buildClock finds in the sample rows above: one hour each (Nappr's best is 1pm, 69 of 257), with the stretch it links to. */
export const sampleFindings: ClockFinding[] = [
  {
    zone: "all",
    zoneLabel: "New York area",
    hour: 17,
    fromHour: 17,
    toHour: 21,
    market: 127,
    nappr: 26,
    text: "At 5pm, 127 New York area hotels sell a day room somewhere. Nappr’s public page shows 26 of them.",
    context: "At 1pm it shows 69 of 257.",
  },
  {
    zone: "all",
    zoneLabel: "New York area",
    hour: 8,
    fromHour: 7,
    toHour: 9,
    market: 86,
    nappr: 16,
    text: "At 8am, 86 New York area hotels sell a day room somewhere. Nappr’s public page shows 16 of them.",
  },
  {
    zone: "penn",
    zoneLabel: "Penn Station",
    hour: 18,
    fromHour: 18,
    toHour: 19,
    market: 5,
    nappr: 0,
    text: "Near Penn Station at 6pm, 5 hotels sell a day room. Nappr’s public page shows none of them.",
  },
];

export const sampleClock: MarketClock = {
  generatedAt: "2026-12-11T11:00:00.000Z",
  inventoryMode: "demo",
  platforms: ["dayuse", "hotelsbyday", "byhours", "daybreak", "direct"],
  all: row("all", 271, CITY_MARKET, CITY_NAPPR),
  zones: [
    row("midtown", 52, MIDTOWN_MARKET, MIDTOWN_NAPPR),
    row("penn", 17, PENN_MARKET, PENN_NAPPR),
    row("fidi", 21, FIDI_MARKET, FIDI_NAPPR),
    row("jfk", 14, JFK_MARKET, JFK_NAPPR),
    row("brooklyn", 20, BROOKLYN_MARKET, BROOKLYN_NAPPR),
  ],
  findings: sampleFindings,
  hotelsTotal: 277,
  hotelsWithoutHours: 6,
};

/** A clock with no hours read yet. */
export const emptyClock: MarketClock = {
  ...sampleClock,
  all: row("all", 0, [], []),
  zones: [],
  findings: [],
};

/** Hotels as hour masks, for the brushed-sentence tests. */
export const sampleHotelHours: { id: string; hours?: HotelHours }[] = [
  // Evenings on the market only.
  { id: "a", hours: { market: rangeMask(17, 23), nappr: 0 } },
  // Evenings on both.
  { id: "b", hours: { market: rangeMask(16, 22), nappr: rangeMask(18, 20) } },
  // Midday hump on both.
  { id: "c", hours: { market: rangeMask(10, 16), nappr: rangeMask(10, 16) } },
  // Early mornings on the market, midday on Nappr.
  { id: "d", hours: { market: rangeMask(6, 10), nappr: rangeMask(11, 15) } },
  // Only on Nappr in the evening.
  { id: "e", hours: { market: 0, nappr: rangeMask(18, 21) } },
  // No hours at all (the API has not sent them).
  { id: "f" },
];
