/**
 * Signature element 1: the day strip. 6am → midnight, one lane per platform.
 * Nappr in sky, competitors in ink tints, hotel-direct striped. Always carries a text alternative.
 */
import { Fragment, useEffect, useState } from "react";
import type { PlatformId } from "@shared/types";
import { DAY_MASK, maskRanges, type HourRange } from "@shared/hours";
import type { HourMask } from "@shared/types";
import { barColor, barTextDark, platformLabel, sortPlatforms } from "@/lib/platform";
import {
  axisFraction,
  axisTicks,
  AXIS_END_MIN,
  AXIS_START_MIN,
  describeStrip,
  formatMinutes,
  formatWindow,
  nowMinutesNY,
  mergeOverlapping,
  packBars,
  type StripRow,
} from "@/lib/time";
import { cn } from "@/lib/format";
import { brushedText, offeredHoursText } from "@/lib/rowTips";
import { Tip } from "./ui";

export type { StripRow };

function useNowMinutes(enabled: boolean) {
  const [now, setNow] = useState(() => nowMinutesNY());
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => setNow(nowMinutesNY()), 60_000);
    return () => clearInterval(t);
  }, [enabled]);
  return now;
}

/** Left and width (percent of the axis) of the brushed hours. */
function bandBox(band: HourRange): React.CSSProperties {
  const a = axisFraction(band.fromHour * 60);
  const b = axisFraction(band.toHour * 60);
  return { left: `${a * 100}%`, width: `${Math.max(0, b - a) * 100}%` };
}

/** " Brushed hours: 6pm to 10pm." for the text alternatives; one wording with the row tooltip (rowTips). */
const bandText = brushedText;

function barStyle(p: PlatformId): React.CSSProperties {
  if (p === "direct") {
    return { color: "var(--color-p-direct)", backgroundColor: "color-mix(in srgb, var(--color-p-direct) 18%, white)", boxShadow: "inset 0 0 0 1px var(--color-p-direct)" };
  }
  return { backgroundColor: barColor(p) };
}

// ---------------------------------------------------------------------------------------------
// Mini
// ---------------------------------------------------------------------------------------------

export function DayStripMini({
  rows,
  className,
  width = 132,
  focusable = true,
  band,
  offered,
  tip,
}: {
  rows: StripRow[];
  className?: string;
  width?: number;
  focusable?: boolean;
  /**
   * Plain-text explanation for the shared hover layer (HoverTips), see stripTip. Lists of rows pass it so they mount
   * no Radix tooltip per row; without it the strip keeps its Radix tooltip.
   */
  tip?: string;
  /** The hour brush, drawn as a quiet sky band behind the bars. */
  band?: HourRange | null;
  /** Hours the hotel offered in a day-sheet reply, drawn as dashed outlines (not sold hours, not the brush). */
  offered?: HourMask;
}) {
  const sorted = sortPlatforms(rows).filter((r) => r.slots.length > 0);
  const text = describeStrip(sorted);
  const offeredRanges = offered ? maskRanges(offered & DAY_MASK) : [];
  const offeredText = offeredHoursText(offered);
  const laneH = sorted.length > 4 ? 2 : 3;
  const gap = 1;
  const height = Math.max(12, sorted.length * (laneH + gap) + 4);

  const strip = (
    <div
      role="img"
      aria-label={`Bookable hours: ${text}.${bandText(band)}${offeredText}`}
      tabIndex={focusable ? 0 : undefined}
      data-tip={tip}
      className={cn("relative shrink-0 rounded-[3px] bg-paper outline-offset-2", className)}
      style={{ width, height, boxShadow: "inset 0 0 0 1px var(--color-line)" }}
    >
      {band ? <span aria-hidden className="strip-band" style={bandBox(band)} /> : null}
      {offeredRanges.map((r) => (
        <span key={r.fromHour} aria-hidden className="strip-offered" style={bandBox(r)} />
      ))}
      {/* noon and 6pm guides */}
      {[720, 1080].map((m) => (
        <span key={m} aria-hidden className="absolute top-0 bottom-0 w-px bg-line" style={{ left: `${axisFraction(m) * 100}%` }} />
      ))}
      {sorted.length === 0 ? (
        <span aria-hidden className="absolute inset-x-1 top-1/2 h-px -translate-y-1/2 border-t border-dashed border-line-strong" />
      ) : (
        sorted.map((r, i) =>
          packBars(mergeOverlapping(r.slots)).bars.map((b, j) => (
            <span
              key={`${r.platform}-${j}`}
              aria-hidden
              className={cn("absolute rounded-[1px]", r.platform === "direct" && "striped")}
              style={{
                left: `${b.left}%`,
                width: `max(${b.width}%, 2px)`,
                top: 2 + i * (laneH + gap),
                height: laneH,
                ...(r.platform === "direct" ? { color: "var(--color-p-direct)" } : { backgroundColor: barColor(r.platform) }),
              }}
            />
          )),
        )
      )}
    </div>
  );

  if (tip) return strip;
  return (
    <Tip
      content={
        sorted.length === 0 ? (
          "No time windows listed on any platform"
        ) : (
          <div className="space-y-0.5">
            {sorted.map((r) => (
              <div key={r.platform} className="flex gap-2">
                <span className={cn("w-24 shrink-0", r.platform === "nappr" ? "font-semibold text-[#7cc4ea]" : "text-white/70")}>{platformLabel(r.platform)}</span>
                <span className="tnum">{r.slots.map((s) => formatWindow(s.start, s.end)).join(", ")}</span>
              </div>
            ))}
          </div>
        )
      }
    >
      {strip}
    </Tip>
  );
}

