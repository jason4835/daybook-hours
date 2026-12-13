/**
 * Time-of-day maths for the day strip and NYC-local formatting. Pure; no DOM.
 */
import { DAY_END_HOUR, DAY_START_HOUR, PLATFORMS, TIMEZONE } from "@shared/constants";
import type { PlatformId } from "@shared/types";

export const AXIS_START_MIN = DAY_START_HOUR * 60;
export const AXIS_END_MIN = DAY_END_HOUR * 60;
export const AXIS_SPAN_MIN = AXIS_END_MIN - AXIS_START_MIN;

/** "HH:MM" (also "H:M", "10:0", "24:00") to minutes after midnight. NaN when unparseable. */
export function parseHHMM(s: string | undefined | null): number {
  if (!s) return NaN;
  const m = /^\s*(\d{1,2})(?::(\d{1,2}))?\s*$/.exec(s);
  if (!m) return NaN;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 24 || min > 59 || (h === 24 && min > 0)) return NaN;
  return h * 60 + min;
}

/** Fraction 0..1 of the 6am→midnight axis for a minute of the day, clamped. */
export function axisFraction(min: number): number {
  if (!Number.isFinite(min)) return 0;
  return Math.min(1, Math.max(0, (min - AXIS_START_MIN) / AXIS_SPAN_MIN));
}

export interface Bar {
  /** 0..100 */
  left: number;
  /** 0..100 */
  width: number;
  startMin: number;
  endMin: number;
  /** Part of the window falls outside 6am to midnight. */
  clipped: boolean;
}

/**
 * Bar geometry for a window. Windows that cross midnight (end <= start) are drawn to midnight.
 * Returns null for unparseable or entirely off-axis windows.
 */
