import { Fragment } from "react";
import { Link } from "react-router-dom";
import type { RadarResponse } from "@shared/api";
import type { PlatformId, ZoneId } from "@shared/types";
import { PLATFORM_ORDER, PLATFORMS, PRIORITY_ZONES, ZONE_ORDER, ZONES } from "@shared/constants";
import { useSession } from "@/api/hooks";
import { EmptyState, Panel, PanelHeader } from "@/components/ui";
import { cn, count, money } from "@/lib/format";
import { PRIORITY_ZONES_VALUE } from "@/lib/filters";
import { NO_HOURS_NOTE, platformLabel } from "@/lib/platform";

/** One quiet line under each platform's name. ResortPass is explained rather than called a room competitor. */
export function platformNote(p: PlatformId): string {
  if (p === "resortpass") return `Competitor: ${NO_HOURS_NOTE}`;
  return PLATFORMS[p].note;
}

/**
 * The overlap column. Only a session allowed to see suppliers may read it as "via an aggregator"; otherwise it is an
 * overlap between two public listings and says so.
 */
export function overlapColumnLabel(showSuppliers: boolean | undefined): string {
  return showSuppliers ? "On Nappr via an aggregator" : "Also on Nappr";
}

export function CoverageTab({ data }: { data: RadarResponse }) {
  const session = useSession();
  const showSuppliers = !!session.data?.showSuppliers;
  const { radar } = data;
  const empty = radar.platforms.every((p) => p.total === 0) && radar.coverage.length === 0;
  if (empty) {
    return (
      <Panel>
        <EmptyState title="No competitor listings captured yet">
          Coverage fills in after the first crawl. See Runs for the schedule.
        </EmptyState>
      </Panel>
    );
  }
  return (
    <div className="space-y-6">
      <PlatformTable data={data} showSuppliers={showSuppliers} />
      <Matrix data={data} />
      <GapLink data={data} />
    </div>
  );
}

