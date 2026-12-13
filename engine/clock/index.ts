/**
 * The market clock. For each zone and each shown hour: how many hotels have a room for sale that hour on
 * the market (ROOM_PLATFORMS), how many on Nappr, and the shortfall. Pure: same hotels in, same clock out.
 * Every hour count comes from shared/hours.ts, so the clock and the leads filter agree.
 */
import { PRIORITY_ZONES, ROOM_PLATFORMS, ZONE_ORDER, ZONES } from "../../shared/constants";
import {
  brushCounts,
  DAY_HOURS,
  formatHour,
  hasHour,
  openHours,
  rangeMask,
  slotsMask,
  type HourRange,
} from "../../shared/hours";
import type {
  ClockCell,
  ClockFinding,
  ClockRow,
  DataMode,
  Hotel,
  HotelHours,
  MarketClock,
  PlatformId,
  ZoneId,
} from "../../shared/types";

const ROOM_SET = new Set<PlatformId>(ROOM_PLATFORMS);

/**
 * Label of the whole-market row. "Area", not the city: the day-use sites' New York pages also list hotels in New Jersey
 * (about 50 in the bundled dataset), Long Island and Westchester, and every one of them is counted here.
 */
export const CITY_LABEL = "New York area";
/** An hour counts only with at least this many hotels on the market, and a stretch only when every hour in it does. */
export const CITY_MIN_MARKET = 20;
export const ZONE_MIN_MARKET = 5;
export const MIN_STRETCH_HOURS = 2;
export const MAX_STRETCH_HOURS = 4;
export const MAX_FINDINGS = 6;

/** How a sentence opens for each priority zone. */
export const ZONE_LEAD_IN: Record<string, string> = {
  midtown: "In Midtown",
  penn: "Near Penn Station",
  fidi: "In the Financial District",
  jfk: "Near JFK",
  lga: "Near LaGuardia",
};

export function zoneLeadIn(zone: ZoneId): string {
  return ZONE_LEAD_IN[zone] ?? `In ${ZONES[zone]?.label ?? zone}`;
}

/**
 * Market = whole hours a day room is for sale on any site that lists hours: every ROOM_PLATFORMS site and Nappr
 * itself, so Nappr is always a subset. nappr = whole hours sold on Nappr. ResortPass lists no hours.
 */
export function hotelHours(hotel: Hotel): HotelHours {
  let market = 0;
  let nappr = 0;
  for (const p of hotel.presence) {
    if (ROOM_SET.has(p.platform)) market |= slotsMask(p.slots);
    else if (p.platform === "nappr") nappr |= slotsMask(p.slots);
  }
  return { market: market | nappr, nappr };
}

/** True when the hotel would add at least one hour of `range` to Nappr (the leads `?hours=` filter). */
export function fillsHours(hours: HotelHours, range: HourRange): boolean {
  return (openHours(hours) & rangeMask(range.fromHour, range.toHour)) !== 0;
}

/** At least one window on a room platform or on Nappr. */
function hasWindows(hotel: Hotel): boolean {
  return hotel.presence.some((p) => (ROOM_SET.has(p.platform) || p.platform === "nappr") && p.slots.length > 0);
}

function buildRow(zone: ZoneId | "all", label: string, priority: boolean, hours: HotelHours[]): ClockRow {
  const cells: ClockCell[] = DAY_HOURS.map((hour) => {
    let market = 0;
    let nappr = 0;
    let open = 0;
    for (const h of hours) {
      const m = hasHour(h.market | h.nappr, hour);
      const n = hasHour(h.nappr, hour);
      if (m) market++;
      if (n) nappr++;
      if (m && !n) open++;
    }
    return { hour, market, nappr, open };
  });
  return { zone, label, priority, hotels: hours.length, cells };
}

export interface Stretch {
  fromHour: number;
  toHour: number;
  market: number;
  nappr: number;
}

/** Nappr's best citywide hour: the most hotels on Nappr, then the larger share of the market, then the earlier hour. */
export interface BestHour {
  hour: number;
  nappr: number;
  market: number;
}

export function napprBestHour(all: ClockRow): BestHour | undefined {
  let best: BestHour | undefined;
  for (const c of all.cells) {
    if (c.market === 0 || c.nappr === 0) continue;
    if (
      !best ||
      c.nappr > best.nappr ||
      (c.nappr === best.nappr && c.nappr * best.market > best.nappr * c.market)
    ) {
      best = { hour: c.hour, nappr: c.nappr, market: c.market };
    }
  }
  return best;
}

