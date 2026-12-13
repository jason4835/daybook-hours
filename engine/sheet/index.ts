/**
 * The day sheet: one hotel's own daytime hours as guests see them, from public listings only. Pure.
 * Whole-hour arithmetic comes from shared/hours.ts; facts come from fixed templates and state counts and times only.
 */
import {
  PLATFORM_ORDER,
  PLATFORMS,
  ROOM_PLATFORMS,
  SHEET_MAX_NEIGHBOURS,
  SHEET_NEIGHBOUR_RADIUS_M,
} from "../../shared/constants";
import { countHours, DAY_MASK, formatHour, hourToHHMM, maskRanges, slotMask, slotsMask } from "../../shared/hours";
import type {
  DaySheet,
  DaySheetChecked,
  DaySheetNeighbour,
  DaySheetRow,
  Hotel,
  HourMask,
  Listing,
  PlatformId,
  PlatformPresence,
  Snapshot,
  TimeSlot,
} from "../../shared/types";
import { formatClock, parseClock } from "../adapters/common";
import { toLocal } from "../inventory/csv";
import { dayRatio } from "../radar/prices";
import { distanceM } from "../resolve/zones";
import { formatHour as formatTime } from "../score/score";

const ROOM_SET = new Set<PlatformId>(ROOM_PLATFORMS);
/** Platforms whose windows are rooms for sale: the market plus Nappr (never ResortPass). */
const ROOM_OR_NAPPR = new Set<PlatformId>([...ROOM_PLATFORMS, "nappr"]);
const SHOWN = maskRanges(DAY_MASK)[0];

function order(p: PlatformId): number {
  const i = PLATFORM_ORDER.indexOf(p);
  return i < 0 ? PLATFORM_ORDER.length : i;
}

function byPlatform<T extends { platform: PlatformId }>(items: T[]): T[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => order(a.item.platform) - order(b.item.platform) || a.i - b.i)
    .map((x) => x.item);
}

