/**
 * Supplier trace. Nappr's New York hotels by the site that supplies them, Nappr's price beside that
 * supplier's own price for the same stay, and the other sites each hotel sells on. Partner information: Radar shows
 * this tab only when the API sends `supplierTrace` (session.showSuppliers).
 *
 * Wording rule: "above the supplier's own price". Never "parity", "violation" or "undercut".
 */
import { Link, useSearchParams } from "react-router-dom";
import { Network } from "lucide-react";
import type { RadarResponse } from "@shared/api";
import type { CompetitorId, SupplierTrace, SupplierTraceRow } from "@shared/types";
import { ZONES } from "@shared/constants";
import { Badge, EmptyState, ExternalLink, Panel, PanelHeader, Segmented } from "@/components/ui";
import { cn, count, money, pct } from "@/lib/format";
import { barColor, barTextDark, platformLabel } from "@/lib/platform";
import { flagView, stayText } from "@/lib/prices";

export type SupplierFilter = "all" | "above" | "elsewhere";
export const SUPPLIER_FILTERS: SupplierFilter[] = ["all", "above", "elsewhere"];

export function filterSupplierRows(rows: SupplierTraceRow[], f: SupplierFilter): SupplierTraceRow[] {
  if (f === "above") return rows.filter((r) => r.flag === "nappr_higher");
  if (f === "elsewhere") return rows.filter((r) => r.alsoOn.length > 0);
  return rows;
}

/** Above the supplier first (largest gap first), then hotels that sell on the most other sites, then by name. */
export function sortSupplierRows(rows: SupplierTraceRow[]): SupplierTraceRow[] {
  return [...rows].sort((a, b) => {
    const ah = a.flag === "nappr_higher" ? 1 : 0;
    const bh = b.flag === "nappr_higher" ? 1 : 0;
    if (ah !== bh) return bh - ah;
    if (ah && a.deltaPct !== b.deltaPct) return b.deltaPct - a.deltaPct;
    if (a.alsoOn.length !== b.alsoOn.length) return b.alsoOn.length - a.alsoOn.length;
    return a.name.localeCompare(b.name);
  });
}

/** "Of 41 hotels with a like-for-like price, Nappr's public price is above the supplier's own on 12." */
export function supplierHeadline(trace: SupplierTrace, publicSide: boolean): string {
  const whose = publicSide ? "Nappr’s public price" : "Nappr’s price";
  if (trace.comparable === 0) {
    return `None of the ${count(trace.rows.length)} hotels traced to a supplier has a like-for-like price yet, so ${whose} is not compared on any of them.`;
  }
  const hotels = trace.comparable === 1 ? "hotel" : "hotels";
  if (trace.dearer === 0) return `Of ${count(trace.comparable)} ${hotels} with a like-for-like price, ${whose} is above the supplier’s own on none.`;
  return `Of ${count(trace.comparable)} ${hotels} with a like-for-like price, ${whose} is above the supplier’s own on ${count(trace.dearer)}.`;
}

/**
 * Reconciles the headline (like-for-like hotels) with the table (every hotel with a price on both sides) and the share
 * (every Nappr hotel traced to a supplier). All numbers come from the trace.
 */
export function supplierReconcile(trace: SupplierTrace): string {
  const traced = trace.share.reduce((t, s) => t + s.hotels, 0);
  const priced = trace.rows.length;
  const other = priced - trace.comparable;
  const head =
    traced > priced
      ? `${count(traced)} Nappr hotels are traced to a supplier; ${count(priced)} of them show a price on both Nappr and the supplier in this crawl and are listed below.`
      : `${count(priced)} hotels show a price on both Nappr and the supplier in this crawl and are listed below.`;
  const tail =
    trace.comparable === priced
      ? " All of them are like-for-like."
      : ` ${count(trace.comparable)} ${trace.comparable === 1 ? "is" : "are"} like-for-like and counted above; ${count(other)} ${other === 1 ? "is" : "are"} sold in stays of different lengths and not counted.`;
  return head + tail;
}

/** With one supplier a bar at 100% says nothing, so it becomes a sentence. */
export function singleSupplierText(share: SupplierTrace["share"]): string | null {
  const parts = share.filter((s) => s.hotels > 0);
  if (parts.length !== 1) return null;
  return `All ${count(parts[0].hotels)} of Nappr’s traced New York hotels arrive through ${platformLabel(parts[0].supplier)}.`;
}

