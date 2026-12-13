import { Link, useSearchParams } from "react-router-dom";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { RadarResponse } from "@shared/api";
import type { PriceComparison } from "@shared/types";
import { PRICE_FLAG_PCT, ZONES } from "@shared/constants";
import { EmptyState, ExternalLink, Panel, PanelHeader, Segmented } from "@/components/ui";
import { cn, count, pct } from "@/lib/format";
import { platformLabel } from "@/lib/platform";
import { flagView, gapVsNappr, isLikeForLike, priceCounts, priceText, stayText } from "@/lib/prices";

type SortKey = "delta" | "name" | "nappr" | "competitor" | "perhour";
const SORTS: SortKey[] = ["delta", "name", "nappr", "competitor", "perhour"];

export function sortPrices(rows: PriceComparison[], key: SortKey, dir: "asc" | "desc"): PriceComparison[] {
  // null = nothing to rank on (different stay lengths, or no per-hour figure); those rows always sink to the bottom.
  const v = (r: PriceComparison): number | string | null => {
    switch (key) {
      case "name":
        return r.name.toLowerCase();
      case "nappr":
        return r.nappr.price;
      case "competitor":
        return r.competitor.price;
      case "perhour":
        return r.nappr.perHour != null && r.competitor.perHour != null ? r.nappr.perHour - r.competitor.perHour : null;
      default:
        return isLikeForLike(r) ? r.deltaPct : null;
    }
  };
  const m = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = v(a);
    const y = v(b);
    if (x == null || y == null) return x == null && y == null ? a.name.localeCompare(b.name) : x == null ? 1 : -1;
    return (x < y ? -1 : x > y ? 1 : 0) * m || a.name.localeCompare(b.name);
  });
}

/** What the Difference column means; read by the shared hover layer and by screen readers. */
export const DIFFERENCE_TIP = `Measured against Nappr's price, for stays of about the same length. Red: Nappr is ${PRICE_FLAG_PCT}% or more above the competitor. Green: ${PRICE_FLAG_PCT}% or more below. Grey: within ${PRICE_FLAG_PCT}%.`;

export function PricesTab({ data }: { data: RadarResponse }) {
  const [params, setParams] = useSearchParams();
  const sort = (SORTS.find((s) => s === params.get("sort")) ?? "delta") as SortKey;
  const dir = params.get("dir") === "asc" ? "asc" : "desc";
  const all = data.radar.prices;
  const rows = sortPrices(all, sort, dir);
  const like = rows.filter(isLikeForLike);
  const unlike = rows.filter((r) => !isLikeForLike(r));
  const n = priceCounts(all);
  const fromPrices = rows.some((r) => r.nappr.basis === "from_price" || r.competitor.basis === "from_price");

  const update = (patch: Record<string, string | null>) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v == null) n.delete(k);
      else n.set(k, v);
    }
    setParams(n, { replace: true });
  };

  const header = (key: SortKey, label: string, align: "left" | "right" = "right", tip?: string) => {
    const active = sort === key;
    const Icon = active ? (dir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
    return (
      <th scope="col" aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"} className={cn("px-3 py-2 font-medium", align === "right" ? "text-right" : "text-left")}>
        <button
          type="button"
          data-tip={tip}
          aria-description={tip}
          onClick={() => update({ sort: key === "delta" ? null : key, dir: active ? (dir === "asc" ? "desc" : "asc") : key === "name" ? "asc" : "desc" })}
          className={cn("inline-flex items-center gap-1 rounded hover:text-ink", active ? "text-ink" : "text-muted")}
        >
          {label}
          <Icon className="size-3" aria-hidden />
        </button>
      </th>
    );
  };

  if (all.length === 0) {
    return (
      <Panel>
        <EmptyState title="No shared hotels to compare yet">
          Prices are compared for hotels that are on Nappr and on at least one competitor. They appear after a crawl reads both sides.
        </EmptyState>
      </Panel>
    );
  }

  return (
    <Panel aria-labelledby="prices-h">
      <PanelHeader
        id="prices-h"
        title="Nappr against the competition"
        meta={
          n.like
            ? `${count(n.higher)} of ${count(n.like)} comparisons have a competitor cheaper than Nappr${n.notComparable ? `. ${count(n.notComparable)} can’t be compared: different stay length${n.notComparable === 1 ? "" : "s"}` : ""}.`
            : "No comparable stays yet."
        }
      />
      {/* relative: the screen-reader text in each row is absolutely positioned and must scroll with the table, not widen the page. */}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[720px] text-[13px]">
          <caption className="sr-only">Price comparison. Click a column header to sort.</caption>
          <thead>
            <tr className="border-b border-line text-[12px]">
              {header("name", "Hotel", "left")}
              {header("nappr", "Nappr")}
              {header("competitor", "Competitor")}
              {header("delta", "Price comparison", "right", DIFFERENCE_TIP)}
            </tr>
          </thead>
          {like.length ? (
            <tbody className="divide-y divide-line">
              {like.map((r) => (
                <PriceRow key={`${r.hotelId}-${r.competitor.platform}`} r={r} />
              ))}
            </tbody>
          ) : null}
          {unlike.length ? (
            <tbody className="divide-y divide-line">
              <tr>
                <th scope="rowgroup" colSpan={4} className="border-t border-line bg-paper px-3 py-2 text-left text-[13px] font-semibold text-ink">
                  Different stay lengths: not compared
                </th>
              </tr>
              {unlike.map((r) => (
                <PriceRow key={`${r.hotelId}-${r.competitor.platform}`} r={r} />
              ))}
            </tbody>
          ) : null}
        </table>
        {fromPrices ? <p className="px-3 pt-2 pb-3 text-[12px] text-muted">“From” is the lowest price listed, not an exact offer.</p> : null}
      </div>
    </Panel>
  );
}

