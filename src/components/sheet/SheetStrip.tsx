/**
 * The hotel's own day strip on the day sheet: one row per site, 6am to midnight, windows as bars with their times
 * written on or beside them, and the hours no site sells hatched across the whole strip. Drawn here rather than with
 * DayStrip because the sheet needs the hatching, the from price and the link per row, and must print in black and white.
 */
import type { DaySheet, DaySheetRow, HourMask } from "@shared/types";
import { DAY_END_HOUR, DAY_START_HOUR } from "@shared/constants";
import { DAY_MASK, maskRanges } from "@shared/hours";
import { barColor, barTextDark, sortPlatforms } from "@/lib/platform";
import { axisTicks, formatWindow, packBars } from "@/lib/time";
import { cn, money } from "@/lib/format";
import { ExternalLink } from "../ui";
import { formatSheetDate, hasNoWindows, hoursText, NO_HOURS_TEXT, NO_SITE_BY_DAY, rowText, sheetPlatformLabel } from "./sheetText";

type Size = "full" | "compact";

const SPAN = DAY_END_HOUR - DAY_START_HOUR;

/** Left and width, in % of the 6am-to-midnight axis, of each run of hours in a mask. */
export function hourSegments(mask: HourMask): { left: number; width: number; fromHour: number; toHour: number }[] {
  return maskRanges(mask & DAY_MASK).map((r) => ({
    fromHour: r.fromHour,
    toHour: r.toHour,
    left: ((r.fromHour - DAY_START_HOUR) / SPAN) * 100,
    width: ((r.toHour - r.fromHour) / SPAN) * 100,
  }));
}

function barStyle(row: DaySheetRow): React.CSSProperties {
  if (row.platform === "direct") {
    return {
      color: "var(--color-p-direct)",
      backgroundColor: "color-mix(in srgb, var(--color-p-direct) 18%, white)",
      boxShadow: "inset 0 0 0 1px var(--color-p-direct)",
    };
  }
  return { backgroundColor: barColor(row.platform), boxShadow: "inset 0 0 0 1px rgba(12,26,43,0.55)" };
}

function priceText(row: DaySheetRow): string | null {
  if (row.fromPrice == null) return null;
  return `from ${money(row.fromPrice)}`;
}