export function PlatformTable({ data, showSuppliers }: { data: RadarResponse; showSuppliers: boolean }) {
  const rows = PLATFORM_ORDER.map((p) => data.radar.platforms.find((x) => x.platform === p)).filter((x): x is NonNullable<typeof x> => !!x);
  return (
    <Panel aria-labelledby="plat-h">
      <PanelHeader id="plat-h" title="Sites we checked" meta="How many hotels each site lists, and how many Nappr doesn’t have" />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-[12px] text-muted">
              <th scope="col" className="px-4 py-2 font-medium">Site</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Hotels listed</th>
              <th scope="col" className="w-[34%] px-3 py-2 font-medium">Not on Nappr</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">{overlapColumnLabel(showSuppliers)}</th>
              <th scope="col" className="px-4 py-2 text-right font-medium">Typical “from” price</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => {
              const share = r.total ? r.notOnNappr / r.total : 0;
              const isNappr = r.platform === "nappr";
              return (
                <tr key={r.platform} className={cn(isNappr && "bg-sky-wash/40")}>
                  <th scope="row" className="px-4 py-2.5 text-left">
                    <div className={cn("font-semibold", isNappr ? "text-sky-ink" : "text-ink")}>{platformLabel(r.platform)}</div>
                    <div className="text-[12px] font-normal text-muted">{platformNote(r.platform)}</div>
                  </th>
                  <td className="px-3 py-2.5 text-right font-semibold tnum">{count(r.total)}</td>
                  <td className="px-3 py-2.5">
                    {isNappr ? (
                      <span className="text-muted">—</span>
                    ) : (
                      <div className="flex items-center gap-2.5">
                        <span className="w-9 text-right font-semibold tnum">{count(r.notOnNappr)}</span>
                        <div className="h-2 flex-1 overflow-hidden rounded-[2px] bg-line" aria-hidden>
                          <div className="h-full rounded-[2px] bg-ink" style={{ width: `${share * 100}%` }} />
                        </div>
                        <span className="w-10 text-right text-[12px] text-muted tnum">{Math.round(share * 100)}%</span>
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right tnum">{isNappr ? <span className="text-muted">{count(r.onNapprViaAggregator)} of {count(r.total)}</span> : count(r.onNapprViaAggregator)}</td>
                  <td className="px-4 py-2.5 text-right tnum">{money(r.medianFromPrice)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function Matrix({ data }: { data: RadarResponse }) {
  const cells = data.radar.coverage;
  const zones = ZONE_ORDER.filter((z) => cells.some((c) => c.zone === z && c.listed > 0));
  const platforms = PLATFORM_ORDER.filter((p) => cells.some((c) => c.platform === p));
  const get = (z: ZoneId, p: PlatformId) => cells.find((c) => c.zone === z && c.platform === p);
  const max = Math.max(1, ...cells.filter((c) => c.platform !== "nappr").map((c) => c.notOnNappr));
  if (!zones.length) return null;

  return (
    <Panel aria-labelledby="matrix-h">
      <PanelHeader id="matrix-h" title="Zones by platform" meta="Hotels listed. Darker means more that Nappr doesn’t have." />
      <div className="overflow-x-auto p-4">
        <table className="w-full min-w-[720px] border-separate text-[13px]" style={{ borderSpacing: 2 }}>
          <thead>
            <tr>
              <th scope="col" className="px-2 py-1.5 text-left text-[12px] font-medium text-muted">
                Zone
              </th>
              {platforms.map((p) => (
                <th
                  key={p}
                  scope="col"
                  className={cn("px-2 py-1.5 text-center text-[12px] font-semibold", p === "nappr" ? "text-sky-ink" : "text-ink-2")}
                >
                  {platformLabel(p)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {zones.map((z, i) => (
              <Fragment key={z}>
                {/* The same two groups as the clock and the Leads zone filter. */}
                {i === 0 || ZONES[z].priority !== ZONES[zones[i - 1]].priority ? (
                  <tr>
                    <th scope="rowgroup" colSpan={platforms.length + 1} className="px-2 pt-3 pb-1 text-left text-[12px] font-medium text-muted">
                      {ZONES[z].priority ? "Priority zones" : "Other zones"}
                    </th>
                  </tr>
                ) : null}
              <tr>
                <th scope="row" className="px-2 py-2 text-left font-medium whitespace-nowrap">
                  {ZONES[z].label}
                </th>
                {platforms.map((p) => {
                  const c = get(z, p);
                  const listed = c?.listed ?? 0;
                  const gap = c?.notOnNappr ?? 0;
                  if (p === "nappr") {
                    const napprTip = `Nappr lists ${listed} in ${ZONES[z].label}`;
                    return (
                      <td key={p} className="h-12 rounded-md bg-sky-wash px-2 text-center font-semibold text-sky-ink tnum" data-tip={napprTip} aria-description={napprTip}>
                        {listed || <span className="font-normal text-muted">0</span>}
                      </td>
                    );
                  }
                  // Light single-hue ramp (ink 4% to 38%) so ink text stays at AA contrast on every cell.
                  const t = gap / max;
                  const tip = `${platformLabel(p)} in ${ZONES[z].label}: ${listed} listed, ${gap} not on Nappr`;
                  return (
                    <td
                      key={p}
                      data-tip={tip}
                      aria-description={tip}
                      className="h-12 rounded-md px-2 text-center text-ink tnum"
                      style={{ backgroundColor: listed ? `color-mix(in srgb, var(--color-ink) ${Math.round(4 + t * 34)}%, white)` : "var(--color-paper)" }}
                    >
                      {listed ? (
                        <>
                          <div className="font-semibold leading-none">{listed}</div>
                          {gap ? <div className="mt-1 text-[11px] leading-none font-medium text-ink">{gap} new</div> : null}
                        </>
                      ) : (
                        <span className="text-faint">·</span>
                      )}
                    </td>
                  );
                })}
              </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
        <p className="mt-3 flex items-center gap-2 text-[12px] text-muted">
          <span>Fewer not on Nappr</span>
          <span aria-hidden className="h-2 w-28 rounded-[2px]" style={{ background: "linear-gradient(90deg, color-mix(in srgb, var(--color-ink) 4%, white), color-mix(in srgb, var(--color-ink) 38%, white))" }} />
          <span>More</span>
          <span className="ml-3">“new” means not on Nappr</span>
        </p>
      </div>
    </Panel>
  );
}

/** Where the gap list was: one link to the same hotels in Leads, which already lists them with their reasons. */
export function GapLink({ data }: { data: RadarResponse }) {
  const n = data.radar.gaps.filter((g) => PRIORITY_ZONES.includes(g.zone)).length;
  if (!n) return <p className="text-[13px] text-muted">Every competitor hotel in the priority zones is already on Nappr.</p>;
  return (
    <p className="text-[13px] text-ink-2">
      {count(n)} priority-zone {n === 1 ? "hotel sells" : "hotels sell"} day rooms on a competitor but not on Nappr.{" "}
      <Link to={gapLeadsHref} className="link font-medium">
        See {n === 1 ? "it" : "them"} in Leads
      </Link>
    </p>
  );
}

export const gapLeadsHref = `/leads?segment=net_new&zone=${encodeURIComponent(PRIORITY_ZONES_VALUE)}`;