/**
 * Shortfall against Nappr's best hour, scaled by the best hour's market so it stays an integer:
 * (market x share - nappr) x best.market = market x best.nappr - nappr x best.market.
 */
export function scaledShortfall(s: { market: number; nappr: number }, best: BestHour): number {
  return s.market * best.nappr - s.nappr * best.market;
}

/** One hour of a row: the hotels selling a day room that hour, and how many of them Nappr sells. */
export interface HourCount {
  hour: number;
  market: number;
  nappr: number;
}

/** Negative when `a` ranks before `b`: larger shortfall, then larger market, then the earlier hour. */
function compareHours(best: BestHour) {
  return (a: HourCount, b: HourCount): number =>
    scaledShortfall(b, best) - scaledShortfall(a, best) || b.market - a.market || a.hour - b.hour;
}

/** Negative when `a` ranks before `b`: larger shortfall, then larger market, then longer, then earlier. */
function compareStretches(best: BestHour) {
  return (a: Stretch, b: Stretch): number => {
    const byShortfall = scaledShortfall(b, best) - scaledShortfall(a, best);
    if (byShortfall !== 0) return byShortfall;
    if (a.market !== b.market) return b.market - a.market;
    const lenA = a.toHour - a.fromHour;
    const lenB = b.toHour - b.fromHour;
    if (lenA !== lenB) return lenB - lenA;
    return a.fromHour - b.fromHour;
  };
}

/** Every stretch of 2 to 4 shown hours in which each hour has at least `minMarket` hotels on the market. */
export function rowStretches(row: ClockRow, hours: HotelHours[], minMarket: number): Stretch[] {
  const out: Stretch[] = [];
  const cells = row.cells;
  for (let i = 0; i < cells.length; i++) {
    for (let len = MIN_STRETCH_HOURS; len <= MAX_STRETCH_HOURS && i + len <= cells.length; len++) {
      const slice = cells.slice(i, i + len);
      if (!slice.every((c) => c.market >= minMarket)) break;
      const fromHour = slice[0].hour;
      const toHour = slice[slice.length - 1].hour + 1;
      const { market, nappr } = brushCounts(hours, { fromHour, toHour });
      out.push({ fromHour, toHour, market, nappr });
    }
  }
  return out;
}

/** The hours of a row with at least `minMarket` hotels on the market, with that hour's own counts. */
function rowHours(row: ClockRow, minMarket: number): HourCount[] {
  return row.cells.filter((c) => c.market >= minMarket).map((c) => ({ hour: c.hour, market: c.market, nappr: c.nappr }));
}

/**
 * The stretch a finding links to (Leads, the brush): the best-ranked stretch of 2 to 4 hours that holds the finding's
 * hour, or the hour alone when no such stretch does.
 */