/** Hidden table: the text alternative of the strip (sites, their windows, prices, and the hours no site sells by the day). */
export function StripTable({ sheet, offered }: { sheet: DaySheet; offered?: HourMask }) {
  const rows = sortPlatforms(sheet.rows);
  const unsold = hoursText(sheet.unsoldHours);
  return (
    // sr-only sits on a wrapper: a table ignores its 1px width and would make the page scroll sideways.
    <div className="sr-only">
      <table>
        <caption>Hours each site sells a room at {sheet.name}, as listed on {formatSheetDate(sheet.capturedOn)}</caption>
        <thead>
          <tr>
            <th scope="col">Site</th>
            <th scope="col">Hours for sale</th>
            <th scope="col">From price</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.platform}>
              <th scope="row">{sheetPlatformLabel(r.platform)}</th>
              <td>{rowText(r)}</td>
              <td>{priceText(r) ?? "Not shown"}</td>
            </tr>
          ))}
          <tr>
            <th scope="row">No site</th>
            <td>{unsold ? `${NO_SITE_BY_DAY}: ${unsold}` : "Every hour from 6am to midnight is sold by the day on some site"}</td>
            <td />
          </tr>
          {offered ? (
            <tr>
              <th scope="row">Offered</th>
              <td>The hotel replied that it would open {hoursText(offered) || "no whole hours"}</td>
              <td />
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

function Axis({ size }: { size: Size }) {
  const ticks = axisTicks(size === "compact" ? 6 : 3);
  return (
    <div aria-hidden className={cn("flex tnum text-muted", size === "compact" ? "text-[12px]" : "text-[12px]")}>
      <div className="ds-col-label shrink-0" />
      <div className={cn("relative flex-1", size === "compact" ? "h-4" : "h-5")}>
        {ticks.map((t, i) => (
          <span
            key={t.min}
            className={cn("absolute top-0 whitespace-nowrap", size === "full" && i % 2 === 1 && "max-sm:hidden")}
            style={{ left: `${t.pct}%`, transform: i === 0 ? "none" : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)" }}
          >
            {t.label}
          </span>
        ))}
      </div>
      <div className="ds-col-end shrink-0" />
    </div>
  );
}

/** The paper bed under the rows: hour lines and the hatched hours no site sells by the day, full height. */
function Bed({ unsold, size }: { unsold: HourMask; size: Size }) {
  const ticks = axisTicks(size === "compact" ? 6 : 3);
  return (
    <div aria-hidden className="ds-bed absolute inset-y-0" style={{ left: "var(--ds-label)", right: "var(--ds-end)" }}>
      {hourSegments(unsold).map((s) => (
        <span key={s.fromHour} data-unsold={`${s.fromHour}-${s.toHour}`} className="ds-hatch absolute inset-y-0" style={{ left: `${s.left}%`, width: `${s.width}%` }} />
      ))}
      {ticks.slice(1, -1).map((t) => (
        <span key={t.min} className="absolute inset-y-0 w-px bg-line-strong/70" style={{ left: `${t.pct}%` }} />
      ))}
    </div>
  );
}

function Row({ row, size }: { row: DaySheetRow; size: Size }) {
  const { bars, lanes } = packBars(row.slots);
  const LANE = size === "compact" ? 7 : 22;
  const GAP = size === "compact" ? 2 : 3;
  const h = lanes * LANE + (lanes - 1) * GAP;
  const label = sheetPlatformLabel(row.platform);
  const price = priceText(row);
  const link = size === "full" && row.url ? (
    <ExternalLink href={row.url} className="text-[12px]" title={`${label} listing`}>
      <span className="sr-only">{label} </span>listing
    </ExternalLink>
  ) : null;

  return (
    <div className={cn("relative flex items-center", size === "compact" ? "py-[2px]" : "py-[5px]")}>
      <div className={cn("ds-col-label shrink-0 pr-3 leading-tight", size === "compact" ? "truncate text-[12px] text-ink-2" : "text-[13px] font-medium text-ink")}>
        <span aria-hidden>{label}</span>
        {size === "full" && (price || link) ? (
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-[12px] font-normal text-muted sm:hidden">
            {price ? <span className="tnum">{price}</span> : null}
            {link}
          </div>
        ) : null}
      </div>
      <div aria-hidden className="relative flex-1" style={{ height: h }}>
        {bars.length === 0 && size === "full" ? (
          <span className="absolute inset-y-0 left-1.5 flex items-center">
            <span className="rounded bg-surface px-1.5 py-px text-[12px] text-ink-2 shadow-[0_0_0_1px_var(--color-line)]">
              {NO_HOURS_TEXT}
            </span>
          </span>
        ) : null}
        {bars.map((b, j) => {
          const text = formatWindow(b.start, b.end);
          const inside = b.width >= 26;
          const end = b.left + b.width;
          return (
            <span key={j}>
              <span
                data-window={text}
                className={cn(
                  "ds-bar absolute flex items-center overflow-hidden whitespace-nowrap tnum",
                  size === "compact" ? "rounded-[2px]" : "rounded-[4px] px-1.5 text-[11.5px] font-medium",
                  row.platform === "direct" && "striped",
                  barTextDark(row.platform) ? "text-ink" : "text-white",
                )}
                style={{ left: `${b.left}%`, width: `max(${b.width}%, 3px)`, top: b.lane * (LANE + GAP), height: LANE, ...barStyle(row) }}
              >
                {size === "full" && inside ? <span className={cn(row.platform === "direct" && "rounded bg-white/90 px-1 text-ink")}>{text}</span> : null}
              </span>
              {size === "full" && !inside ? (
                <span
                  className="absolute flex items-center whitespace-nowrap tnum text-[11.5px] font-medium text-ink"
                  style={{
                    top: b.lane * (LANE + GAP),
                    height: LANE,
                    ...(end < 72 ? { left: `calc(${end}% + 4px)` } : { right: `calc(${100 - b.left}% + 4px)` }),
                  }}
                >
                  <span className="rounded bg-surface/95 px-1">{text}</span>
                </span>
              ) : null}
            </span>
          );
        })}
      </div>
      {size === "full" ? (
        <div className="ds-col-end hidden shrink-0 items-center justify-end gap-3 pl-3 text-[12px] sm:flex">
          {price ? <span className="tnum text-ink-2">{price}</span> : null}
          <span className="ds-no-print">{link}</span>
        </div>
      ) : null}
    </div>
  );
}

/** The hours the hotel offered in its latest reply: outlined boxes on their own lane, labelled "Offered". */
function OfferedLane({ mask, size }: { mask: HourMask; size: Size }) {
  return (
    <div data-offered-lane className={cn("relative flex items-center border-t border-dashed border-line-strong", size === "compact" ? "mt-1 pt-1" : "mt-1.5 pt-1.5")}>
      <div className={cn("ds-col-label shrink-0 pr-3 font-semibold text-ink", size === "compact" ? "text-[12px]" : "text-[13px]")}>
        <span aria-hidden>Offered</span>
      </div>
      <div aria-hidden className="relative flex-1" style={{ height: size === "compact" ? 10 : 22 }}>
        {hourSegments(mask).map((s) => (
          <span
            key={s.fromHour}
            data-offered={`${s.fromHour}-${s.toHour}`}
            className="ds-offered absolute inset-y-0 rounded-[3px]"
            style={{ left: `${s.left}%`, width: `${s.width}%` }}
          />
        ))}
      </div>
      {size === "full" ? <div className="ds-col-end shrink-0" /> : null}
    </div>
  );
}

function NoSiteLegend({ sheet, size }: { sheet: DaySheet; size: Size }) {
  const text = hoursText(sheet.unsoldHours);
  if (!text) return null;
  return (
    <p aria-hidden className={cn("flex items-start gap-2 text-ink-2", size === "compact" ? "mt-2 text-[12px]" : "mt-3 text-[13px]")}>
      <span className={cn("ds-hatch mt-1 inline-block shrink-0 rounded-[2px] shadow-[inset_0_0_0_1px_var(--color-line-strong)]", size === "compact" ? "h-2.5 w-4" : "h-3 w-5")} />
      <span>
        <span className="font-medium text-ink">{NO_SITE_BY_DAY}</span>
        <span className="text-muted">: {text}</span>
      </span>
    </p>
  );
}

/** One hatched band, for a hotel no site shows a single window for. Rows (day rooms listed without hours) follow. */
function EmptyBand({ sheet, size, offered }: { sheet: DaySheet; size: Size; offered?: HourMask }) {
  const rows = sortPlatforms(sheet.rows);
  return (
    <div>
      <Axis size={size} />
      <div className="flex">
        <div className="ds-col-label shrink-0" />
        <div
          data-empty-band
          className={cn("ds-hatch flex flex-1 items-center justify-center rounded-md px-2 shadow-[inset_0_0_0_1px_var(--color-line-strong)]", size === "compact" ? "h-6" : "h-14")}
        >
          <span className={cn("rounded bg-surface px-2 py-0.5 text-center text-ink", size === "compact" ? "text-[12px]" : "text-[13px] font-medium")}>
            No site we checked lists hours for a day room at your hotel
          </span>
        </div>
        <div className="ds-col-end shrink-0" />
      </div>
      {offered ? <OfferedLane mask={offered} size={size} /> : null}
      {rows.length && size === "full" ? (
        <ul className="mt-3 space-y-1 text-[13px]">
          {rows.map((r) => (
            <li key={r.platform} className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-ink">{sheetPlatformLabel(r.platform)}</span>
              <span className="text-ink-2">{NO_HOURS_TEXT}</span>
              {priceText(r) ? <span className="tnum text-muted">{priceText(r)}</span> : null}
              {r.url ? (
                <span className="ds-no-print">
                  <ExternalLink href={r.url} className="text-[12px]">
                    <span className="sr-only">{sheetPlatformLabel(r.platform)} </span>listing
                  </ExternalLink>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SheetStrip({
  sheet,
  size = "full",
  className,
  offered,
}: {
  sheet: DaySheet;
  size?: Size;
  className?: string;
  /** Hours the hotel offered in its latest reply; drawn on their own "Offered" lane. */
  offered?: HourMask;
}) {
  const rows = sortPlatforms(sheet.rows);
  return (
    <figure className={cn("ds-strip m-0", className)} data-size={size}>
      <StripTable sheet={sheet} offered={offered} />
      {hasNoWindows(sheet) ? (
        <EmptyBand sheet={sheet} size={size} offered={offered} />
      ) : (
        <>
          <Axis size={size} />
          <div className="relative">
            <Bed unsold={sheet.unsoldHours} size={size} />
            <div className="relative">
              {rows.map((r) => (
                <Row key={r.platform} row={r} size={size} />
              ))}
              {offered ? <OfferedLane mask={offered} size={size} /> : null}
            </div>
          </div>
          <NoSiteLegend sheet={sheet} size={size} />
        </>
      )}
    </figure>
  );
}
