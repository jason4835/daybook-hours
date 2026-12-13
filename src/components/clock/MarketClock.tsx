/**
 * The market clock: which hours New York hotel rooms are for sale, and which of those hours Nappr sells.
 *
 * Each row is two step silhouettes on the day strip's own axis (6am to midnight): the market's count per hour, hatched
 * ink, and Nappr's count per hour, solid sky, in front on the same scale. The hatched part left showing is the hours
 * Nappr is dark. The city row is the hero; zones are small multiples under it, each scaled to its own peak (printed).
 *
 * It is also the one control for the hour brush: drag across hours (or use the keyboard, see ./selection.ts) and the
 * brushed hours become `?hours=` for every screen. A visually hidden table carries every number for screen readers.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { RefreshCw, X } from "lucide-react";
import type { ClockRow, DataMode, MarketClock as MarketClockData } from "@shared/types";
import { PLATFORMS } from "@shared/constants";
import { DAY_HOURS, formatHour, formatHourRange, type HourRange } from "@shared/hours";
import { brushLabel, useHourBrush } from "@/lib/brush";
import { cn, count } from "@/lib/format";
import { hasModifier, isTypingTarget } from "@/lib/keys";
import { getPrefs } from "@/lib/prefs";
import { axisTicks } from "@/lib/time";
import { Skeleton } from "@/components/ui";
import { InfoTip } from "@/components/InfoTip";
import {
  initialSelection,
  keyStep,
  pendingRange,
  rangeGeometry,
  type ClockEffect,
  type ClockSelection,
} from "./selection";
import { cellReadout, napprSide } from "./sentence";
import { trackHandlers } from "./pointer";

export type ClockSize = "lg" | "sm";

export interface MarketClockProps {
  clock: MarketClockData;
  /** "lg": the city row as the hero plus zone rows. "sm": the city row only, compact, for scrubbing above a map. */
  size?: ClockSize;
  /** Which zone rows to show under the city (lg only). Default "all". */
  zones?: "all" | "priority";
  /** Link for a row's label (e.g. Leads filtered to that zone and the brush). */
  rowHref?: (row: ClockRow, brush: HourRange | null) => string | undefined;
  /** Scope line after the swatches, e.g. "Read Dec 11". */
  scope?: ReactNode;
  /** Extra content on the right of the readout line (e.g. a link). */
  aside?: ReactNode;
  className?: string;
}

// ---------------------------------------------------------------------------------------------
// `h` focuses the clock: one window listener for every mounted clock; the most recent one wins.
// ---------------------------------------------------------------------------------------------

const mounted: HTMLElement[] = [];
let lastG = 0;

function onHotkey(e: KeyboardEvent) {
  if (!getPrefs().shortcuts || hasModifier(e) || isTypingTarget(e.target)) return;
  if (e.key === "g") {
    // "g" starts the shell's go-to chord; "g h" is not ours.
    lastG = Date.now();
    return;
  }
  if (e.key !== "h") return;
  if (Date.now() - lastG < 900 || document.querySelector("[role=dialog]")) return;
  const el = mounted[mounted.length - 1];
  if (!el) return;
  e.preventDefault();
  el.focus({ preventScroll: true });
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
}

function useClockHotkey(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    mounted.push(el);
    if (mounted.length === 1) window.addEventListener("keydown", onHotkey);
    return () => {
      const i = mounted.indexOf(el);
      if (i !== -1) mounted.splice(i, 1);
      if (mounted.length === 0) window.removeEventListener("keydown", onHotkey);
    };
  }, [ref]);
}

// ---------------------------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------------------------

