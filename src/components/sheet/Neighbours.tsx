/**
 * Hotels within 800 m that sell hours no site sells for this hotel: each as a two-lane mini strip (the neighbour above,
 * this hotel below, each lane labelled with the hotel's name), aligned with the hotel's strip. The hours only the
 * neighbour sells by the day are drawn solid and taller, the rest light, so the difference reads without colour.
 */
import type { DaySheetNeighbour, HourMask } from "@shared/types";
import { DAY_MASK } from "@shared/hours";
import { cn } from "@/lib/format";
import { hourSegments } from "./SheetStrip";
import { distanceText, hoursText, neighbourMask, shortHotelName } from "./sheetText";

function Lane({ label, full, children }: { label: string; full: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center py-[2px]">
      <div className="ds-col-label shrink-0 truncate pr-3 text-[12px] text-ink-2" title={full}>
        {label}
      </div>
      <div className="ds-bed relative h-3 flex-1">{children}</div>
      <div className="ds-col-end shrink-0" />
    </div>
  );
}

export function NeighbourStrip({ neighbour, hotelSold, hotelName }: { neighbour: DaySheetNeighbour; hotelSold: HourMask; hotelName: string }) {
  const theirs = neighbourMask(neighbour.rows);
  const extra = neighbour.extraHours & DAY_MASK;
  const shared = theirs & ~extra;
  const extraText = hoursText(extra);
  return (
    <li className="ds-avoid-break">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="text-[15px] font-semibold text-ink">{neighbour.name}</h3>
        <span className="text-[13px] text-muted tnum">{distanceText(neighbour.distanceM)}</span>
      </div>
      <p className="mt-0.5 text-[14px] text-ink-2">{neighbour.text}</p>
      <p className="sr-only">
        {neighbour.name} sells {hoursText(theirs) || "no whole hours"}.{extraText ? ` Hours it sells by the day that no site sells for your hotel: ${extraText}.` : ""}
      </p>
      <div aria-hidden className="mt-2">
        <Lane label={shortHotelName(neighbour.name)} full={neighbour.name}>
          {hourSegments(shared).map((s) => (
            <span key={`s${s.fromHour}`} className="ds-n-shared absolute inset-y-[3px] rounded-[2px]" style={{ left: `${s.left}%`, width: `${s.width}%` }} />
          ))}
          {hourSegments(extra).map((s) => (
            <span
              key={`e${s.fromHour}`}
              data-extra={`${s.fromHour}-${s.toHour}`}
              className="ds-n-extra absolute inset-y-0 rounded-[2px]"
              style={{ left: `${s.left}%`, width: `${s.width}%` }}
            />
          ))}
        </Lane>
        <Lane label={shortHotelName(hotelName)} full={hotelName}>
          {hourSegments(hotelSold).map((s) => (
            <span key={s.fromHour} className="ds-n-yours absolute inset-y-[3px] rounded-[2px]" style={{ left: `${s.left}%`, width: `${s.width}%` }} />
          ))}
        </Lane>
      </div>
    </li>
  );
}

export function NeighboursLegend({ className }: { className?: string }) {
  return (
    <p aria-hidden className={cn("flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted", className)}>
      <span className="inline-flex items-center gap-1.5">
        <span className="ds-n-extra inline-block h-3 w-5 rounded-[2px]" /> Hours they sell by the day that no site sells for you
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="ds-n-shared inline-block h-1.5 w-5 rounded-[2px]" /> Hours you both sell
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="ds-n-yours inline-block h-1.5 w-5 rounded-[2px]" /> Your hours
      </span>
    </p>
  );
}