export function stretchAround(row: ClockRow, hours: HotelHours[], minMarket: number, hour: number, best: BestHour): HourRange {
  const holding = rowStretches(row, hours, minMarket).filter((s) => s.fromHour <= hour && hour < s.toHour);
  const s = [...holding].sort(compareStretches(best))[0];
  return s ? { fromHour: s.fromHour, toHour: s.toHour } : { fromHour: hour, toHour: hour + 1 };
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function napprClause(nappr: number, mode: DataMode): string {
  const count = nappr === 0 ? "none" : String(nappr);
  return mode === "private" ? `Nappr sells ${count} of them.` : `Nappr’s public page shows ${count} of them.`;
}

/** A finding's sentence, for one hour: "At 10pm, 40 New York area hotels sell a day room somewhere. Nappr’s public page shows 4 of them." */
export function findingText(zone: ZoneId | "all", h: HourCount, mode: DataMode): string {
  const at = formatHour(h.hour);
  const verb = plural(h.market, "hotel sells", "hotels sell");
  if (zone === "all") return `At ${at}, ${h.market} ${CITY_LABEL} ${verb} a day room somewhere. ${napprClause(h.nappr, mode)}`;
  return `${zoneLeadIn(zone)} at ${at}, ${h.market} ${verb} a day room. ${napprClause(h.nappr, mode)}`;
}

/**
 * A count over a stretch the reader chose (Lucy asked for hours): hotels selling at least one hour of it. Never used for
 * a finding, whose numbers are one hour's.
 */
export function stretchText(zone: ZoneId | "all", s: Stretch, mode: DataMode): string {
  const from = formatHour(s.fromHour);
  const to = formatHour(s.toHour);
  if (zone === "all") {
    const subject = `${s.market} ${CITY_LABEL} ${plural(s.market, "hotel sells", "hotels sell")}`;
    return `From ${from} to ${to}, ${subject} a day room somewhere. ${napprClause(s.nappr, mode)}`;
  }
  const subject = `${s.market} ${plural(s.market, "hotel sells", "hotels sell")}`;
  return `${zoneLeadIn(zone)}, ${subject} a day room between ${from} and ${to}. ${napprClause(s.nappr, mode)}`;
}

/** "At 1pm it shows 69 of 255." (demo) / "At 1pm it sells 69 of 255." (private). */
export function contextText(best: BestHour, mode: DataMode): string {
  return `At ${formatHour(best.hour)} it ${mode === "private" ? "sells" : "shows"} ${best.nappr} of ${best.market}.`;
}

function toFinding(zone: ZoneId | "all", label: string, h: HourCount, stretch: HourRange, mode: DataMode): ClockFinding {
  return {
    zone,
    zoneLabel: label,
    hour: h.hour,
    fromHour: stretch.fromHour,
    toHour: stretch.toHour,
    market: h.market,
    nappr: h.nappr,
    text: findingText(zone, h, mode),
  };
}

export function buildClock(hotels: Hotel[], mode: DataMode, generatedAt?: string): MarketClock {
  const counted = hotels.filter(hasWindows);
  const allHours = counted.map(hotelHours);
  const all = buildRow("all", CITY_LABEL, false, allHours);

  const zoneHours = new Map<ZoneId, HotelHours[]>();
  counted.forEach((hotel, i) => {
    const list = zoneHours.get(hotel.zone.id) ?? [];
    list.push(allHours[i]);
    zoneHours.set(hotel.zone.id, list);
  });
  const zones: ClockRow[] = [];
  for (const zone of ZONE_ORDER) {
    const list = zoneHours.get(zone);
    if (!list || list.length === 0) continue;
    zones.push(buildRow(zone, ZONES[zone].label, ZONES[zone].priority, list));
  }

  const findings: ClockFinding[] = [];
  const bestHour = napprBestHour(all);
  if (bestHour) {
    // Each finding is one hour, ranked by how far Nappr's share that hour falls below its best-hour share.
    const cmp = compareHours(bestHour);
    // A finding must fall short of Nappr's best-hour share by at least one whole hotel.
    const keep = (h: HourCount | undefined): h is HourCount => h !== undefined && scaledShortfall(h, bestHour) >= bestHour.market;
    const bestOf = (list: HourCount[]) => [...list].sort(cmp)[0];
    const candidates: { zone: ZoneId | "all"; row: ClockRow; hours: HotelHours[]; min: number; hour: HourCount }[] = [];
    // The whole city: the best hour before noon, the best at or after noon.
    const cityHours = rowHours(all, CITY_MIN_MARKET);
    for (const h of [bestOf(cityHours.filter((x) => x.hour < 12)), bestOf(cityHours.filter((x) => x.hour >= 12))]) {
      if (keep(h)) candidates.push({ zone: "all", row: all, hours: allHours, min: CITY_MIN_MARKET, hour: h });
    }
    for (const zone of PRIORITY_ZONES) {
      const row = zones.find((r) => r.zone === zone);
      if (!row) continue;
      const h = bestOf(rowHours(row, ZONE_MIN_MARKET));
      if (keep(h)) candidates.push({ zone, row, hours: zoneHours.get(zone) ?? [], min: ZONE_MIN_MARKET, hour: h });
    }
    const order = (z: ZoneId | "all") => (z === "all" ? -1 : ZONE_ORDER.indexOf(z));
    candidates.sort((a, b) => cmp(a.hour, b.hour) || order(a.zone) - order(b.zone));
    for (const c of candidates.slice(0, MAX_FINDINGS)) {
      const stretch = stretchAround(c.row, c.hours, c.min, c.hour.hour, bestHour);
      findings.push(toFinding(c.zone, c.zone === "all" ? CITY_LABEL : ZONES[c.zone].label, c.hour, stretch, mode));
    }
    if (findings.length) findings[0].context = contextText(bestHour, mode);
  }

  return {
    generatedAt: generatedAt ?? new Date().toISOString(),
    inventoryMode: mode,
    platforms: [...ROOM_PLATFORMS],
    all,
    zones,
    findings,
    hotelsTotal: hotels.length,
    hotelsWithoutHours: hotels.filter((h) => !hasWindows(h) && h.presence.length > 0).length,
  };
}