/** Track size in CSS pixels, so the hatch and strokes are drawn 1:1. Falls back to a nominal size until measured. */
function useTrackSize(ref: React.RefObject<HTMLElement | null>, fallbackH: number) {
  const [size, setSize] = useState({ w: 720, h: fallbackH });
  const iso = typeof window === "undefined" ? useEffect : useLayoutEffect;
  iso(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setSize((s) => (Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** Closed step silhouette: one flat top per hour, down to the baseline at both ends. */
export function stepArea(values: number[], w: number, h: number, y: (v: number) => number): string {
  const step = w / values.length;
  let d = `M0 ${h}`;
  values.forEach((v, i) => {
    d += ` L${(i * step).toFixed(2)} ${y(v).toFixed(2)} L${((i + 1) * step).toFixed(2)} ${y(v).toFixed(2)}`;
  });
  return `${d} L${w.toFixed(2)} ${h} Z`;
}

/** Just the top edge of the silhouette (the outline that carries the 3:1 contrast). */
export function stepEdge(values: number[], w: number, y: (v: number) => number): string {
  const step = w / values.length;
  let d = "";
  values.forEach((v, i) => {
    const yy = y(v).toFixed(2);
    d += `${i === 0 ? "M" : " L"}${(i * step).toFixed(2)} ${yy} L${((i + 1) * step).toFixed(2)} ${yy}`;
  });
  return d;
}

/** Round gridline values under a peak: 257 -> [100, 200]; 49 -> [20, 40]. */
export function gridValues(max: number): number[] {
  if (max < 4) return [];
  const raw = max / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = step; v < max * 0.98; v += step) out.push(v);
  return out;
}

/**
 * Where to print the two peaks on the hero row: the market's ("267 hotels at 1pm") above its step, Nappr's ("69 on Nappr") above the
 * blue. Positions in track pixels; each label is clamped inside the track, and Nappr's moves beside the market's when
 * the two would overlap. Widths are estimated from the 11 px tabular figures (6.2 px a character plus padding).
 */
export function peakLabels(row: ClockRow, w: number, y: (v: number) => number) {
  const LINE = 14;
  const width = (t: string) => Math.ceil(t.length * 6.2) + 4;
  const step = w / Math.max(1, row.cells.length);
  const peakOf = (key: "market" | "nappr") => {
    let best = -1;
    let at = 0;
    row.cells.forEach((c, i) => {
      if (c[key] > best) {
        best = c[key];
        at = i;
      }
    });
    return { value: Math.max(0, best), index: at };
  };
  const place = (text: string, index: number, value: number) => {
    const wd = width(text);
    const left = Math.min(Math.max(0, (index + 0.5) * step - wd / 2), Math.max(0, w - wd));
    const top = Math.max(0, y(value) - LINE - 2);
    return { text, left, top, width: wd };
  };
  const m = peakOf("market");
  const n = peakOf("nappr");
  const market = m.value > 0 ? place(`${count(m.value)} hotels at ${formatHour(row.cells[m.index].hour)}`, m.index, m.value) : null;
  let nappr = n.value > 0 ? place(`${count(n.value)} on Nappr`, n.index, n.value) : null;
  if (market && nappr) {
    const overlapX = nappr.left < market.left + market.width + 6 && market.left < nappr.left + nappr.width + 6;
    const overlapY = Math.abs(nappr.top - market.top) < LINE + 2;
    if (overlapX && overlapY) {
      const right = market.left + market.width + 8;
      nappr = right + nappr.width <= w ? { ...nappr, left: right, top: market.top } : { ...nappr, left: Math.max(0, market.left - 8 - nappr.width), top: market.top };
    }
  }
  return { market, nappr };
}

export function rowPeak(row: ClockRow): number {
  let m = 0;
  for (const c of row.cells) m = Math.max(m, c.market, c.nappr);
  return m;
}

// ---------------------------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------------------------

/** The header row on the same columns as `.mc-row` (styles.css): the label column, then the chart. */
const HEAD_GRID: Record<ClockSize, string> = {
  lg: "sm:grid-cols-[var(--mc-label)_minmax(0,1fr)] sm:gap-x-3",
  sm: "sm:grid-cols-[var(--mc-label)_minmax(0,1fr)] sm:gap-x-2.5",
};

interface Hover {
  row: number;
  hour: number;
}

export function MarketClock({ clock, size = "lg", zones = "all", rowHref, scope, aside, className }: MarketClockProps) {
  const brush = useHourBrush();
  const mode: DataMode = clock.inventoryMode;
  const uid = useId().replace(/:/g, "");
  const groupRef = useRef<HTMLDivElement>(null);
  useClockHotkey(groupRef);

  const zoneRows = size === "sm" ? [] : zones === "priority" ? clock.zones.filter((z) => z.priority) : clock.zones;
  const rows = [clock.all, ...zoneRows];
  const empty = clock.all.hotels === 0 || rowPeak(clock.all) === 0;

  const [sel, setSel] = useState<ClockSelection>(() => initialSelection(brush.range, clock.findings[0]?.hour));
  // The selection as of the last commit, read by event handlers so they never act on a stale render.
  const selRef = useRef(sel);
  const commit = useCallback((next: ClockSelection) => {
    selRef.current = next;
    setSel(next);
  }, []);
  const [hover, setHover] = useState<Hover | null>(null);
  const [focused, setFocused] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [live, setLive] = useState("");
  const [showTable, setShowTable] = useState(false);

  const apply = useCallback(
    (effect: ClockEffect | undefined) => {
      if (!effect) return;
      if (effect.type === "set") brush.set(effect.range);
      else brush.clear();
    },
    [brush],
  );

  const pending = pendingRange(sel);
  const cursorRow = Math.min(sel.row, rows.length - 1);
  const showCursor = focused && keyboard && !empty;
  const column = sel.dragging ? null : hover ? hover.hour : showCursor ? sel.hour : null;
  const columnRow = hover ? hover.row : cursorRow;

  // ---- readout: one line of exact numbers --------------------------------------------------
  let readout: ReactNode;
  if (empty) readout = "No hours read yet";
  else if (sel.dragging && pending) readout = <><strong className="font-semibold text-ink">{formatHourRange(pending)}</strong>. Release to brush these hours</>;
  else if (pending && showCursor) readout = <><strong className="font-semibold text-ink">{formatHourRange(pending)}</strong> selected. Enter to brush, Escape to cancel</>;
  else if (column !== null && rows[columnRow]) {
    const r = rows[columnRow];
    const cell = r.cells.find((c) => c.hour === column);
    readout = cell ? cellReadout(cell, r.label, mode) : null;
  } else if (brush.range) readout = <>Brushed <strong className="font-semibold text-ink">{brushLabel(brush.range)}</strong>. Drag again to change it</>;
  else readout = "Drag across the hours to see which leads would fill them";

  // ---- pointer: see ./pointer.ts (no event is read after its handler returns) -------------
  const makeHandlers = (rowIndex: number, track: () => HTMLElement | null) =>
    trackHandlers({
      rowIndex,
      disabled: empty,
      track,
      sel: selRef,
      commit,
      apply,
      // Only a move to another cell re-renders the clock.
      onHover: (h) => setHover((p) => (p?.row === h?.row && p?.hour === h?.hour ? p : h)),
      onPointerStart: () => {
        setKeyboard(false);
        groupRef.current?.focus({ preventScroll: true });
      },
      win: typeof window === "undefined" ? undefined : window,
    });

  // ---- keyboard --------------------------------------------------------------------------
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Keys pressed on a row label's link belong to the link.
    if (e.target !== e.currentTarget || empty || e.metaKey || e.ctrlKey || e.altKey) return;
    const step = keyStep(selRef.current, e.key, { shift: e.shiftKey, rows: rows.length, hasBrush: !!brush.range });
    if (!step.handled) return;
    e.preventDefault();
    e.stopPropagation();
    setKeyboard(true);
    setHover(null);
    commit(step.state);
    apply(step.effect);
    // Screen readers hear the same line sighted users read.
    const s = step.state;
    const p = pendingRange(s);
    const r = rows[Math.min(s.row, rows.length - 1)];
    if (step.effect?.type === "set") setLive(`Brushed ${brushLabel(step.effect.range)}.`);
    else if (step.effect?.type === "clear") setLive("Brush cleared.");
    else if (p) setLive(`${formatHourRange(p)} selected. Enter to brush.`);
    else {
      const cell = r?.cells.find((c) => c.hour === s.hour);
      if (cell && r) setLive(cellReadout(cell, r.label, mode));
    }
  };

  const instructionsId = `mc-help-${uid}`;
  const tableId = `mc-table-${uid}`;
  const peakCity = rowPeak(clock.all);
  const coverage = coverageText(clock);
  const priorityRows = zoneRows.filter((r) => r.priority);
  const otherRows = zoneRows.filter((r) => !r.priority);
  const grouped = zones === "all" && priorityRows.length > 0 && otherRows.length > 0;

  const renderRow = (row: ClockRow, index: number) => (
    <ClockTrackRow
      key={row.zone}
      row={row}
      kind={size === "sm" ? "sm" : index === 0 ? "hero" : "zone"}
      uid={uid}
      href={rowHref?.(row, brush.range)}
      brush={brush.range}
      pending={pending}
      column={column}
      columnStrong={columnRow === index}
      cursor={showCursor && cursorRow === index && !pending ? sel.hour : null}
      empty={index === 0 && empty}
      makeHandlers={(track) => makeHandlers(index, track)}
    />
  );

  return (
    <figure className={cn("mc min-w-0", size === "sm" ? "mc-sm" : "mc-lg", className)} data-market-clock="">
      {/* What the chart compares, in words, before anything is drawn. */}
      {size === "lg" && !empty ? (
        <p className="mb-4 max-w-[72ch] text-[13px] leading-5 text-ink-2">
          Hotels with a day room for sale, hour by hour, on{" "}
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span aria-hidden className="mc-swatch mc-swatch-market" />
            <strong className="font-semibold text-ink">any site we checked</strong>
          </span>{" "}
          and on{" "}
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span aria-hidden className="mc-swatch mc-swatch-nappr" />
            <strong className="font-semibold text-ink">{napprSide(mode)}</strong>
          </span>
          . Where the hatching shows above the blue, competitors sell hours Nappr doesn’t.
        </p>
      ) : null}
      {/* readout + brush chip: one line, height reserved so nothing jumps. From 640 px up it sits on the rows' grid, so
          the readout starts at the chart's left edge and the actions end at its right edge. */}
      <div className={cn("mc-head mb-3 flex sm:grid sm:min-h-8 sm:items-center", HEAD_GRID[size])}>
        <div aria-hidden className="hidden sm:block" />
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 sm:flex-nowrap">
          {/* Below 640 px the line would wrap word by word, so phones get only the chip. */}
          <p aria-hidden className="mc-readout hidden min-w-0 flex-1 truncate text-[13px] leading-5 text-ink-2 tnum sm:block">
            {readout}
          </p>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {brush.range ? <BrushChip range={brush.range} onClear={brush.clear} size="sm" /> : null}
            {aside}
          </div>
        </div>
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic>
        {live}
      </div>

      <div className="mc-scroll">
        <div
          ref={groupRef}
          role="group"
          tabIndex={0}
          aria-roledescription="hour clock"
          aria-label={`Market clock: hotels with a day room for sale each hour, on the market and on ${napprSide(mode)}${brush.range ? `. Brushed ${brushLabel(brush.range)}` : ""}`}
          aria-describedby={instructionsId}
          onKeyDown={onKeyDown}
          onFocus={(e) => {
            if (e.target !== e.currentTarget) return;
            setFocused(true);
            const visible = e.currentTarget.matches?.(":focus-visible") ?? false;
            if (visible) setKeyboard(true);
            const s = selRef.current;
            if (!s.dragging && brush.range && s.anchor === null) commit({ ...s, hour: brush.range.fromHour });
          }}
          onBlur={(e) => {
            if (e.target !== e.currentTarget) return;
            setFocused(false);
            // A blur during a drag (e.g. the window lost focus) is not a release: the pointer handlers end the drag.
            if (!selRef.current.dragging) commit({ ...selRef.current, anchor: null });
          }}
          className="mc-group rounded-[8px] outline-offset-4"
        >
          {renderRow(clock.all, 0)}
          <Axis size={size} />
          {zoneRows.length ? (
            <div className="mc-zones">
              {grouped || (zones === "priority" && priorityRows.length > 0) ? <GroupLabel>Priority zones</GroupLabel> : null}
              {priorityRows.map((r) => renderRow(r, rows.indexOf(r)))}
              {grouped ? <GroupLabel>Other zones</GroupLabel> : null}
              {otherRows.map((r) => renderRow(r, rows.indexOf(r)))}
              {zoneRows.length > 6 ? <Axis size={size} quiet /> : null}
            </div>
          ) : null}
        </div>
      </div>

      <figcaption className="mc-caption mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="mc-swatch mc-swatch-market" />
          <span>Any site we checked</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="mc-swatch mc-swatch-nappr" />
          <span>On {napprSide(mode)}</span>
        </span>
        {scope ? <span>{scope}</span> : null}
        {size === "lg" && !empty ? (
          <InfoTip label="About these numbers">
            <span className="block tnum">Each zone has its own scale; the city goes up to {count(peakCity)}.</span>
            {coverage ? <span className="mt-1 block tnum">{coverage}</span> : null}
          </InfoTip>
        ) : null}
        {size === "lg" ? (
          <button
            type="button"
            aria-expanded={showTable}
            aria-controls={tableId}
            onClick={() => setShowTable((v) => !v)}
            className="link ml-auto font-medium"
          >
            {showTable ? "Hide the table" : "Show as table"}
          </button>
        ) : null}
      </figcaption>

      <p id={instructionsId} className="sr-only">
        Left and Right arrows move between hours, Up and Down between zones. Shift with an arrow selects several hours. Enter brushes the selected hours,
        Escape clears the brush. Press H anywhere on this screen to come back here.
      </p>
      {showTable ? (
        <div className="mt-3 overflow-x-auto rounded-[8px] border border-line">
          <ClockTable id={tableId} rows={rows} mode={mode} visible />
        </div>
      ) : null}
      {/* The compact clock has no "Show as table"; screen readers still get every number. */}
      {size === "sm" ? <ClockTable rows={rows} mode={mode} /> : null}
    </figure>
  );
}

/**
 * The denominators, once, from the data: "263 of 269 hotels list hours. 6 sell a day room on ResortPass, whose page
 * shows no hours." Null when the API does not send the totals.
 */
export function coverageText(clock: Pick<MarketClockData, "all" | "hotelsTotal" | "hotelsWithoutHours">): string | null {
  const total = clock.hotelsTotal;
  if (total == null || total <= 0) return null;
  const listed = clock.all.hotels;
  const without = clock.hotelsWithoutHours ?? Math.max(0, total - listed);
  const first = `${count(listed)} of ${count(total)} hotels list hours.`;
  if (without <= 0) return first;
  return `${first} ${count(without)} ${without === 1 ? "sells" : "sell"} a day room on ResortPass, whose page shows no hours.`;
}

/** "Dayuse, HotelsByDay, BYHOURS, DayBreakHotels or their own site". */
export function marketSites(platforms: string[]): string {
  const names = platforms.map((p) => (p === "direct" ? "their own site" : (PLATFORMS[p as keyof typeof PLATFORMS]?.label ?? p)));
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : (names[0] ?? "");
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <div className="mc-row mc-group-label" aria-hidden>
      <div className="text-[12px] font-medium text-muted">{children}</div>
      <div className="hidden sm:block" />
    </div>
  );
}

function Axis({ size, quiet }: { size: ClockSize; quiet?: boolean }) {
  const ticks = axisTicks(size === "sm" ? 6 : 3);
  return (
    <div className={cn("mc-row mc-axis", quiet && "mc-axis-quiet")} aria-hidden>
      <div className="mc-label-spacer" />
      <div className="relative h-5 text-[11px] text-muted tnum">
        {ticks.map((t, i) => (
          <span
            key={t.min}
            className={cn("absolute top-1", i % 2 === 1 && ticks.length > 5 && "hidden sm:inline")}
            style={{ left: `${t.pct}%`, transform: i === 0 ? "none" : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)" }}
          >
            {t.label}
          </span>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------------------------

const TRACK_H = { hero: 176, zone: 40, sm: 56 } as const;

function ClockTrackRow({
  row,
  kind,
  uid,
  href,
  brush,
  pending,
  column,
  columnStrong,
  cursor,
  empty,
  makeHandlers,
}: {
  row: ClockRow;
  kind: "hero" | "zone" | "sm";
  uid: string;
  href?: string;
  brush: HourRange | null;
  pending: HourRange | null;
  column: number | null;
  columnStrong: boolean;
  cursor: number | null;
  empty: boolean;
  makeHandlers: (track: () => HTMLElement | null) => ReturnType<typeof trackHandlers>;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const { w, h } = useTrackSize(trackRef, TRACK_H[kind]);
  const peak = Math.max(1, rowPeak(row));
  const top = kind === "hero" ? 18 : kind === "sm" ? 6 : 4;
  const y = (v: number) => h - (v / peak) * (h - top);
  const market = row.cells.map((c) => c.market);
  const nappr = row.cells.map((c) => c.nappr);
  const peaks = kind === "hero" && !empty ? peakLabels(row, w, y) : null;
  const hatchId = `mc-hatch-${uid}-${row.zone}`;

  const name = (
    <span className={cn("truncate", kind === "hero" ? "font-display text-[17px] leading-none text-ink" : "text-[13px] font-medium text-ink-2")}>
      {row.label}
    </span>
  );
  const label = (
    <div className="mc-label min-w-0">
      <div className="flex min-w-0 items-baseline gap-1">
        {href ? (
          <Link to={href} className="min-w-0 truncate hover:underline" title={`Leads in ${row.label}`}>
            {name}
          </Link>
        ) : (
          name
        )}
        {/* The group label says "Priority zones" once; screen readers, which skip it, hear it per row. */}
        {row.priority ? <span className="sr-only">priority zone</span> : null}
      </div>
      <div className="mc-meta text-[11px] leading-snug text-muted tnum">
        {count(row.hotels)} {row.hotels === 1 ? "hotel" : "hotels"}
        {kind === "zone" ? <>, up to {count(rowPeak(row))} at once</> : null}
      </div>
    </div>
  );

  return (
    <div className={cn("mc-row", `mc-row-${kind}`)}>
      {label}
      <div
        ref={trackRef}
        className={cn("mc-track relative", empty && "mc-track-empty")}
        style={{ height: TRACK_H[kind] }}
        data-hours={DAY_HOURS.length}
        {...makeHandlers(() => trackRef.current)}
      >
        {/* hour grid is CSS (background); then the hovered column, the brush band, the silhouettes */}
        {column !== null ? <span aria-hidden className={cn("mc-column", columnStrong && "mc-column-strong")} style={colStyle(column)} /> : null}
        {brush ? <span aria-hidden className="mc-band" style={bandStyle(brush)} /> : null}
        {pending ? <span aria-hidden className="mc-band mc-band-pending" style={bandStyle(pending)} /> : null}


        {empty ? (
          <span className="absolute inset-0 flex items-center justify-center text-[13px] text-muted">No hours read yet. The clock fills in after a crawl reads each site’s hours.</span>
        ) : (
          <svg aria-hidden className="mc-svg mc-reveal" width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" focusable="false">
            <defs>
              <pattern id={hatchId} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="5" height="5" className="mc-hatch-bg" />
                <line x1="0.6" y1="0" x2="0.6" y2="5" className="mc-hatch-line" />
              </pattern>
            </defs>
            <path d={stepArea(market, w, h, y)} className="mc-market" fill={`url(#${hatchId})`} />
            <path d={stepEdge(market, w, y)} className="mc-market-edge" />
            <path d={stepArea(nappr, w, h, y)} className="mc-nappr" />
            <path d={stepEdge(nappr, w, y)} className="mc-nappr-edge" />
          </svg>
        )}

        {peaks?.market ? (
          <span aria-hidden data-peak="market" className="mc-peak text-ink-2" style={{ left: peaks.market.left, top: peaks.market.top }}>
            {peaks.market.text}
          </span>
        ) : null}
        {peaks?.nappr ? (
          <span aria-hidden data-peak="nappr" className="mc-peak text-sky-ink" style={{ left: peaks.nappr.left, top: peaks.nappr.top }}>
            {peaks.nappr.text}
          </span>
        ) : null}
        {brush ? <span aria-hidden className="mc-band-frame" style={bandStyle(brush)} /> : null}
        {pending ? <span aria-hidden className="mc-band-frame mc-band-frame-pending" style={bandStyle(pending)} /> : null}
        {cursor !== null ? <span aria-hidden className="mc-cursor" style={colStyle(cursor)} /> : null}
      </div>
    </div>
  );
}

function colStyle(hour: number): React.CSSProperties {
  const g = rangeGeometry({ fromHour: hour, toHour: hour + 1 });
  return { left: `${g.left}%`, width: `${g.width}%` };
}

function bandStyle(range: HourRange): React.CSSProperties {
  const g = rangeGeometry(range);
  return { left: `${g.left}%`, width: `${g.width}%` };
}

// ---------------------------------------------------------------------------------------------
// Brush chip, hidden table, loading and error
// ---------------------------------------------------------------------------------------------

const CHIP_HEIGHT = { sm: "h-6", md: "h-7", lg: "h-8" } as const;

/**
 * "6pm to 10pm ×": shows the brush and clears it. `prefix` turns it into e.g. "Would fill 6pm to 10pm".
 * Height comes from `size` only (sm 24 px, md 28 px, lg 32 px). `cn()` doesn't merge Tailwind classes, so callers
 * must not pass their own `h-*` in `className`.
 */
export function BrushChip({
  range,
  onClear,
  prefix,
  size = "md",
  className,
}: {
  range: HourRange;
  onClear: () => void;
  prefix?: string;
  size?: keyof typeof CHIP_HEIGHT;
  className?: string;
}) {
  const text = `${prefix ? `${prefix} ` : ""}${brushLabel(range)}`;
  return (
    <span className={cn("mc-chip inline-flex items-center gap-1 rounded-md border border-sky-line bg-sky-wash pr-0.5 pl-2 text-[12px] font-medium text-sky-ink tnum", CHIP_HEIGHT[size], className)}>
      <span className="whitespace-nowrap">{text}</span>
      <button
        type="button"
        onClick={onClear}
        aria-label={`Clear the hour brush, ${brushLabel(range)}`}
        title="Clear the hour brush (Escape on the clock)"
        // At most 24 px and never taller than the chip (a 24 px chip leaves 22 px inside its border); the pseudo-element
        // widens the hit area without changing the look.
        className="relative inline-flex aspect-square h-full max-h-6 shrink-0 items-center justify-center rounded text-sky-ink after:absolute after:-inset-2.5 after:content-[''] hover:bg-sky-line/60"
      >
        <X className="size-3.5" aria-hidden strokeWidth={2.5} />
      </button>
    </span>
  );
}

/** The same numbers as text. Rows: the city and each zone shown; columns: hours. */
export function ClockTable({ rows, mode, id, visible }: { rows: ClockRow[]; mode: DataMode; id?: string; visible?: boolean }) {
  const side = napprSide(mode);
  const table = (
    <table id={id} className={visible ? "mc-table w-full min-w-[960px] text-[12px] tnum" : undefined}>
      <caption className={visible ? "px-3 py-2 text-left text-[12px] text-muted" : undefined}>
        Hotels with a day room for sale each hour, New York time. Each cell: on any site we checked / on {side}.
      </caption>
      <thead>
        <tr>
          <th scope="col">Zone</th>
          {DAY_HOURS.map((h) => (
            <th key={h} scope="col">
              {formatHourRange({ fromHour: h, toHour: h + 1 })}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.zone}>
            <th scope="row">
              {r.label} ({r.hotels} hotels)
            </th>
            {r.cells.map((c) => (
              <td key={c.hour}>
                <span className="sr-only">
                  {c.market} on any site, {c.nappr} on {side}
                </span>
                <span aria-hidden>
                  {c.market}
                  <span className="text-muted"> / </span>
                  <span className="text-sky-ink">{c.nappr}</span>
                </span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
  // A table ignores sr-only's 1px width, so the hidden copy sits in a div that does shrink (no sideways scroll).
  return visible ? table : <div className="sr-only">{table}</div>;
}

/**
 * Same footprint as the loaded clock, so nothing shifts when it arrives. Below 640 px the lg rows stack (label line,
 * then the track) and the caption and coverage lines wrap, so the skeleton reserves those heights there.
 */
export function MarketClockSkeleton({ size = "lg", zoneRows = 5 }: { size?: ClockSize; zoneRows?: number }) {
  const lg = size === "lg";
  return (
    <div role="status" aria-label="Loading the market clock" className={cn("mc", lg ? "mc-lg" : "mc-sm")}>
      <div className={cn("mc-head mb-3 flex min-h-5 items-center sm:grid sm:min-h-8", HEAD_GRID[size])}>
        <div aria-hidden className="hidden sm:block" />
        <Skeleton className="ml-auto h-3.5 w-20 sm:ml-0 sm:w-64 sm:max-w-full" />
      </div>
      <div className="mc-row mc-row-hero">
        <div className={cn("mc-label", lg && "min-h-[21px] items-center sm:min-h-0")}>
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-3 w-14 sm:mt-1.5" />
        </div>
        <Skeleton className="w-full" style={{ height: TRACK_H[lg ? "hero" : "sm"] }} />
      </div>
      <div className="mc-row mc-axis">
        <div className="mc-label-spacer" />
        <div className="h-5" />
      </div>
      {lg
        ? Array.from({ length: zoneRows }).map((_, i) => (
            <div key={i} className="mc-row mc-row-zone">
              <div className="mc-label min-h-5 items-center sm:min-h-0">
                <Skeleton className="h-3.5" style={{ width: `${48 + ((i * 23) % 40)}%` }} />
              </div>
              <Skeleton className="w-full" style={{ height: TRACK_H.zone }} />
            </div>
          ))
        : null}
      {/* the caption (swatches, scope, table toggle) */}
      <div className={cn("mt-3", lg ? "h-[72px] sm:h-[18px]" : "h-[18px]")} />
    </div>
  );
}

export function MarketClockError({ onRetry, retrying }: { onRetry: () => void; retrying?: boolean }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[8px] border border-dashed border-line-strong bg-paper px-4 py-3 text-[13px] text-ink-2">
      <span>The market clock didn’t load. The rest of the page is current.</span>
      <button type="button" onClick={onRetry} disabled={retrying} className="link inline-flex items-center gap-1 font-medium disabled:opacity-60">
        <RefreshCw className={cn("size-3.5", retrying && "animate-spin")} aria-hidden /> Try again
      </button>
    </div>
  );
}
