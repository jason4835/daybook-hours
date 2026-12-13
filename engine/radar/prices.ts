/**
 * Price and time-slot comparisons between Nappr and competitors for the same hotel.
 *
 * A price is only ever paired with the window it belongs to: an exact offer with its own slot, a listing's "from"
 * price with the windows that listing shows (when it shows several, the stay the price buys is one of them, so its
 * length is only known when they all have about the same length). Of all the possible pairs, the comparison shows
 * the like-for-like one with the closest windows, preferring exact offers for the same window and date.
 *
 * Dearer / cheaper / parity is claimed only for like-for-like stays (shared/types PriceComparison.flag): both sides
 * one bookable stay of at most MAX_STAY_HOURS, lengths within STAY_MATCH_MIN of each other. A 15-hour band on
 * Nappr's card is the window day stays are sold in, not a stay, so it is listed as "not_comparable".
 */
import {
  DAY_WINDOWS,
  MAX_STAY_HOURS,
  MIN_ROOM_PRICE,
  PLATFORM_ORDER,
  PRICE_FLAG_PCT,
  ROOM_PLATFORMS,
  STAY_MATCH_MIN,
  TONIGHT_MAX_DAYS_APART,
  ZONE_ORDER,
} from "../../shared/constants";
import type {
  CompetitorId,
  DayPrice,
  DayRatio,
  DayWindow,
  Hotel,
  PlatformId,
  PlatformPresence,
  PriceComparison,
  PricePoint,
  SlotComparison,
  SlotFlag,
  TimeSlot,
  TonightCell,
  TonightMarket,
  ZoneId,
} from "../../shared/types";
import { toLocal } from "../inventory/csv";
import { COMPETITORS } from "./coverage";

const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;
const MAX_STAY_MIN = MAX_STAY_HOURS * 60;

/** One price a platform shows, with the window it buys and every stay length it could stand for. */
interface Candidate {
  price: number;
  slot: TimeSlot;
  basis: PricePoint["basis"];
  date?: string;
  /** Stay lengths this price may be for: one for an exact offer, every shown window's for a "from" price. */
  lengths: number[];
}

const isRoomPrice = (p: number | undefined): p is number => p !== undefined && Number.isFinite(p) && p >= MIN_ROOM_PRICE;

/** The prices a platform shows, each with its window. Exact offers when there are any (cheapest per window and date). */
export function priceCandidates(p: PlatformPresence): Candidate[] {
  const offers = p.offers.filter((o) => o.slot.durationMin > 0 && isRoomPrice(o.price));
  if (offers.length) {
    const cheapest = new Map<string, Candidate>();
    for (const o of offers) {
      const key = `${o.date ?? ""}|${o.slot.start}-${o.slot.end}`;
      const known = cheapest.get(key);
      if (!known || o.price < known.price) {
        cheapest.set(key, { price: o.price, slot: o.slot, basis: "offer", date: o.date, lengths: [o.slot.durationMin] });
      }
    }
    return [...cheapest.values()];
  }
  const slots = p.slots.filter((s) => s.durationMin > 0);
  if (!isRoomPrice(p.fromPrice) || slots.length === 0) return [];
  const lengths = slots.map((s) => s.durationMin);
  return slots.map((slot) => ({ price: p.fromPrice as number, slot, basis: "from_price" as const, lengths }));
}

const minutes = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

/** Both sides are one bookable stay and every length either price may be for is within STAY_MATCH_MIN. */
export function likeForLike(a: Candidate, b: Candidate): boolean {
  if ([...a.lengths, ...b.lengths].some((l) => l > MAX_STAY_MIN)) return false;
  return a.lengths.every((x) => b.lengths.every((y) => Math.abs(x - y) <= STAY_MATCH_MIN));
}

function windowDistance(a: TimeSlot, b: TimeSlot): number {
  return Math.abs(minutes(a.start) - minutes(b.start)) + Math.abs(minutes(a.end) - minutes(b.end));
}

function sameOfferWindow(a: Candidate, b: Candidate): boolean {
  return a.basis === "offer" && b.basis === "offer" && windowDistance(a.slot, b.slot) === 0 && (a.date ?? "") === (b.date ?? "");
}

/** Dated offers on both sides are only compared for the same date. */
function datesAgree(a: Candidate, b: Candidate): boolean {
  return a.date === undefined || b.date === undefined || a.date === b.date;
}

function point(p: PlatformPresence, c: Candidate): PricePoint {
  const ambiguous = new Set(c.lengths).size > 1;
  const perHour = c.slot.durationMin <= MAX_STAY_MIN && !ambiguous ? round2(c.price / (c.slot.durationMin / 60)) : undefined;
  return {
    platform: p.platform,
    price: c.price,
    ...(perHour !== undefined ? { perHour } : {}),
    slot: c.slot,
    date: c.date,
    url: p.url,
    basis: c.basis,
  };
}

export interface PricePair {
  nappr: PricePoint;
  competitor: PricePoint;
  likeForLike: boolean;
}