export function slotBar(start: string, end: string): Bar | null {
  const s = parseHHMM(start);
  let e = parseHHMM(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  if (e <= s) e = AXIS_END_MIN;
  const a = axisFraction(s);
  const b = axisFraction(e);
  if (b <= a) return null;
  return {
    left: round2(a * 100),
    width: round2((b - a) * 100),
    startMin: s,
    endMin: e,
    clipped: s < AXIS_START_MIN || e > AXIS_END_MIN,
  };
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/** 600 → "10am", 870 → "2:30pm", 720 → "noon", 1440 → "midnight". */
export function formatMinutes(min: number, opts: { words?: boolean } = {}): string {
  if (!Number.isFinite(min)) return "?";
  const words = opts.words ?? true;
  const m = ((min % 1440) + 1440) % 1440;
  if (words && min === 1440) return "midnight";
  if (words && m === 720) return "noon";
  const h24 = Math.floor(m / 60);
  const mm = m % 60;
  const suffix = h24 < 12 ? "am" : "pm";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return mm === 0 ? `${h12}${suffix}` : `${h12}:${String(mm).padStart(2, "0")}${suffix}`;
}

/** "10:00","16:00" → "10am–4pm" */
export function formatWindow(start: string, end: string): string {
  const s = parseHHMM(start);
  const e = parseHHMM(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return `${start}–${end}`;
  return `${formatMinutes(s)}–${formatMinutes(e)}`;
}

export function windowHours(start: string, end: string): number | null {
  const s = parseHHMM(start);
  let e = parseHHMM(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  if (e <= s) e += 1440;
  return (e - s) / 60;
}

export function formatHours(h: number | null | undefined): string {
  if (h == null) return "";
  const r = Math.round(h * 10) / 10;
  return `${r % 1 === 0 ? r.toFixed(0) : r}\u00A0h`;
}

export interface StripRow {
  platform: PlatformId;
  slots: { start: string; end: string }[];
  /** Lowest listed price, already formatted ("$99"). The strip draws it at the right end of the row when it is wide enough. */
  price?: string;
}

/** Text alternative for a day strip: "Nappr 9am–5pm; Dayuse 10am–4pm, 11am–3pm". */
export function describeStrip(rows: StripRow[]): string {
  const parts = rows
    .filter((r) => r.slots.length > 0)
    .map((r) => `${PLATFORMS[r.platform]?.label ?? r.platform} ${r.slots.map((s) => formatWindow(s.start, s.end)).join(", ")}`);
  return parts.length ? parts.join("; ") : "No time windows listed";
}

/**
 * Overlapping windows on one platform as one stretch of hours: 11:30am–2:30pm and noon–6pm are 11:30am–6pm. Windows
 * that only touch (10am–noon, noon–2pm) stay apart, and an overnight or unreadable one is left as it is.
 */
export function mergeOverlapping<T extends { start: string; end: string }>(slots: T[]): T[] {
  const ok = (s: T) => parseHHMM(s.end) > parseHHMM(s.start); // false for NaN, so unreadable windows go to `rest`
  const sorted = slots.filter(ok).sort((a, b) => parseHHMM(a.start) - parseHHMM(b.start));
  const out: T[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && parseHHMM(s.start) < parseHHMM(last.end)) {
      if (parseHHMM(s.end) > parseHHMM(last.end)) out[out.length - 1] = { ...last, end: s.end };
    } else out.push({ ...s });
  }
  return [...out, ...slots.filter((s) => !ok(s))];
}

/**
 * Greedy lane packing so overlapping windows on one platform don't hide each other.
 * Returns bars (sorted by start) with a lane index, and the lane count.
 */
export function packBars(slots: { start: string; end: string }[]): { bars: (Bar & { lane: number; start: string; end: string })[]; lanes: number } {
  const bars = slots
    .map((s) => {
      const b = slotBar(s.start, s.end);
      return b ? { ...b, start: s.start, end: s.end, lane: 0 } : null;
    })
    .filter((b): b is Bar & { lane: number; start: string; end: string } => b !== null)
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  const laneEnds: number[] = [];
  for (const b of bars) {
    let lane = laneEnds.findIndex((end) => end <= b.startMin);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(b.endMin);
    } else laneEnds[lane] = b.endMin;
    b.lane = lane;
  }
  return { bars, lanes: Math.max(1, laneEnds.length) };
}

/** Axis ticks every 3 hours: 6am, 9am, noon, 3pm, 6pm, 9pm, midnight. */
export function axisTicks(stepHours = 3): { min: number; pct: number; label: string }[] {
  const out = [];
  for (let m = AXIS_START_MIN; m <= AXIS_END_MIN; m += stepHours * 60) {
    out.push({ min: m, pct: axisFraction(m) * 100, label: formatMinutes(m).replace("midnight", "12am") });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// New York local formatting
// ---------------------------------------------------------------------------------------------

const partsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function nyParts(d: Date): { date: string; minutes: number } {
  const p: Record<string, string> = {};
  for (const x of partsFmt.formatToParts(d)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** Current minute of the day in New York. */
export function nowMinutesNY(now = new Date()): number {
  return nyParts(now).minutes;
}

const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, month: "short", day: "numeric" });
const dayFmtUTC = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const weekdayFmt = new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, weekday: "short" });

export function formatTimeNY(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return formatMinutes(nyParts(d).minutes, { words: false });
}

/** "today 6:02am", "yesterday 6:02am", "Mon 6:02am" (this week), "Dec 3, 6:02am". */
export function formatWhenNY(iso: string | undefined, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const a = nyParts(d);
  const b = nyParts(now);
  const days = Math.round((Date.parse(b.date) - Date.parse(a.date)) / 86_400_000);
  const t = formatMinutes(a.minutes, { words: false });
  if (days === 0) return `today ${t}`;
  if (days === 1) return `yesterday ${t}`;
  if (days === -1) return `tomorrow ${t}`;
  if (days > 1 && days < 7) return `${weekdayFmt.format(d)} ${t}`;
  if (days < -1 && days > -7) return `${weekdayFmt.format(d)} ${t}`;
  return `${dayFmt.format(d)}, ${t}`;
}

/** "YYYY-MM-DD" → "Dec 11" */
export function formatLocalDate(date: string | undefined): string {
  if (!date) return "";
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return dayFmtUTC.format(d);
}

export function formatDuration(ms: number | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}\u00A0ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}\u00A0s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}\u00A0min ${Math.round(s - m * 60)}\u00A0s`;
  const h = Math.floor(m / 60);
  return `${h}\u00A0h ${m - h * 60}\u00A0min`;
}

export function elapsedMs(startIso?: string, endIso?: string, now = Date.now()): number | undefined {
  if (!startIso) return undefined;
  const a = Date.parse(startIso);
  const b = endIso ? Date.parse(endIso) : now;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
  return Math.max(0, b - a);
}