/** Half the bar is 50%; anything beyond is capped there. */
const BAR_HALF = 48;
const BAR_CAP = 50;

/**
 * A 96 px diverging bar: the centre line is 0, the grey band is the ±5% tolerance, the bar runs right (red) when the
 * competitor is cheaper than Nappr and left (green) when dearer. `gap` is the percentage the text beside it states,
 * positive when the competitor is cheaper. Decorative; that text and the row's screen-reader text carry the facts.
 */
export function DeltaBar({ gap, flag }: { gap: number; flag: PriceComparison["flag"] }) {
  // Whole pixels, so the bar and the band stay crisp.
  const w = Math.round((Math.min(Math.abs(gap), BAR_CAP) / BAR_CAP) * BAR_HALF);
  const tol = Math.round((PRICE_FLAG_PCT / BAR_CAP) * BAR_HALF);
  const coloured = flag === "nappr_higher" || flag === "nappr_lower";
  return (
    <span aria-hidden className="relative inline-block h-3 w-24 shrink-0">
      <span className="absolute inset-y-0 bg-line" style={{ left: BAR_HALF - tol, width: tol * 2 }} />
      {coloured ? (
        <span
          className={cn("absolute top-0.5 bottom-0.5 rounded-[2px]", flag === "nappr_higher" ? "bg-bad" : "bg-good")}
          style={gap >= 0 ? { left: BAR_HALF, width: w } : { left: BAR_HALF - w, width: w }}
        />
      ) : null}
      <span className="absolute inset-y-[-2px] w-px bg-ink-2" style={{ left: BAR_HALF - 1 }} />
    </span>
  );
}

export function PriceRow({ r }: { r: PriceComparison }) {
  const like = isLikeForLike(r);
  const f = flagView(r.flag);
  const gap = gapVsNappr(r);
  return (
    <tr className="hover:bg-hover" data-flag={r.flag === "parity" ? "same_price" : r.flag}>
      <th scope="row" className="px-3 py-2.5 text-left font-normal">
        <Link to={`/leads/${r.hotelId}`} className="text-[14px] font-semibold text-ink hover:underline">
          {r.name}
        </Link>
        <div className="text-[12px] text-muted">{ZONES[r.zone]?.label}</div>
      </th>
      <td className="px-3 py-2.5 text-right">
        <div className="font-semibold text-sky-ink tnum">{priceText(r.nappr)}</div>
        <div className="text-[12px] whitespace-nowrap text-muted tnum">{stayText(r.nappr)}</div>
      </td>
      <td className="px-3 py-2.5 text-right">
        <div className="tnum">
          {r.competitor.url ? <ExternalLink href={r.competitor.url}>{platformLabel(r.competitor.platform)}</ExternalLink> : <span className="text-ink-2">{platformLabel(r.competitor.platform)}</span>}{" "}
          <span className="font-semibold text-ink">{priceText(r.competitor)}</span>
        </div>
        <div className="text-[12px] whitespace-nowrap text-muted tnum">{stayText(r.competitor)}</div>
      </td>
      <td className="px-3 py-2.5 text-right align-top">
        {like ? (
          <span className="inline-flex items-center justify-end gap-2">
            <DeltaBar gap={gap ? (gap.below ? gap.pct : -gap.pct) : 0} flag={r.flag} />
            <span className={cn("w-44 text-right text-[13px] font-semibold tnum whitespace-nowrap", f.deltaClass)}>
              {gap ? (
                <>
                  {pct(gap.pct)} <span className="font-normal">{gap.below ? "cheaper than" : "more than"} Nappr</span>
                </>
              ) : (
                <span className="font-normal">{f.label}</span>
              )}
            </span>
          </span>
        ) : (
          <>
            <span className="inline-block w-12 text-right text-muted" aria-hidden>
              —
            </span>
            <span className="sr-only">{f.label}</span>
          </>
        )}
      </td>
    </tr>
  );
}