/**
 * The fairest pair of prices to compare, or undefined when one side shows no room price with a window.
 * Order of preference: like-for-like stays; exact offers for the same window and date; the closest windows;
 * exact offers over "from" prices; then the cheapest.
 */
export function pricePair(nappr: PlatformPresence, competitor: PlatformPresence): PricePair | undefined {
  const ns = priceCandidates(nappr);
  const cs = priceCandidates(competitor);
  const pairs = ns.flatMap((n) => cs.filter((c) => datesAgree(n, c)).map((c) => ({ n, c, fair: likeForLike(n, c) })));
  if (pairs.length === 0) return undefined;
  const offerCount = (x: { n: Candidate; c: Candidate }) => Number(x.n.basis === "offer") + Number(x.c.basis === "offer");
  pairs.sort(
    (x, y) =>
      Number(y.fair) - Number(x.fair) ||
      Number(sameOfferWindow(y.n, y.c)) - Number(sameOfferWindow(x.n, x.c)) ||
      windowDistance(x.n.slot, x.c.slot) - windowDistance(y.n.slot, y.c.slot) ||
      offerCount(y) - offerCount(x) ||
      x.n.price - y.n.price ||
      x.c.price - y.c.price ||
      x.n.slot.start.localeCompare(y.n.slot.start) ||
      x.c.slot.start.localeCompare(y.c.slot.start),
  );
  const best = pairs[0];
  return { nappr: point(nappr, best.n), competitor: point(competitor, best.c), likeForLike: best.fair };
}

/** The two price points to compare, or undefined when the hotel cannot be compared at all. */
export function pricePoints(nappr: PlatformPresence, competitor: PlatformPresence): [PricePoint, PricePoint] | undefined {
  const pair = pricePair(nappr, competitor);
  return pair ? [pair.nappr, pair.competitor] : undefined;
}

export function priceComparisons(hotels: Hotel[]): PriceComparison[] {
  const out: PriceComparison[] = [];
  for (const h of hotels) {
    const nappr = h.presence.find((p) => p.platform === "nappr");
    if (!nappr) continue;
    // ResortPass lists no hours or stay length, so its "from" price is never compared.
    for (const competitor of h.presence.filter((p) => COMPETITORS.includes(p.platform) && p.platform !== "resortpass")) {
      const pair = pricePair(nappr, competitor);
      if (!pair) continue;
      const { nappr: n, competitor: c } = pair;
      const deltaPct = round1(((n.price - c.price) / c.price) * 100);
      const flag: PriceComparison["flag"] = !pair.likeForLike
        ? "not_comparable"
        : deltaPct >= PRICE_FLAG_PCT
          ? "nappr_higher"
          : deltaPct <= -PRICE_FLAG_PCT
            ? "nappr_lower"
            : "parity";
      out.push({ hotelId: h.id, name: h.name, zone: h.zone.id, nappr: n, competitor: c, deltaPct, flag });
    }
  }
  const comparable = (c: PriceComparison) => (c.flag === "not_comparable" ? 1 : 0);
  return out.sort((a, b) => comparable(a) - comparable(b) || b.deltaPct - a.deltaPct || a.name.localeCompare(b.name));
}

export function slotFlags(nappr: TimeSlot[], competitors: TimeSlot[]): SlotFlag[] {
  if (nappr.length === 0 || competitors.length === 0) return [];
  const flags: SlotFlag[] = [];
  const earliest = (ss: TimeSlot[]) => Math.min(...ss.map((s) => minutes(s.start)));
  const latest = (ss: TimeSlot[]) => Math.max(...ss.map((s) => minutes(s.end)));
  const longest = (ss: TimeSlot[]) => Math.max(...ss.map((s) => s.durationMin));
  if (earliest(competitors) < earliest(nappr)) flags.push("competitor_earlier");
  if (latest(competitors) > latest(nappr)) flags.push("competitor_later");
  if (longest(competitors) > longest(nappr)) flags.push("competitor_longer");
  return flags;
}

