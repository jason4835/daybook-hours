/**
 * The hour brush: one global selection of consecutive hours, kept in the URL as `?hours=18-22` so a
 * brushed view is a link. Parsing and formatting come from shared/hours.ts; this file only adds the URL plumbing and
 * clamps to the shown day, so a hand-edited `?hours=2-5` never paints a band off the axis.
 */
import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { DAY_END_HOUR, DAY_START_HOUR } from "@shared/constants";
import { formatHourRange, hoursParam, parseHoursParam, rangeMask, type HourRange } from "@shared/hours";

export type { HourRange };

export const BRUSH_PARAM = "hours";

/** A range clamped to the shown day (6am to midnight), or null when nothing of it is shown. */
export function clampToDay(range: HourRange | null | undefined): HourRange | null {
  if (!range) return null;
  const fromHour = Math.max(DAY_START_HOUR, range.fromHour);
  const toHour = Math.min(DAY_END_HOUR, range.toHour);
  return fromHour < toHour ? { fromHour, toHour } : null;
}

/** The brush in a set of search params. Invalid or off-day values read as no brush. */
export function readBrush(params: URLSearchParams): HourRange | null {
  return clampToDay(parseHoursParam(params.get(BRUSH_PARAM)));
}

/** A copy of `params` with the brush set (or removed when `range` is null). Every other parameter is kept. */
export function writeBrush(params: URLSearchParams, range: HourRange | null): URLSearchParams {
  const next = new URLSearchParams(params);
  const r = clampToDay(range);
  if (r) next.set(BRUSH_PARAM, hoursParam(r));
  else next.delete(BRUSH_PARAM);
  return next;
}

/** "?hours=18-22" style suffix for links that should carry the brush (empty without one). */
export function brushQuery(range: HourRange | null, extra?: Record<string, string | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(extra ?? {})) if (v) p.set(k, v);
  const r = clampToDay(range);
  if (r) p.set(BRUSH_PARAM, hoursParam(r));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function sameRange(a: HourRange | null | undefined, b: HourRange | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.fromHour === b.fromHour && a.toHour === b.toHour;
}

/** "6pm to 10pm"; one hour reads "6pm to 7pm". */
export function brushLabel(range: HourRange): string {
  return formatHourRange(range);
}

/** Bitmask of the brushed hours, for intersecting with `HotelHours`. */
export function brushMask(range: HourRange): number {
  return rangeMask(range.fromHour, range.toHour);
}

export interface HourBrush {
  range: HourRange | null;
  set: (range: HourRange | null) => void;
  clear: () => void;
}

/** The global hour brush, read from and written to the current URL. Other query parameters are preserved. */
export function useHourBrush(): HourBrush {
  const [params, setParams] = useSearchParams();
  const raw = params.get(BRUSH_PARAM);
  const range = useMemo(() => clampToDay(parseHoursParam(raw)), [raw]);
  const set = useCallback(
    (next: HourRange | null) => {
      // Functional form: reads the params at the moment of the update, so a filter change in the same tick survives.
      setParams((current) => writeBrush(current, next), { replace: true, preventScrollReset: true });
    },
    [setParams],
  );
  const clear = useCallback(() => set(null), [set]);
  return { range, set, clear };
}
