/**
 * Hour arithmetic for the market clock and the day sheet. Pure and browser-safe: the engine, the functions
 * and the interface all count hours with these, so a number on the clock and a filter on the leads list always agree.
 */
import { DAY_END_HOUR, DAY_START_HOUR } from "./constants";
import type { HourMask, TimeSlot } from "./types";

type Window = Pick<TimeSlot, "start" | "end">;

/** "HH:MM" (also "H:M" and "24:00") to minutes after midnight. NaN for anything else. */
function toMinutes(hhmm: string): number {
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(hhmm.trim());
  if (!match) return Number.NaN;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes <= 24 * 60 ? minutes : Number.NaN;
}

/**
 * Whole hours a window covers: 9:30am to 3pm covers 10am..2pm. A window that ends at or before its start runs past
 * midnight and is cut at midnight. Unparseable times cover nothing.
 */
export function slotMask(slot: Window): HourMask {
  const start = toMinutes(slot.start);
  let end = toMinutes(slot.end);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  if (end <= start) end = 24 * 60;
  let mask = 0;
  for (let hour = Math.ceil(start / 60); hour < 24 && (hour + 1) * 60 <= end; hour++) mask |= 1 << hour;
  return mask;
}

export function slotsMask(slots: readonly Window[]): HourMask {
  let mask = 0;
  for (const slot of slots) mask |= slotMask(slot);
  return mask;
}

/** Hours from `fromHour` (inclusive) to `toHour` (exclusive), clamped to the day. */
export function rangeMask(fromHour: number, toHour: number): HourMask {
  let mask = 0;
  for (let hour = Math.max(0, Math.trunc(fromHour)); hour < Math.min(24, Math.trunc(toHour)); hour++) mask |= 1 << hour;
  return mask;
}

/** The hours the product shows: DAY_START_HOUR up to DAY_END_HOUR. */
export const DAY_MASK: HourMask = rangeMask(DAY_START_HOUR, DAY_END_HOUR);

/** The shown hours in order, for axes and loops. */
export const DAY_HOURS: readonly number[] = Array.from(
  { length: DAY_END_HOUR - DAY_START_HOUR },
  (_, i) => DAY_START_HOUR + i,
);

export function hasHour(mask: HourMask, hour: number): boolean {
  return hour >= 0 && hour < 24 && (mask & (1 << hour)) !== 0;
}

export function countHours(mask: HourMask): number {
  let count = 0;
  for (let hour = 0; hour < 24; hour++) if (mask & (1 << hour)) count++;
  return count;
}

export interface HourRange {
  /** Inclusive. */
  fromHour: number;
  /** Exclusive. */
  toHour: number;
}

/** Runs of consecutive hours in a mask, earliest first. */
export function maskRanges(mask: HourMask): HourRange[] {
  const ranges: HourRange[] = [];
  let open: number | null = null;
  for (let hour = 0; hour <= 24; hour++) {
    const on = hour < 24 && (mask & (1 << hour)) !== 0;
    if (on && open === null) open = hour;
    if (!on && open !== null) {
      ranges.push({ fromHour: open, toHour: hour });
      open = null;
    }
  }
  return ranges;
}

/** Hours the market sells that Nappr does not: what a hotel would add to Nappr, within the shown day. */
export function openHours(hours: { market: HourMask; nappr: HourMask }): HourMask {
  return hours.market & ~hours.nappr & DAY_MASK;
}

/** 6 -> "06:00", 24 -> "24:00". */
export function hourToHHMM(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** 6 -> "6am", 12 -> "noon", 18 -> "6pm", 0 and 24 -> "midnight". */
export function formatHour(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return "midnight";
  if (h === 12) return "noon";
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

/** { 18, 22 } -> "6pm to 10pm". */
export function formatHourRange(range: HourRange): string {
  return `${formatHour(range.fromHour)} to ${formatHour(range.toHour)}`;
}

/** The `hours` query value: "18-22" -> { fromHour: 18, toHour: 22 }. Null unless 0 <= from < to <= 24, whole hours. */
export function parseHoursParam(value: string | null | undefined): HourRange | null {
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(value ?? "");
  if (!match) return null;
  const fromHour = Number(match[1]);
  const toHour = Number(match[2]);
  return fromHour >= 0 && toHour <= 24 && fromHour < toHour ? { fromHour, toHour } : null;
}

export function hoursParam(range: HourRange): string {
  return `${range.fromHour}-${range.toHour}`;
}

/**
 * Distinct hotels over a stretch of hours, from per-hotel masks (`HotelHours`, where Nappr's hours are a subset of the
 * market's). The one place this is computed: the clock's brushed sentence, the leads filter and the map all use it.
 */
export function brushCounts(
  hotels: readonly { market: HourMask; nappr: HourMask }[],
  range: HourRange,
): { market: number; nappr: number; wouldFill: number } {
  const mask = rangeMask(range.fromHour, range.toHour);
  let market = 0;
  let nappr = 0;
  let wouldFill = 0;
  for (const h of hotels) {
    const all = h.market | h.nappr;
    if (all & mask) market++;
    if (h.nappr & mask) nappr++;
    if (all & ~h.nappr & mask) wouldFill++;
  }
  return { market, nappr, wouldFill };
}
