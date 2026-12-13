/**
 * How the clock turns pointer and keyboard input into an hour brush. Pure, so drag and keyboard selection are tested
 * without a DOM; MarketClock.tsx only forwards events here and applies the effect it gets back.
 *
 * Pointer: press on an hour, drag across hours, release: the hours between press and release become the brush. A
 * press and release on one hour brushes that hour. A cancelled pointer (the browser took over to scroll) changes nothing.
 * Keyboard (the clock is one tab stop): Left/Right move the hour cursor, Up/Down move between rows, Shift+Left/Right
 * (and Shift+Home/End) extend a pending selection, Enter or Space brushes it (or the cursor's hour), Escape drops a
 * pending selection, or clears the brush when nothing is pending.
 */
import { DAY_END_HOUR, DAY_START_HOUR } from "@shared/constants";
import type { HourRange } from "@shared/hours";

export const FIRST_HOUR = DAY_START_HOUR;
export const LAST_HOUR = DAY_END_HOUR - 1;
export const HOUR_COUNT = DAY_END_HOUR - DAY_START_HOUR;

export interface ClockSelection {
  /** The hour the cursor is on (keyboard) or the pointer last touched. */
  hour: number;
  /** Row index the cursor is on (0 = the whole city). */
  row: number;
  /** Where a pending selection started; null when nothing is pending. */
  anchor: number | null;
  /** A pointer is down. */
  dragging: boolean;
}

export type ClockEffect = { type: "set"; range: HourRange } | { type: "clear" };

export interface Step {
  state: ClockSelection;
  effect?: ClockEffect;
  /** False when the key means nothing to the clock and should be left to the page. */
  handled: boolean;
}

const clampHour = (h: number) => Math.min(LAST_HOUR, Math.max(FIRST_HOUR, Math.round(h)));

/** The hour under a point, from its position across the track: 0 = left edge (6am), 1 = right edge (midnight). */
export function hourAtFraction(fraction: number): number {
  if (!Number.isFinite(fraction)) return FIRST_HOUR;
  return clampHour(FIRST_HOUR + Math.floor(Math.min(0.9999, Math.max(0, fraction)) * HOUR_COUNT));
}

/** Left edge and width of a range across the track, in percent. */
export function rangeGeometry(range: HourRange): { left: number; width: number } {
  const from = Math.max(FIRST_HOUR, range.fromHour);
  const to = Math.min(DAY_END_HOUR, range.toHour);
  return { left: ((from - FIRST_HOUR) / HOUR_COUNT) * 100, width: (Math.max(0, to - from) / HOUR_COUNT) * 100 };
}

export function initialSelection(brush: HourRange | null, fallbackHour = 12): ClockSelection {
  return { hour: clampHour(brush?.fromHour ?? fallbackHour), row: 0, anchor: null, dragging: false };
}

/** The stretch a pending selection covers: anchor to cursor, inclusive of both hours. */
export function pendingRange(s: ClockSelection): HourRange | null {
  if (s.anchor === null) return null;
  return { fromHour: Math.min(s.anchor, s.hour), toHour: Math.max(s.anchor, s.hour) + 1 };
}

export function keyStep(
  s: ClockSelection,
  key: string,
  opts: { shift?: boolean; rows: number; hasBrush: boolean },
): Step {
  const shift = !!opts.shift;
  const move = (hour: number): Step => ({
    state: { ...s, hour: clampHour(hour), anchor: shift ? (s.anchor ?? s.hour) : null },
    handled: true,
  });
  switch (key) {
    case "ArrowLeft":
      return move(s.hour - 1);
    case "ArrowRight":
      return move(s.hour + 1);
    case "Home":
      return move(FIRST_HOUR);
    case "End":
      return move(LAST_HOUR);
    case "ArrowUp":
      return { state: { ...s, row: Math.max(0, s.row - 1) }, handled: s.row > 0 };
    case "ArrowDown":
      return { state: { ...s, row: Math.min(opts.rows - 1, s.row + 1) }, handled: s.row < opts.rows - 1 };
    case "Enter":
    case " ": {
      const range = pendingRange(s) ?? { fromHour: s.hour, toHour: s.hour + 1 };
      return { state: { ...s, anchor: null }, effect: { type: "set", range }, handled: true };
    }
    case "Escape":
      if (s.anchor !== null) return { state: { ...s, anchor: null }, handled: true };
      if (opts.hasBrush) return { state: s, effect: { type: "clear" }, handled: true };
      return { state: s, handled: false };
    default:
      return { state: s, handled: false };
  }
}

export function pointerDown(s: ClockSelection, hour: number, row: number): ClockSelection {
  const h = clampHour(hour);
  return { ...s, hour: h, row, anchor: h, dragging: true };
}

export function pointerMove(s: ClockSelection, hour: number): ClockSelection {
  if (!s.dragging) return s;
  return { ...s, hour: clampHour(hour) };
}

export function pointerUp(s: ClockSelection): Step {
  if (!s.dragging) return { state: s, handled: false };
  const range = pendingRange(s) ?? { fromHour: s.hour, toHour: s.hour + 1 };
  return { state: { ...s, anchor: null, dragging: false }, effect: { type: "set", range }, handled: true };
}

export function pointerCancel(s: ClockSelection): ClockSelection {
  return { ...s, anchor: null, dragging: false };
}