export type SupplierFlagView = { label: string; tone: "bad" | "good" | "neutral"; deltaClass: string; title?: string };

export function supplierFlagView(flag: SupplierTraceRow["flag"]): SupplierFlagView {
  switch (flag) {
    case "nappr_higher":
      return { label: "Above the supplier’s own price", tone: "bad", deltaClass: "text-bad" };
    case "nappr_lower":
      return { label: "Below the supplier’s own price", tone: "good", deltaClass: "text-good" };
    case "parity":
      return { label: "Within 5%", tone: "neutral", deltaClass: "text-ink-2" };
    default:
      return flagView("not_comparable");
  }
}

export function SuppliersTab({ data }: { data: RadarResponse }) {
  const [params, setParams] = useSearchParams();
  const trace = data.supplierTrace;
  const filter: SupplierFilter = SUPPLIER_FILTERS.find((f) => f === params.get("show")) ?? "all";
  const publicSide = data.radar.inventoryMode !== "private";

  if (!trace || trace.rows.length === 0) {
    return (
      <Panel>
        <EmptyState icon={<Network className="size-5" />} title="No Nappr hotels traced to a supplier yet">
          A hotel appears here once a crawl has read it on Nappr and on the site that supplies it. See Runs for the schedule.
        </EmptyState>
      </Panel>
    );
  }

  const all = trace.rows;
  const rows = sortSupplierRows(filterSupplierRows(all, filter));
  const n = {
    all: all.length,
    above: all.filter((r) => r.flag === "nappr_higher").length,
    elsewhere: all.filter((r) => r.alsoOn.length > 0).length,
  };
  const setFilter = (v: SupplierFilter) => {
    const next = new URLSearchParams(params);
    if (v === "all") next.delete("show");
    else next.set("show", v);
    setParams(next, { replace: true });
  };

  return (
    <div className="space-y-6">
      <Panel aria-labelledby="sup-h">
        <div className="px-4 pt-4 pb-3">
          <h2 id="sup-h" className="font-display text-[19px] leading-snug text-ink">
            {supplierHeadline(trace, publicSide)}
          </h2>
          <p className="mt-1.5 max-w-[80ch] text-[13px] text-ink-2 tnum">{supplierReconcile(trace)}</p>
          <p className="mt-1 text-[12px] text-muted">Check your supplier agreement before approaching these hotels directly.</p>
        </div>
        <ShareBar share={trace.share} />
      </Panel>

      <Panel aria-labelledby="sup-t">
        <PanelHeader
          id="sup-t"
          title="Hotel by hotel"
          meta={`${count(rows.length)} of ${count(all.length)} hotels`}
          actions={
            <Segmented
              label="Show"
              size="sm"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All", count: n.all },
                { value: "above", label: "Nappr above supplier", count: n.above },
                { value: "elsewhere", label: "Also sells elsewhere", count: n.elsewhere },
              ]}
            />
          }
        />
        {rows.length === 0 ? (
          filter === "above" ? (
            <EmptyState compact title="Nappr is not above any supplier’s own price">
              No like-for-like stay has Nappr’s price above the price its supplier shows for the same stay.
            </EmptyState>
          ) : (
            <EmptyState compact title="No hotel sells on another site">
              Every traced hotel is sold only by Nappr and its supplier.
            </EmptyState>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="sup-table w-full min-w-[960px] text-[13px]">
              <caption className="sr-only">Nappr’s price beside the supplier’s own price for each hotel, and the other sites the hotel sells on.</caption>
              <thead>
                <tr className="border-b border-line text-left text-[12px] text-muted">
                  <th scope="col" className="px-4 py-2 font-medium">Hotel</th>
                  <th scope="col" className="px-3 py-2 font-medium">Supplier</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Nappr</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Supplier’s own</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Difference</th>
                  <th scope="col" className="px-4 py-2 font-medium">Also sells on</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <SupplierRow key={r.hotelId} r={r} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-line px-4 py-2.5 text-[12px] text-muted">
          Difference = (Nappr − supplier) ÷ supplier, shown only when both are one stay of about the same length. Rows marked “Different stay lengths” are shown side by
          side and never counted. Prices are what each site shows any visitor{publicSide ? "; Nappr’s side is its public New York page" : ""}.
        </p>
      </Panel>
    </div>
  );
}

export function ShareBar({ share }: { share: SupplierTrace["share"] }) {
  const parts = [...share].filter((s) => s.hotels > 0).sort((a, b) => b.hotels - a.hotels);
  const total = parts.reduce((t, s) => t + s.hotels, 0);
  if (!total) return null;
  const single = singleSupplierText(share);
  if (single) return <p className="border-t border-line px-4 py-3 text-[13px] text-ink-2 tnum">{single}</p>;
  const summary = parts.map((s) => `${platformLabel(s.supplier)} ${s.hotels} (${Math.round(s.pct)}%)`).join(", ");
  return (
    <div className="border-t border-line px-4 py-3">
      <div className="mb-2 text-[12px] text-muted tnum">Nappr’s {count(total)} New York hotels by the site that supplies them</div>
      <div role="img" aria-label={`Nappr’s New York hotels by supplier: ${summary}`} className="flex h-7 w-full gap-[2px] overflow-hidden rounded-md">
        {parts.map((s) => {
          const w = (s.hotels / total) * 100;
          return (
            <div
              key={s.supplier}
              data-tip={`${platformLabel(s.supplier)}: ${s.hotels} hotels, ${Math.round(s.pct)}%`}
              className={cn("flex min-w-[3px] items-center overflow-hidden px-2 text-[12px] font-semibold whitespace-nowrap tnum", barTextDark(s.supplier) ? "text-ink" : "text-white")}
              style={{ width: `${w}%`, backgroundColor: barColor(s.supplier) }}
            >
              {w >= 14 ? `${platformLabel(s.supplier)} ${s.hotels}` : null}
            </div>
          );
        })}
      </div>
      <ul aria-hidden className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-2 tnum">
        {parts.map((s) => (
          <li key={s.supplier} className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[2px]" style={{ backgroundColor: barColor(s.supplier) }} />
            {platformLabel(s.supplier)} <span className="font-semibold text-ink">{s.hotels}</span>
            <span className="text-muted">{Math.round(s.pct)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AlsoOnChips({ platforms }: { platforms: CompetitorId[] }) {
  if (!platforms.length) return <span className="text-[12px] text-muted">Only this supplier</span>;
  return (
    <ul className="flex flex-wrap gap-1" aria-label={`Also sells on ${platforms.map(platformLabel).join(", ")}`}>
      {platforms.map((p) => (
        <li key={p}>
          <span
            className="inline-flex h-[22px] items-center rounded-md bg-ink px-1.5 text-[12px] font-medium whitespace-nowrap text-white"
          >
            {platformLabel(p)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function SupplierRow({ r }: { r: SupplierTraceRow }) {
  const like = r.flag !== "not_comparable";
  const f = supplierFlagView(r.flag);
  const supplier = platformLabel(r.supplier);
  return (
    <tr className="hover:bg-hover" data-flag={r.flag}>
      <th scope="row" className="px-4 py-2.5 text-left font-medium">
        <Link to={`/leads/${r.hotelId}`} className="hover:underline">
          {r.name}
        </Link>
        <div className="text-[12px] font-normal text-muted">{ZONES[r.zone]?.label}</div>
      </th>
      <td data-label="Supplier" className="px-3 py-2.5 whitespace-nowrap text-ink-2">
        {supplier}
      </td>
      <td data-label="Nappr" className="px-3 py-2.5 text-right">
        <div className="font-semibold text-sky-ink tnum">{money(r.nappr.price)}</div>
        <div className="text-[12px] text-muted tnum">{stayText(r.nappr)}</div>
      </td>
      <td data-label="Supplier’s own" className="px-3 py-2.5 text-right">
        <div className="font-semibold tnum">
          {r.supplierPrice.url ? <ExternalLink href={r.supplierPrice.url} tip={`Open on ${supplier}`}>{money(r.supplierPrice.price)}</ExternalLink> : money(r.supplierPrice.price)}
        </div>
        <div className="text-[12px] text-muted tnum">{stayText(r.supplierPrice)}</div>
      </td>
      <td data-label="Difference" className="px-3 py-2.5 text-right">
        <div className={cn("font-semibold tnum", f.deltaClass)}>{like ? pct(r.deltaPct, { sign: true }) : "—"}</div>
        <div className="mt-0.5">
          <Badge tone={f.tone} tip={f.title}>
            {f.label}
          </Badge>
        </div>
      </td>
      <td data-label="Also sells on" className="px-4 py-2.5">
        <AlsoOnChips platforms={r.alsoOn} />
      </td>
    </tr>
  );
}