// ---------------------------------------------------------------------------------------------
// Full
// ---------------------------------------------------------------------------------------------

export function DayStrip({
  rows,
  showNow = true,
  showAxis = true,
  className,
  labelWidth = 112,
  emptyText = "No time windows listed",
  tickHours = 3,
  band,
}: {
  rows: StripRow[];
  showNow?: boolean;
  showAxis?: boolean;
  className?: string;
  labelWidth?: number;
  emptyText?: string;
  /** Axis label spacing; use 6 in narrow containers. */
  tickHours?: number;
  /** The hour brush, drawn as a quiet sky band behind the bars of every lane. */
  band?: HourRange | null;
}) {
  const sorted = sortPlatforms(rows);
  const now = useNowMinutes(showNow);
  const nowIn = now >= AXIS_START_MIN && now <= AXIS_END_MIN;
  // The label is centred on the line, except near either end of the axis, where it would run past the strip (and, at
  // night, make the pane scroll sideways): there it sits against the line on the side with room.
  const nowFrac = axisFraction(now);
  const nowLabelPos = nowFrac > 0.88 ? "right-[2px] text-right" : nowFrac < 0.12 ? "left-[-1px]" : "left-1/2 -translate-x-1/2";
  const ticks = axisTicks(tickHours);
  const text = describeStrip(sorted);
  const LANE = 18;

  return (
    <figure className={cn("@container w-full", className)}>
      <figcaption className="sr-only">
        Bookable hours by platform, New York time: {text}.{bandText(band)}
      </figcaption>
      <div aria-hidden className="relative">
        {showAxis ? (
          <div className="flex text-[12px] text-muted tnum">
            <div style={{ width: labelWidth }} className="shrink-0" />
            <div className="relative h-5 flex-1">
              {ticks.map((t, i) => (
                <span
                  key={t.min}
                  // Odd ticks go when the strip itself is narrow (the lead pane at 1024 px), not when the window is.
                  className={cn("absolute top-0", i % 2 === 1 && ticks.length > 5 && "@max-[420px]:hidden")}
                  style={{ left: `${t.pct}%`, transform: i === 0 ? "none" : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)" }}
                >
                  {t.label}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <div className="relative">
          {/* The "now" line sits behind the lanes: it shows in the gaps between them and under its caption, and each
              track repeats it under its bars, so it never crosses a bar's label. */}
          {showNow && nowIn && sorted.length > 0 ? (
            <div className="pointer-events-none absolute top-0 bottom-0 flex" style={{ left: labelWidth, right: 0 }}>
              <div className="absolute top-[-4px] bottom-[-2px] w-0.5 rounded bg-amber" style={{ left: `calc(${axisFraction(now) * 100}% - 1px)` }}>
                <span className={cn("absolute -bottom-4 text-[12px] font-semibold text-amber-ink tnum whitespace-nowrap", nowLabelPos)}>
                  now {formatMinutes(now, { words: false })}
                </span>
              </div>
            </div>
          ) : null}
          {sorted.length === 0 ? (
            <div className="flex items-center">
              <div style={{ width: labelWidth }} className="shrink-0" />
              <div className="relative flex h-8 flex-1 items-center justify-center rounded-md border border-dashed border-line-strong text-[12px] text-muted">{emptyText}</div>
            </div>
          ) : (
            sorted.map((r) => {
              // One bar for hours that overlap, so a row never needs a second lane (the bars are only 18 px tall and their labels are long).
              const { bars, lanes } = packBars(mergeOverlapping(r.slots));
              const h = lanes * LANE + (lanes - 1) * 3;
              return (
                <div key={r.platform} className="flex items-center py-1">
                  <div
                    style={{ width: labelWidth }}
                    className={cn("shrink-0 truncate pr-3 text-[12px]", r.platform === "nappr" ? "font-semibold text-sky-ink" : "text-ink-2")}
                  >
                    {platformLabel(r.platform)}
                  </div>
                  <div className="relative flex-1 rounded-[4px] bg-paper" style={{ height: h }}>
                    {band ? <span className="strip-band rounded-[2px]" style={bandBox(band)} /> : null}
                    {ticks.map((t) => (
                      <span key={t.min} className="absolute top-0 bottom-0 w-px bg-line" style={{ left: `${t.pct}%` }} />
                    ))}
                    {showNow && nowIn ? <span className="absolute top-0 bottom-0 w-0.5 bg-amber" style={{ left: `calc(${axisFraction(now) * 100}% - 1px)` }} /> : null}
                    {bars.length === 0 ? (
                      <span className="absolute inset-0 flex items-center justify-between px-2 text-[12px] text-muted">
                        Day room, hours not listed
                        {r.price ? <span className="hidden tnum @[28rem]:inline">{r.price}</span> : null}
                      </span>
                    ) : null}
                    {bars.map((b, j) => {
                      const label = formatWindow(b.start, b.end);
                      // A label is drawn only when it fits whole: about 7 px a character plus the bar's padding, on a strip of about 360 px.
                      const fits = b.width >= (label.length * 7 + 16) / 3.6;
                      // The price goes on the row's widest bar: inside it, at the right, when it has room, else just beside it.
                      const widest = bars.reduce((m, x, i) => (x.width > bars[m].width ? i : m), 0) === j;
                      const priceInside = !!r.price && widest && b.width >= 30;
                      const priceBeside = !!r.price && widest && !priceInside;
                      const barTop = b.lane * (LANE + 3);
                      return (
                        <Fragment key={j}>
                        <span
                          className={cn(
                            "absolute flex items-center overflow-hidden rounded-[4px] px-2 text-[12px] font-medium whitespace-nowrap tnum transition-[left,width] duration-200",
                            r.platform === "direct" && "striped",
                            barTextDark(r.platform) ? "text-ink" : "text-white",
                          )}
                          style={{ left: `${b.left}%`, width: `max(${b.width}%, 3px)`, top: barTop, height: LANE, ...barStyle(r.platform) }}
                        >
                          {fits ? <span className={cn(r.platform === "direct" && "rounded bg-white/90 px-1 text-ink")}>{label}</span> : null}
                          {priceInside ? <span className="ml-auto hidden pl-2 font-normal @[28rem]:inline">{r.price}</span> : null}
                        </span>
                        {priceBeside ? (
                          <span
                            className="absolute hidden text-[12px] whitespace-nowrap text-ink-2 tnum @[28rem]:block"
                            style={{ top: barTop, lineHeight: `${LANE}px`, ...(b.left + b.width > 80 ? { right: `calc(${100 - b.left}% + 6px)` } : { left: `calc(${b.left + b.width}% + 6px)` }) }}
                          >
                            {r.price}
                          </span>
                        ) : null}
                        </Fragment>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}

        </div>
        {showNow && nowIn && sorted.length > 0 ? <div className="h-4" /> : null}
      </div>
    </figure>
  );
}
