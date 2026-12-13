import { lazy, Suspense } from "react";
import { Link, useSearchParams } from "react-router-dom";
import * as Tabs from "@radix-ui/react-tabs";
import { useClock, useRadar } from "@/api/hooks";
import { Block, BlockHeader, ErrorState, PageHeader, Panel, Skeleton, SkeletonRows } from "@/components/ui";
import { MarketClock, MarketClockError, MarketClockSkeleton } from "@/components/clock/MarketClock";
import { CoverageTab } from "@/components/radar/Coverage";
import { PricesTab } from "@/components/radar/Prices";
import { SlotsTab } from "@/components/radar/Slots";
import { SuppliersTab } from "@/components/radar/Suppliers";
import { BRUSH_PARAM, brushQuery, useHourBrush } from "@/lib/brush";
import { cn } from "@/lib/format";
import { formatLocalDate, formatWhenNY } from "@/lib/time";

const MapTab = lazy(() => import("@/components/radar/MapTab"));
/** Starts the map chunk (about 300 KB) loading on hover or focus of its tab, before the click. */
const preloadMap = () => void import("@/components/radar/MapTab");

const BASE_TABS = [
  { id: "clock", label: "Clock" },
  { id: "hours", label: "Hours" },
  { id: "prices", label: "Prices" },
  { id: "coverage", label: "Coverage" },
  { id: "map", label: "Map" },
] as const;
type TabId = (typeof BASE_TABS)[number]["id"] | "suppliers";
const DEFAULT_TAB: TabId = "clock";

export default function Radar() {
  const [params, setParams] = useSearchParams();
  const { data, isLoading, isError, error, refetch } = useRadar();
  const tabs: { id: TabId; label: string }[] = [...BASE_TABS, ...(data?.supplierTrace ? [{ id: "suppliers" as const, label: "Suppliers" }] : [])];
  // The tab is "hours"; old links used "slots". Both open it.
  const raw = params.get("tab") === "slots" ? "hours" : params.get("tab");
  // A deep link to Suppliers waits for the data rather than falling back while it loads.
  const tab: TabId = (tabs.find((t) => t.id === raw)?.id ?? (raw === "suppliers" && isLoading ? "suppliers" : DEFAULT_TAB)) as TabId;

  const setTab = (t: string) => {
    // A tab change drops the previous tab's own params (flags, filters) but keeps the hour brush.
    const next = new URLSearchParams();
    if (t !== DEFAULT_TAB) next.set("tab", t);
    const hours = params.get(BRUSH_PARAM);
    if (hours) next.set(BRUSH_PARAM, hours);
    setParams(next);
  };

  const radarBody = (children: React.ReactNode) =>
    isLoading ? (
      <div className="space-y-4">
        <Skeleton className="h-28" />
        <Panel>
          <SkeletonRows rows={8} />
        </Panel>
      </div>
    ) : isError ? (
      <Panel>
        <ErrorState error={error} onRetry={() => refetch()} />
      </Panel>
    ) : data ? (
      children
    ) : null;

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8 md:py-8">
      <PageHeader title="Radar" />
      <Tabs.Root value={tab} onValueChange={setTab} activationMode="manual">
        <Tabs.List aria-label="Radar views" className="mb-5 flex gap-1 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-line)] [scrollbar-width:none]">
          {tabs.map((t) => (
            <Tabs.Trigger
              key={t.id}
              value={t.id}
              className={cn(
                "relative h-10 shrink-0 border-b-2 px-3 text-[14px] font-medium transition-colors",
                "border-transparent text-muted hover:text-ink data-[state=active]:border-sky data-[state=active]:text-ink",
                "focus-visible:rounded-md focus-visible:outline-offset-[-4px]",
              )}
              {...(t.id === "map" ? { onPointerEnter: preloadMap, onFocus: preloadMap } : {})}
            >
              {t.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>

        <Tabs.Content value="clock" className="rounded-[10px] focus-visible:outline-offset-4">
          <ClockTab />
        </Tabs.Content>
        <Tabs.Content value="hours" className="rounded-[10px] focus-visible:outline-offset-4">
          {radarBody(data ? <SlotsTab data={data} /> : null)}
        </Tabs.Content>
        <Tabs.Content value="prices" className="rounded-[10px] focus-visible:outline-offset-4">
          {radarBody(data ? <PricesTab data={data} /> : null)}
        </Tabs.Content>
        <Tabs.Content value="coverage" className="rounded-[10px] focus-visible:outline-offset-4">
          {radarBody(data ? <CoverageTab data={data} /> : null)}
        </Tabs.Content>
        <Tabs.Content value="map" className="rounded-[10px] focus-visible:outline-offset-4">
          {tab === "map"
            ? radarBody(
                data ? (
                  <Suspense fallback={<Skeleton className="h-[min(640px,70vh)]" />}>
                    <MapTab data={data} />
                  </Suspense>
                ) : null,
              )
            : null}
        </Tabs.Content>
        {tab === "suppliers" ? (
          <Tabs.Content value="suppliers" className="rounded-[10px] focus-visible:outline-offset-4">
            {radarBody(data ? <SuppliersTab data={data} /> : null)}
          </Tabs.Content>
        ) : null}
      </Tabs.Root>
    </div>
  );
}

/** The full clock: the city and every zone. A row's label opens Leads for that zone and the brushed hours. */
function ClockTab() {
  const q = useClock();
  const brush = useHourBrush();
  const clock = q.data?.clock;
  return (
    <Block aria-labelledby="clock-h" rule={false}>
      <BlockHeader
        id="clock-h"
        title="Day rooms for sale, by hour"
        meta={
          q.data
            ? q.data.freshness.source === "seed"
              ? `Data last pulled ${formatLocalDate(q.data.freshness.snapshotDate)}`
              : `Data last pulled ${formatWhenNY(q.data.freshness.capturedAt)}`
            : undefined
        }
        actions={
          <Link to={`/leads${brushQuery(brush.range)}`} className="link text-[13px]">
            {brush.range ? "Leads that would fill these hours" : "All leads"}
          </Link>
        }
      />
      {q.isLoading ? (
        <MarketClockSkeleton zoneRows={8} />
      ) : q.isError || !clock ? (
        <MarketClockError onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : (
        <MarketClock clock={clock} zones="all" rowHref={(row, b) => `/leads${brushQuery(b, { zone: row.zone === "all" ? undefined : row.zone })}`} />
      )}
    </Block>
  );
}