export function slotComparisons(hotels: Hotel[]): SlotComparison[] {
  const out: SlotComparison[] = [];
  for (const h of hotels) {
    const nappr = h.presence.find((p) => p.platform === "nappr");
    if (!nappr || nappr.slots.length === 0) continue;
    const competitors = h.presence
      .filter((p) => COMPETITORS.includes(p.platform) && p.slots.length > 0)
      .map((p) => ({ platform: p.platform, slots: p.slots }));
    if (competitors.length === 0) continue;
    out.push({ hotelId: h.id, name: h.name, zone: h.zone.id, nappr: nappr.slots, competitors, flags: slotFlags(nappr.slots, competitors.flatMap((c) => c.slots)) });
  }
  return out.sort((a, b) => b.flags.length - a.flags.length || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------------------------
// Tonight's rate: a day price as a share of the same hotel's overnight rate
// ---------------------------------------------------------------------------------------------

/**
 * Sites whose day prices are put against the night's rate: the day-room sites that list hours. Never Nappr (its own
 * rates are not shown here) and never ResortPass (no hours, so no window to name).
 */
const DAY_PRICE_SITES = new Set<PlatformId>(ROOM_PLATFORMS);
const round3 = (n: number) => Math.round(n * 1000) / 1000;

function localDay(at: string): string {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? toLocal(new Date(ms)).date : "";
}

function daysApart(a: string, b: string): number {
  return Math.abs(Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000));
}

/** The window a day room falls in, by its start time. */
export function windowOf(slot: TimeSlot): DayWindow | undefined {
  const start = minutes(slot.start);
  return DAY_WINDOWS.find((w) => start >= w.from && start < w.to)?.id;
}

/**
 * Every public day price the hotel shows on a day-use site. An exact offer keeps its window; a "from" price keeps the
 * window only when the listing shows one window (with several, the price is for one of them, unknown which).
 */
export function dayPrices(hotel: Hotel): DayPrice[] {
  const out: DayPrice[] = [];
  for (const p of hotel.presence) {
    if (!DAY_PRICE_SITES.has(p.platform)) continue;
    const read = localDay(p.capturedAt);
    const candidates = priceCandidates(p).filter((c) => c.lengths.every((l) => l <= MAX_STAY_MIN));
    const platform = p.platform as CompetitorId;
    for (const c of candidates) {
      const date = c.date ?? read;
      if (!date) continue;
      if (c.basis === "offer" || c.lengths.length === 1) {
        out.push({ platform, price: c.price, slot: c.slot, basis: c.basis, date, url: p.url });
      }
    }
    const from = candidates.filter((c) => c.basis === "from_price");
    if (from.length > 1 && read) out.push({ platform, price: from[0].price, basis: "from_price", date: read, url: p.url });
  }
  return out;
}

function platformRank(p: PlatformId): number {
  return PLATFORM_ORDER.indexOf(p);
}

/** Lowest first; at the same price an exact offer, then a known window, then platform order, then the earlier window. */
function byPrice(a: DayPrice, b: DayPrice): number {
  return (
    a.price - b.price ||
    Number(a.basis !== "offer") - Number(b.basis !== "offer") ||
    Number(!a.slot) - Number(!b.slot) ||
    platformRank(a.platform) - platformRank(b.platform) ||
    (a.slot && b.slot ? minutes(a.slot.start) - minutes(b.slot.start) : 0)
  );
}

/**
 * The hotel's lowest public day price against the night's lowest rate at the same hotel, or undefined when either is
 * missing. Only prices within TONIGHT_MAX_DAYS_APART of the night are used: a day price read a week earlier says
 * nothing about tonight.
 */
export function dayRatio(hotel: Hotel): DayRatio | undefined {
  const night = hotel.overnight;
  if (!night || !(night.lowest >= MIN_ROOM_PRICE) || night.currency !== "USD") return undefined;
  const prices = dayPrices(hotel)
    .filter((d) => daysApart(d.date, night.date) <= TONIGHT_MAX_DAYS_APART)
    .sort(byPrice);
  if (prices.length === 0) return undefined;
  const ratio = (d: DayPrice) => round3(d.price / night.lowest);
  const windows: DayRatio["windows"] = [];
  for (const w of DAY_WINDOWS) {
    const day = prices.find((d) => d.slot && windowOf(d.slot) === w.id);
    if (day) windows.push({ window: w.id, day, ratio: ratio(day) });
  }
  return { hotelId: hotel.id, name: hotel.name, zone: hotel.zone.id, day: prices[0], overnight: night, ratio: ratio(prices[0]), windows };
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return round3(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
}

function cell(zone: TonightCell["zone"], window: TonightCell["window"], values: number[]): TonightCell | undefined {
  if (values.length === 0) return undefined;
  return { zone, window, hotels: values.length, median: median(values), low: Math.min(...values), high: Math.max(...values) };
}

/**
 * Day prices against overnight rates across hotels: every hotel with both, and the median ratio by zone (and over all
 * zones) for any window and for each window. Each hotel counts once per cell.
 */
export function tonightMarket(hotels: Hotel[]): TonightMarket {
  const withNight = hotels.filter((h) => h.overnight);
  const ratios = hotels.map(dayRatio).filter((r): r is DayRatio => !!r);
  const zones: ZoneId[] = ZONE_ORDER.filter((z) => ratios.some((r) => r.zone === z));
  const cells: TonightCell[] = [];
  for (const zone of ["all" as const, ...zones]) {
    const inZone = ratios.filter((r) => zone === "all" || r.zone === zone);
    const any = cell(zone, "any", inZone.map((r) => r.ratio));
    if (any) cells.push(any);
    for (const w of DAY_WINDOWS) {
      const c = cell(zone, w.id, inZone.flatMap((r) => r.windows.filter((x) => x.window === w.id).map((x) => x.ratio)));
      if (c) cells.push(c);
    }
  }
  return {
    read: withNight.length,
    nights: [...new Set(withNight.map((h) => h.overnight!.date))].sort(),
    ownSite: withNight.filter((h) => h.overnight!.ownSite).length,
    hotels: ratios.sort((a, b) => a.ratio - b.ratio || a.name.localeCompare(b.name)),
    cells,
  };
}