/** Windows sorted by start then end, duplicates (same start and end) removed. */
export function sortSlots(slots: TimeSlot[]): TimeSlot[] {
  const seen = new Set<string>();
  const out: TimeSlot[] = [];
  for (const s of slots) {
    const key = `${s.start}|${s.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  const key = (t: string) => parseClock(t) ?? Number.MAX_SAFE_INTEGER;
  return out.sort((a, b) => key(a.start) - key(b.start) || key(a.end) - key(b.end));
}

/** "and"-joined list: "A", "A and B", "A, B and C". */
export function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** How a platform is named in a sentence addressed to the hotel. */
export function siteName(p: PlatformId, owner: "your" | "its"): string {
  return p === "direct" ? `${owner} own website` : PLATFORMS[p].label;
}

/** Earliest start and latest end, in minutes, over the windows; a window past midnight ends at midnight. */
export function windowSpan(slots: TimeSlot[]): { start: number; end: number } | undefined {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const s of slots) {
    const a = parseClock(s.start);
    let b = parseClock(s.end);
    if (a === undefined || b === undefined) continue;
    if (b <= a) b = 24 * 60;
    start = Math.min(start, a);
    end = Math.max(end, Math.min(b, 24 * 60));
  }
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : undefined;
}

/** 600 -> "10am", 570 -> "9:30am", 720 -> "noon", 1440 -> "midnight". */
export function formatMinutes(min: number): string {
  return formatTime(formatClock(min));
}

/** New York date of the latest instant, or "" when none parses. */
export function latestLocalDate(instants: (string | undefined)[]): string {
  let latest = Number.NEGATIVE_INFINITY;
  for (const t of instants) {
    const ms = t ? Date.parse(t) : Number.NaN;
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return Number.isFinite(latest) ? toLocal(new Date(latest)).date : "";
}

/** The latest New York date any source was read successfully, or "" when none is known. */
function latestReadOn(sources: Snapshot["sources"]): string {
  let latest = "";
  for (const source of Object.values(sources ?? {})) {
    if (source?.ok && /^\d{4}-\d{2}-\d{2}$/.test(source.readOn) && source.readOn > latest) latest = source.readOn;
  }
  return latest;
}

function listingKey(platform: PlatformId, id: string | undefined): string {
  return `${platform}|${id ?? ""}`;
}

function buildRows(hotel: Hotel, listings: Listing[] | undefined): DaySheetRow[] {
  const via = new Map<string, Listing["via"]>();
  for (const l of listings ?? []) via.set(listingKey(l.platform, l.platformHotelId), l.via);
  return byPlatform(hotel.presence).map((p) => {
    const slots = p.platform === "resortpass" ? [] : sortSlots(p.slots);
    const row: DaySheetRow = { platform: p.platform, url: p.url, slots, capturedAt: p.capturedAt };
    if (typeof p.fromPrice === "number" && Number.isFinite(p.fromPrice)) row.fromPrice = p.fromPrice;
    const v = p.platformHotelId !== undefined ? via.get(listingKey(p.platform, p.platformHotelId)) : undefined;
    if (v) row.via = v;
    return row;
  });
}

function roomPresences(hotel: Hotel): PlatformPresence[] {
  return byPlatform(hotel.presence.filter((p) => ROOM_SET.has(p.platform)));
}

/** A neighbour qualifies only when it sells at least this many whole shown hours the hotel sells nowhere. */
export const MIN_NEIGHBOUR_EXTRA_HOURS = 2;

type WindowRow = { platform: PlatformId; slots: TimeSlot[] };

/**
 * The neighbour's own window that covers most of `extraHours`, with every room platform selling that exact window:
 * "Sells 9am to 5pm on Dayuse and HotelsByDay." When other windows add more of those hours: ", and later" (all after
 * it), ", and earlier" (all before it) or ", and at other hours".
 */
export function neighbourText(rows: WindowRow[], extraHours: HourMask): string {
  const windows = new Map<string, { start: number; end: number; mask: HourMask; cover: number; platforms: PlatformId[] }>();
  for (const row of byPlatform(rows)) {
    for (const slot of row.slots) {
      const span = windowSpan([slot]);
      if (!span) continue;
      const mask = slotMask(slot);
      const cover = countHours(mask & extraHours);
      if (cover === 0) continue;
      const key = `${span.start}-${span.end}`;
      const w = windows.get(key) ?? { ...span, mask, cover, platforms: [] };
      if (!w.platforms.includes(row.platform)) w.platforms.push(row.platform);
      windows.set(key, w);
    }
  }
  const best = [...windows.values()].sort(
    (a, b) => b.cover - a.cover || a.start - b.start || a.end - b.end,
  )[0];
  if (!best) return "";
  const rest = extraHours & ~best.mask;
  let suffix = "";
  if (rest !== 0) {
    const restRanges = maskRanges(rest);
    const bestRanges = maskRanges(best.mask);
    const restFrom = restRanges[0].fromHour;
    const restTo = restRanges[restRanges.length - 1].toHour;
    if (restFrom >= bestRanges[bestRanges.length - 1].toHour) suffix = ", and later";
    else if (restTo <= bestRanges[0].fromHour) suffix = ", and earlier";
    else suffix = ", and at other hours";
  }
  const sites = joinAnd(best.platforms.map((p) => siteName(p, "its")));
  return `Sells ${formatMinutes(best.start)} to ${formatMinutes(best.end)} on ${sites}${suffix}.`;
}

function buildNeighbours(hotel: Hotel, hotels: Hotel[], soldHours: HourMask): DaySheetNeighbour[] {
  if (!isCoord(hotel.lat) || !isCoord(hotel.lng)) return [];
  const here = { lat: hotel.lat, lng: hotel.lng };
  const out: (DaySheetNeighbour & { raw: number; extra: number })[] = [];
  for (const other of hotels) {
    if (other.id === hotel.id || !isCoord(other.lat) || !isCoord(other.lng)) continue;
    const raw = distanceM(here, { lat: other.lat, lng: other.lng });
    if (!(raw <= SHEET_NEIGHBOUR_RADIUS_M)) continue;
    const rows = roomPresences(other)
      .filter((p) => p.slots.length > 0)
      .map((p) => ({ platform: p.platform, slots: sortSlots(p.slots) }));
    const extraHours = slotsMask(rows.flatMap((r) => r.slots)) & DAY_MASK & ~soldHours;
    const extra = countHours(extraHours);
    if (extra < MIN_NEIGHBOUR_EXTRA_HOURS) continue;
    const n: DaySheetNeighbour & { raw: number; extra: number } = {
      id: other.id,
      name: other.name,
      distanceM: Math.round(raw / 10) * 10,
      rows,
      extraHours,
      text: neighbourText(rows, extraHours),
      raw,
      extra,
    };
    if (typeof other.stars === "number" && Number.isFinite(other.stars)) n.stars = other.stars;
    out.push(n);
  }
  return out
    .sort((a, b) => b.extra - a.extra || a.raw - b.raw || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .slice(0, SHEET_MAX_NEIGHBOURS)
    .map(({ raw: _raw, extra: _extra, ...n }) => n);
}

function isCoord(v: number | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** "before 10am", "between 2pm and 4pm", "after 5pm", joined with "or"; at most three parts. */
export function unsoldPhrase(unsold: HourMask): string {
  const ranges = maskRanges(unsold & DAY_MASK);
  let chosen = ranges;
  if (ranges.length > 3) {
    const first = ranges[0];
    const last = ranges[ranges.length - 1];
    const middles = ranges.slice(1, -1);
    const leading = first.fromHour === SHOWN.fromHour ? [first] : [];
    const trailing = last.toHour === SHOWN.toHour ? [last] : [];
    const pool = [...(leading.length ? [] : [first]), ...middles, ...(trailing.length ? [] : [last])];
    const room = 3 - leading.length - trailing.length;
    const picked = [...pool]
      .sort((a, b) => b.toHour - b.fromHour - (a.toHour - a.fromHour) || a.fromHour - b.fromHour)
      .slice(0, room);
    chosen = [...leading, ...picked, ...trailing].sort((a, b) => a.fromHour - b.fromHour);
  }
  const parts = chosen.map((r) => {
    if (r.fromHour === SHOWN.fromHour) return `before ${formatHour(r.toHour)}`;
    if (r.toHour === SHOWN.toHour) return `after ${formatHour(r.fromHour)}`;
    return `between ${formatHour(r.fromHour)} and ${formatHour(r.toHour)}`;
  });
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} or ${parts[parts.length - 1]}`;
}

export interface Span {
  platform: PlatformId;
  /** Earliest start and latest end over the platform's windows, minutes after midnight (a window past midnight ends at 1440). */
  start: number;
  end: number;
  mask: HourMask;
}

/** One span per room platform or Nappr that shows at least one window, in canonical order. Never ResortPass. */
export function sellingSpans(rows: { platform: PlatformId; slots: TimeSlot[] }[]): Span[] {
  const spans: Span[] = [];
  for (const platform of PLATFORM_ORDER) {
    if (!ROOM_OR_NAPPR.has(platform)) continue;
    const slots = rows.filter((r) => r.platform === platform).flatMap((r) => r.slots);
    const span = windowSpan(slots);
    if (span) spans.push({ platform, ...span, mask: slotsMask(slots) & DAY_MASK });
  }
  return spans;
}

/** Fact 3: where two sites differ by at least two hours at the start or end of the day. */
export function disagreementFact(spans: Span[]): string | undefined {
  if (spans.length < 2) return undefined;
  if (spans.every((s) => s.mask === spans[0].mask)) return undefined;
  const pick = (cmp: (a: Span, b: Span) => number) => [...spans].sort((a, b) => cmp(a, b) || order(a.platform) - order(b.platform))[0];
  const lateEnd = pick((a, b) => b.end - a.end);
  const earlyEnd = pick((a, b) => a.end - b.end);
  const earlyStart = pick((a, b) => a.start - b.start);
  const lateStart = pick((a, b) => b.start - a.start);
  const endGap = lateEnd.end - earlyEnd.end;
  const startGap = lateStart.start - earlyStart.start;
  if (Math.max(endGap, startGap) < 120) return undefined;
  if (endGap >= startGap) {
    return `${capitalise(siteName(lateEnd.platform, "your"))} sells your rooms until ${formatMinutes(lateEnd.end)}; ${siteName(earlyEnd.platform, "your")} stops at ${formatMinutes(earlyEnd.end)}.`;
  }
  return `${capitalise(siteName(earlyStart.platform, "your"))} opens at ${formatMinutes(earlyStart.start)}; ${siteName(lateStart.platform, "your")} at ${formatMinutes(lateStart.start)}.`;
}

/** Sites that list the hotel's day rooms but show no hours (ResortPass always; any other site with no window). */
export function noHoursSites(rows: { platform: PlatformId; slots: TimeSlot[] }[]): PlatformId[] {
  const withWindows = new Set(sellingSpans(rows).map((s) => s.platform));
  const out: PlatformId[] = [];
  for (const r of byPlatform(rows)) if (!withWindows.has(r.platform) && !out.includes(r.platform)) out.push(r.platform);
  return out;
}

/** ", and on ResortPass, which lists no hours" / "ResortPass and BYHOURS, which list no hours". */
export function noHoursPhrase(platforms: PlatformId[], owner: "your" | "its" = "your"): string {
  return `${joinAnd(platforms.map((p) => siteName(p, owner)))}, which ${platforms.length === 1 ? "lists" : "list"} no hours`;
}

/** Labels of the sites that were actually read (never one whose crawl failed). */
export function readSites(checked: DaySheet["checked"]): string[] {
  return checked.filter((c) => c.status !== "not_read").map((c) => c.label);
}

function scopeFact(checked: DaySheet["checked"], capturedOn: string): string {
  const read = readSites(checked);
  const sites = read.length ? joinAnd(read) : "the sites named on this page";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(capturedOn)) return `We checked ${sites}.`;
  const date = new Date(`${capturedOn}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  return `We checked ${sites} on ${date}.`;
}

export interface DaySheetOptions {
  /** The snapshot's listings, for how each row was read (`via`). */
  listings?: Listing[];
  /** The snapshot's per-source read status (`Snapshot.sources`): without it, a site the hotel is not on is "not_read". */
  sources?: Snapshot["sources"];
}

/** Sites a day sheet states it checked: Nappr and every day-room site except the hotel's own website. */
export const SHEET_CHECKED: PlatformId[] = PLATFORM_ORDER.filter((p) => p !== "direct");

export function buildDaySheet(hotel: Hotel, hotels: Hotel[], opts: DaySheetOptions = {}): DaySheet {
  const rows = buildRows(hotel, opts.listings);
  // ResortPass lists day rooms without hours: it has a row, but no windows and no hours.
  const soldHours = slotsMask(rows.flatMap((r) => r.slots)) & DAY_MASK;
  const unsoldHours = DAY_MASK & ~soldHours;
  const unsoldRanges = maskRanges(unsoldHours).map((r) => ({ start: hourToHHMM(r.fromHour), end: hourToHHMM(r.toHour) }));
  // A hotel no site lists has no rows to date the sheet by: it is dated by when the sites were last read.
  const capturedOn = latestLocalDate(rows.map((r) => r.capturedAt)) || latestReadOn(opts.sources);

  const checked: DaySheetChecked[] = SHEET_CHECKED.map((platform) => {
    const row = rows.find((r) => r.platform === platform);
    const source = opts.sources?.[platform];
    const status: NonNullable<DaySheetChecked["status"]> = row
      ? platform === "resortpass" || row.slots.length === 0
        ? "listed_no_hours"
        : "listed"
      : source?.ok
        ? "not_listed"
        : "not_read";
    // The row's own read date first: a listing carried forward from an earlier reading was not read today.
    const readOn = (row ? latestLocalDate([row.capturedAt]) : "") || source?.readOn || "";
    return { platform, label: PLATFORMS[platform].label, listed: status === "listed", status, ...(readOn ? { readOn } : {}) };
  });

  const neighbours = buildNeighbours(hotel, hotels, soldHours);

  const spans = sellingSpans(rows);

  const facts: string[] = [];
  const hourless = noHoursSites(rows);
  // 1. Where and when it sells.
  if (spans.length > 0) {
    const start = Math.min(...spans.map((s) => s.start));
    const end = Math.max(...spans.map((s) => s.end));
    const sites = joinAnd(spans.map((s) => siteName(s.platform, "your")));
    const rp = hourless.length ? `, and on ${noHoursPhrase(hourless)}` : "";
    facts.push(`Your rooms are for sale by day on ${sites}, between ${formatMinutes(start)} and ${formatMinutes(end)}${rp}.`);
    // 2. The hours no site sells by the day.
    const none = hourless.length ? "Of the sites that list hours, none sells a day room at your hotel" : "No site we checked sells a day room at your hotel";
    if (unsoldHours === 0) {
      facts.push(
        spans.length === 1
          ? `${capitalise(siteName(spans[0].platform, "your"))} sells your rooms for every hour from ${formatHour(SHOWN.fromHour)} to ${formatHour(SHOWN.toHour)}.`
          : `Between them, these sites sell your rooms for every hour from ${formatHour(SHOWN.fromHour)} to ${formatHour(SHOWN.toHour)}.`,
      );
    } else if (unsoldHours === DAY_MASK) {
      facts.push(
        `${none} for a whole hour between ${formatHour(SHOWN.fromHour)} and ${formatHour(SHOWN.toHour)}.`,
      );
    } else {
      facts.push(`${none} ${unsoldPhrase(unsoldHours)}.`);
    }
    // 3. Sites that disagree.
    const disagreement = disagreementFact(spans);
    if (disagreement) facts.push(disagreement);
  } else if (hourless.length) {
    facts.push(`Your rooms are for sale by day on ${noHoursPhrase(hourless)}.`);
  } else {
    facts.push("No site we checked sells a day room at your hotel.");
  }
  // 4. The nearest neighbour with extra hours.
  const nearest = neighbours[0];
  if (nearest && facts.length < 4) {
    facts.push(`${nearest.name}, ${nearest.distanceM}\u00A0m away, ${nearest.text.charAt(0).toLowerCase()}${nearest.text.slice(1)}`);
  }
  if (facts.length < 2) facts.push(scopeFact(checked, capturedOn));

  const sheet: DaySheet = {
    hotelId: hotel.id,
    name: hotel.name,
    zoneLabel: hotel.zone.label,
    capturedOn,
    rows,
    soldHours,
    unsoldHours,
    unsoldRanges,
    neighbours,
    facts: facts.slice(0, 4),
    checked,
  };
  if (hotel.address) sheet.address = hotel.address;
  if (hotel.neighborhood) sheet.neighborhood = hotel.neighborhood;
  if (typeof hotel.stars === "number" && Number.isFinite(hotel.stars)) sheet.stars = hotel.stars;
  // Kept out of `facts`: those go into outreach drafts, whose checker refuses percentages.
  const tonight = dayRatio(hotel);
  if (tonight) sheet.tonight = tonight;
  return sheet;
}
