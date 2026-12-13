import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, Download, Reply, Search, X } from "lucide-react";
import type { LeadsResponse } from "@shared/api";
import type { Segment, ZoneId } from "@shared/types";
import { SEGMENT_HINT, ZONES } from "@shared/constants";
import { exportCsvUrl } from "@/api/client";
import { useQueryClient } from "@tanstack/react-query";
import { prefetchLead, useDaySheet, useLead, useLeads, useSession, useSummary } from "@/api/hooks";
import { LeadDetailPane } from "@/components/LeadDetailPane";
import { LeadRowItem, LeadRowSkeletons } from "@/components/LeadRowItem";
import type { OutreachActions } from "@/components/OutreachEditor";
import { Button, buttonClass, EmptyState, ErrorState, GroupedOptions, Kbd, Skeleton } from "@/components/ui";
import { useIsDemo } from "@/components/DemoNotice";
import { BrushChip } from "@/components/clock/MarketClock";
import { brushLabel } from "@/lib/brush";
import {
  activeFilterCount,
  defaultLeadId,
  hoursFilterRange,
  parseFilters,
  PRIORITY_ZONES_VALUE,
  segmentTabs,
  STATUS_LABEL,
  STATUSES,
  TIERS,
  writeFilters,
  zoneChoices,
  type LeadFilters,
} from "@/lib/filters";
import { cn, count } from "@/lib/format";
import { hasModifier, isTypingTarget } from "@/lib/keys";
import { getPrefs, usePrefs } from "@/lib/prefs";

// List and detail sit side by side from xl: at lg the detail column is too narrow to read (issue #26).
const DESKTOP = "(min-width: 1280px)";
/** How long the pointer rests on a row before its lead is prefetched. */
const HOVER_INTENT_MS = 120;

/** The lead id of the row an event target sits in, if any. */
function rowIdOf(target: EventTarget | null): string | null {
  return (target as Element | null)?.closest?.("[data-lead-id]")?.getAttribute("data-lead-id") ?? null;
}

function useIsDesktop() {
  const [d, setD] = useState(() => typeof window !== "undefined" && window.matchMedia(DESKTOP).matches);
  useEffect(() => {
    const m = window.matchMedia(DESKTOP);
    const f = () => setD(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return d;
}

export default function Leads() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  // The default zone (Settings, Preferences) applies once, on arriving here with no filters in the address at all: the
  // list asks for it from the first render, and the effect below writes it into the address without a history entry.
  // A link that already filters (a count on Today, hours from the clock) is left alone, so the list matches the number
  // the link showed. Once the address has a zone it is the user's: "Zone: all" stays all for the rest of the visit.
  const arrivalZone = useRef<string | null | undefined>(undefined);
  if (arrivalZone.current === undefined) arrivalZone.current = params.size === 0 ? getPrefs().defaultZone : null;
  const pendingZone = arrivalZone.current && !params.has("zone") ? arrivalZone.current : null;
  const effective = useMemo(() => {
    if (!pendingZone) return params;
    const next = new URLSearchParams(params);
    next.set("zone", pendingZone);
    return next;
  }, [params, pendingZone]);
  const filters = useMemo(() => parseFilters(effective), [effective]);
  const band = useMemo(() => hoursFilterRange(filters), [filters]);
  const leads = useLeads(filters);
  // Same list without the segment filter, for the segment tab counts (one cached request when no segment is set).
  const bySegment = useLeads({ ...filters, segment: undefined });
  const detail = useLead(id);
  // Start the day sheet with the lead, not after the pane mounts (same key as the pane's own call, so one request).
  useDaySheet(id);
  const qc = useQueryClient();
  const isDesktop = useIsDesktop();
  const actions = useRef<OutreachActions>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const search = effective.toString() ? `?${effective.toString()}` : "";
  const shortcuts = usePrefs().shortcuts;

  useEffect(() => {
    if (!arrivalZone.current) return;
    if (params.has("zone")) {
      arrivalZone.current = null;
      return;
    }
    navigate(`/leads${id ? `/${id}` : ""}${search}`, { replace: true });
  }, [params, id, search, navigate]);

  const repliedOnly = params.get("replied") === "1";
  const allRows = leads.data?.leads ?? [];
  // "Replied" filters on the client: replies are known only to signed-in sessions, and the list already has them.
  const rows = useMemo(() => (repliedOnly ? allRows.filter((r) => r.repliedHours) : allRows), [repliedOnly, allRows]);
  const replyCount = allRows.filter((r) => r.repliedHours).length;
  const setRepliedOnly = (on: boolean) => {
    const next = new URLSearchParams(params);
    if (on) next.set("replied", "1");
    else next.delete("replied");
    const qs = next.toString();
    navigate(`/leads${id ? `/${id}` : ""}${qs ? `?${qs}` : ""}`, { replace: true });
  };
  const index = id ? rows.findIndex((r) => r.id === id) : -1;

  // Desktop opens a lead so the right pane is never blank: the top one not yet on Nappr.
  useEffect(() => {
    const first = defaultLeadId(rows);
    if (!id && isDesktop && first && !leads.isPlaceholderData) {
      navigate(`/leads/${first}${search}`, { replace: true });
    }
  }, [id, isDesktop, rows, leads.isPlaceholderData, navigate, search]);

  const go = useCallback(
    (delta: number) => {
      if (!rows.length) return;
      const next = index === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, index + delta));
      const target = rows[next];
      if (!target || target.id === id) return;
      navigate(`/leads/${target.id}${search}`, { replace: true });
      document.querySelector(`#leads-list [data-lead-id="${CSS.escape(target.id)}"]`)?.scrollIntoView({ block: "nearest" });
    },
    [rows, index, id, navigate, search],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!getPrefs().shortcuts) return;
      if (isTypingTarget(e.target) || hasModifier(e) || document.querySelector("[role=dialog]")) return;
      // An open menu or listbox (the Export menu) owns its keys: no approve or skip behind it.
      if ((e.target as Element | null)?.closest?.("[role=menu],[role=listbox]")) return;
      switch (e.key) {
        case "j":
          e.preventDefault();
          go(1);
          break;
        case "k":
          e.preventDefault();
          go(-1);
          break;
        case "/":
          e.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
          break;
        case "a":
          if (id) {
            e.preventDefault();
            actions.current?.approve();
          }
          break;
        case "s":
          if (id) {
            e.preventDefault();
            actions.current?.skip();
          }
          break;
        case "e":
          if (id) {
            e.preventDefault();
            actions.current?.edit();
          }
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, id]);

  // Once the open lead has loaded, fetch the next one so j lands on a ready pane.
  const nextId = index >= 0 ? rows[index + 1]?.id : undefined;
  const detailReady = detail.isSuccess;
  useEffect(() => {
    if (detailReady && nextId) prefetchLead(qc, nextId);
  }, [detailReady, nextId, qc]);

  // Delegated handlers for the whole list (pointer and focus), so rows need no per-row callbacks. Focus prefetches at
  // once; the pointer only after resting on a row for HOVER_INTENT_MS, so sweeping across the list fetches nothing.
  const lastPrefetch = useRef<string | null>(null);
  const prefetchRow = useCallback(
    (leadId: string | null) => {
      if (!leadId || leadId === lastPrefetch.current) return;
      lastPrefetch.current = leadId;
      prefetchLead(qc, leadId);
    },
    [qc],
  );
  const prefetchFromFocus = useCallback((e: React.FocusEvent) => prefetchRow(rowIdOf(e.target)), [prefetchRow]);
  const hover = useRef<{ id: string | null; timer?: number }>({ id: null });
  const cancelHover = () => {
    window.clearTimeout(hover.current.timer);
    hover.current = { id: null };
  };
  useEffect(() => () => window.clearTimeout(hover.current.timer), []);
  const onRowPointerOver = (e: React.PointerEvent) => {
    const leadId = rowIdOf(e.target);
    if (leadId === hover.current.id) return; // still on the same row, between its own elements
    cancelHover();
    if (leadId) hover.current = { id: leadId, timer: window.setTimeout(() => prefetchRow(leadId), HOVER_INTENT_MS) };
  };
  const onRowPointerOut = (e: React.PointerEvent) => {
    // Leaving the row (for another row, the gaps or outside the list) cancels; moving inside it does not.
    if (rowIdOf(e.relatedTarget) !== hover.current.id) cancelHover();
  };

  const setFilters = (f: LeadFilters) => {
    const next = writeFilters(params, f);
    // Clearing every filter also clears the client-side "Replied" one.
    if (activeFilterCount(f) === 0) next.delete("replied");
    const qs = next.toString();
    // Filtering keeps the open lead open, so a filter change never yanks the detail pane away.
    navigate(`/leads${id ? `/${id}` : ""}${qs ? `?${qs}` : ""}`, { replace: true });
  };

  // The rows that replace the skeleton fade in one after another; once that has played, rows that come and go with a
  // filter or a search simply appear.
  const [revealRows, setRevealRows] = useState(false);
  useEffect(() => {
    if (leads.isLoading) setRevealRows(true);
    else if (revealRows) {
      const t = window.setTimeout(() => setRevealRows(false), 700);
      return () => window.clearTimeout(t);
    }
  }, [leads.isLoading, revealRows]);

  const showList = isDesktop || !id;
  const showDetail = isDesktop || !!id;

  return (
    <div className="xl:grid xl:h-dvh xl:grid-cols-[minmax(380px,460px)_minmax(0,1fr)] xl:grid-rows-[minmax(0,1fr)]">
      {showList ? (
        <section aria-label="Leads" className="flex min-h-0 flex-col border-line bg-surface xl:border-r">
          <FilterBar
            filters={filters}
            setFilters={setFilters}
            data={leads.data}
            segmentRows={bySegment.data?.leads}
            countsLoading={bySegment.isLoading}
            searchRef={searchRef}
            params={params}
            setParams={setParams}
            replied={replyCount > 0 || repliedOnly ? { on: repliedOnly, count: replyCount, set: setRepliedOnly } : undefined}
          />
          <div
            id="leads-list"
            className="relative min-h-0 flex-1 overflow-y-auto lg:scroll-pb-24 lg:pb-24"
            aria-busy={leads.isFetching}
            onPointerOver={onRowPointerOver}
            onPointerOut={onRowPointerOut}
            onFocus={prefetchFromFocus}
          >
            {leads.isLoading ? (
              <LeadRowSkeletons rows={9} />
            ) : leads.isError ? (
              <ErrorState className="px-4" error={leads.error} onRetry={() => leads.refetch()} />
            ) : rows.length === 0 ? (
              repliedOnly && allRows.length > 0 ? (
                <EmptyState
                  className="px-4"
                  title="No replies among these leads"
                  action={
                    <Button onClick={() => setRepliedOnly(false)}>
                      <X className="size-4" aria-hidden /> Show every lead
                    </Button>
                  }
                >
                  Replies arrive when a hotel answers its day sheet with the hours it would open.
                </EmptyState>
              ) : band && activeFilterCount(filters) === 1 ? (
                <EmptyState
                  className="px-4"
                  title={`No hotel would fill ${brushLabel(band)}`}
                  action={
                    <Button onClick={() => setFilters({ ...filters, hours: undefined })}>
                      <X className="size-4" aria-hidden /> Clear the hours
                    </Button>
                  }
                >
                  Every hotel the market sells in those hours is already sold by Nappr in the same hours.
                </EmptyState>
              ) : activeFilterCount(filters) ? (
                <EmptyState
                  className="px-4"
                  title="No leads match these filters"
                  action={
                    <Button onClick={() => setFilters({})}>
                      <X className="size-4" aria-hidden /> Clear filters
                    </Button>
                  }
                >
                  {leads.data?.total === 0 ? null : "Loosen a filter or clear them all."}
                </EmptyState>
              ) : (
                <NoLeadsYet />
              )
            ) : (
              <ol className={cn("divide-y divide-line transition-opacity", leads.isPlaceholderData && "opacity-60")}>
                {rows.map((r, i) => (
                  // In the split view (1280 px and up) off-screen rows skip layout and paint. 96 px is a typical row: py-3
                  // (24), the name line (20), the meta line (2 + 18), then the row of 24 px badges after an 8 px gap (a
                  // reply adds a line). Below 1280 px the list is a page of its own that Back returns to by restoring the
                  // window's scroll position, and the list is mounted afresh, so every row above the reader would count
                  // as 96 px until painted: a few pixels a row put the tapped row about 180 px off (#22). There every
                  // row is laid out.
                  // From sm to lg the phone header (101 px) and the sticky filter bar (about 211 px: pt-4 16 + title 33 +
                  // tabs 51 + search 36 + chips 32 + three 10 px gaps + pb-3 12 + border 1; a second row of chips adds 38)
                  // stay on top, so a row reached with Tab or j/k stops 352 px down instead of under them. The bar is only
                  // sticky from 640 px wide and 640 px tall (its own condition below); on a phone, or shorter, the row's own
                  // scroll-mt-28 clears the header.
                  <li
                    key={r.id}
                    className={cn("xl:[content-visibility:auto] xl:[contain-intrinsic-size:auto_96px] sm:max-lg:[@media(min-height:640px)]:[&>a]:scroll-mt-[352px]", revealRows && "reveal")}
                    style={revealRows ? ({ "--i": Math.min(i, 8) } as React.CSSProperties) : undefined}
                  >
                    <LeadRowItem
                      row={r}
                      to={`/leads/${r.id}${search}`}
                      selected={r.id === id}
                    />
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
      ) : null}

      {showDetail ? (
        // White like the list beside it; at xl the list's right border is the only divider. Below lg the lead is a page
        // of its own: it fills the screen under the 101 px header and reaches down over main's badge clearance (the
        // negative margin), keeping that clearance as its own padding, so no grey shows under a short lead.
        <section
          aria-label="Lead detail"
          className="relative min-h-0 overflow-y-auto bg-surface lg:scroll-pb-24 lg:pb-24 max-lg:mb-[calc(-96px-env(safe-area-inset-bottom))] max-lg:min-h-[calc(100dvh-101px)] max-lg:pb-[calc(96px+env(safe-area-inset-bottom))]"
        >
          {!id ? (
            leads.isLoading ? (
              <DetailSkeleton />
            ) : (
              <EmptyState className="px-4 md:px-6" title="Pick a lead">
                Choose a hotel on the left{shortcuts ? <>, or press <Kbd>j</Kbd> to start at the top</> : null}.
              </EmptyState>
            )
          ) : detail.isLoading ? (
            <DetailSkeleton />
          ) : detail.isError ? (
            <ErrorState
              className="px-4 md:px-6"
              error={detail.error}
              title={(detail.error as { status?: number })?.status === 404 ? "This lead isn’t in the current list" : undefined}
              onRetry={() => detail.refetch()}
            />
          ) : detail.data ? (
            <LeadDetailPane key={id} ref={actions} detail={detail.data} backTo={`/leads${search}`} hours={allRows.find((r) => r.id === id)?.hours} />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/**
 * Where leads will come from: the next scheduled crawl, or, while the daily crawl is paused, a crawl run by hand. Only a
 * member can start one (Runs shows guests no run button), so a guest is not told to.
 */
export function noLeadsText(dailyPaused: boolean | undefined, canRun = true): string {
  if (!dailyPaused) return "Leads appear once a crawl has found and scored hotels. Check Runs for the next scheduled crawl.";
  return canRun
    ? "Leads appear once a crawl has found and scored hotels. The daily crawl is paused, so start one from Runs."
    : "Leads appear once a crawl has found and scored hotels. The daily crawl is paused, so none runs on a schedule.";
}

function NoLeadsYet() {
  const summary = useSummary();
  const session = useSession();
  return (
    <EmptyState className="px-4" title="No leads yet">
      {noLeadsText(summary.data?.dailyPaused, session.data?.signedIn !== false)}
    </EmptyState>
  );
}

function DetailSkeleton() {
  return (
    // The same column and rhythm as the lead (LeadDetailPane's article): the header, then each section as a rule, a
    // heading and the shape of what it holds (chips and the hour strip, the score and its ledger, a contact).
    <div className="mx-auto max-w-[880px] space-y-7 px-4 py-5 md:px-6 md:py-6" role="status" aria-label="Loading lead">
      <div className="space-y-3">
        <Skeleton className="h-3 w-56" />
        <Skeleton className="h-9 w-3/5" />
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="h-4 w-1/2" />
      </div>
      <div className="border-t border-line-strong pt-5">
        <Skeleton className="mb-4 h-5 w-64 max-w-full" />
        <div className="space-y-5">
          <div className="flex gap-2">
            <Skeleton className="h-8 w-32" />
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-32" />
          </div>
          <div className="space-y-3">
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-full" />
          </div>
        </div>
      </div>
      <div className="border-t border-line-strong pt-5">
        <Skeleton className="mb-4 h-5 w-44 max-w-full" />
        <div className="flex items-end gap-3">
          <Skeleton className="h-11 w-16" />
          <Skeleton className="h-4 w-20" />
        </div>
        <Skeleton className="mt-3 h-2 w-full" />
        <div className="mt-5 space-y-3">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      </div>
      <div className="border-t border-line-strong pt-5">
        <Skeleton className="mb-4 h-5 w-40 max-w-full" />
        <div className="space-y-3">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
    </div>
  );
}

function FilterSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | undefined;
  options: { value: T; label: string; group?: string }[];
  onChange: (v: T | undefined) => void;
}) {
  return (
    <label className="relative inline-flex">
      <span className="sr-only">{label}</span>
      <select
        value={value ?? ""}
        onChange={(e) => onChange((e.target.value || undefined) as T | undefined)}
        className={cn(
          "h-8 appearance-none rounded-lg border pr-7 pl-3 text-[13px] font-medium transition-colors max-md:h-11 max-md:text-[16px]",
          value ? "border-ink-2 bg-surface text-ink" : "border-field bg-surface text-ink-2 hover:border-muted",
        )}
      >
        <option value="">{label}: all</option>
        <GroupedOptions options={options} />
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
    </label>
  );
}

function FilterBar({
  filters,
  setFilters,
  data,
  segmentRows,
  countsLoading,
  searchRef,
  replied,
}: {
  filters: LeadFilters;
  setFilters: (f: LeadFilters) => void;
  data?: LeadsResponse;
  segmentRows?: { segment: Segment }[];
  /** The list, and the segment counts above it, are still on their way: show placeholders where figures will be. */
  countsLoading?: boolean;
  searchRef: React.RefObject<HTMLInputElement | null>;
  params: URLSearchParams;
  setParams: ReturnType<typeof useSearchParams>[1];
  /** The client-side "Replied" chip, offered only when some lead has a reply. */
  replied?: { on: boolean; count: number; set: (on: boolean) => void };
}) {
  const [q, setQ] = useState(filters.q ?? "");
  const timer = useRef<number | null>(null);
  useEffect(() => setQ(filters.q ?? ""), [filters.q]);
  // Leaving within the debounce must not navigate back to the list afterwards.
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const onQ = (v: string) => {
    setQ(v);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setFilters({ ...filters, q: v.trim() || undefined }), 250);
  };

  const f = data?.facets;
  const n = activeFilterCount(filters);
  const band = hoursFilterRange(filters);
  const demo = useIsDemo();
  const shortcuts = usePrefs().shortcuts;

  return (
    // Sticky only where it leaves room for the list: on a 375 by 667 phone the header and this bar would take 312 px,
    // close to half the screen, so there it scrolls away with the page and the header alone stays.
    <div className="top-[101px] z-10 space-y-3 border-b border-line bg-surface px-4 pt-4 pb-3 lg:sticky lg:top-0 sm:[@media(min-height:640px)]:sticky">
      <div className="flex items-baseline gap-2">
        <h1 className="font-display text-[28px] leading-tight">Leads</h1>
        {/* Not shown, but still announced when a filter changes the number of results. */}
        <span className="sr-only" aria-live="polite">
          {data ? `${n ? `${count(data.leads.length)} of ${count(data.total)}` : count(data.total)} leads` : ""}
        </span>
        <div className="ml-auto self-center">
          <ExportMenu />
        </div>
      </div>
      {band ? (
        <p className="-mt-1 text-[13px] leading-snug text-ink-2">
          <span className="font-semibold text-ink">Hotels that would fill {brushLabel(band)}</span>: the market sells a room in at least one of those hours and{" "}
          {demo ? "Nappr’s public page does not show it" : "Nappr does not sell it"} that hour.
        </p>
      ) : null}
      <SegmentTabs value={filters.segment} rows={segmentRows} loading={countsLoading} onChange={(segment) => setFilters({ ...filters, segment })} />
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
        <input
          ref={searchRef}
          type="search"
          value={q}
          onChange={(e) => onQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              if (q) onQ("");
              else (e.target as HTMLInputElement).blur();
            }
          }}
          placeholder="Search leads"
          aria-label="Search leads"
          className="h-8 w-full rounded-lg border border-field bg-surface pr-9 pl-8 text-[13px] placeholder:text-muted max-md:h-11 max-md:text-[16px]"
        />
        {shortcuts ? <Kbd className="absolute top-1/2 right-2 -translate-y-1/2">/</Kbd> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {band ? <BrushChip range={band} prefix="Would fill" onClear={() => setFilters({ ...filters, hours: undefined })} size="lg" /> : null}
        <FilterSelect
          label="Zone"
          value={filters.zone}
          onChange={(zone) => setFilters({ ...filters, zone })}
          options={[
            zoneChoices()[0],
            ...(filters.zone?.includes(",") && filters.zone !== PRIORITY_ZONES_VALUE
              ? [{ value: filters.zone, label: filters.zone.split(",").map((z) => ZONES[z as ZoneId]?.label ?? z).join(", ") }]
              : []),
            ...zoneChoices()
              .slice(1)
              .filter((c) => (f?.zone[c.value as ZoneId] ?? 0) > 0 || filters.zone === c.value)
          ]}
        />
        {replied ? <RepliedChip {...replied} /> : null}
        <FilterSelect label="Tier" value={filters.tier} onChange={(tier) => setFilters({ ...filters, tier })} options={TIERS.map((t) => ({ value: t, label: `Tier ${t}` }))} />
        <FilterSelect
          label="Status"
          value={filters.status}
          onChange={(status) => setFilters({ ...filters, status })}
          options={STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
        />
        {n || replied?.on ? (
          <button type="button" onClick={() => setFilters({})} className="ml-1 h-8 rounded-lg px-2 text-[13px] font-medium text-ink-2 hover:bg-hover hover:text-ink max-md:h-11 max-md:px-3">
            Clear {n > 1 ? `all ${n}` : ""}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The one distinction Jared insisted on, as tabs over the list. Arrow keys move between them. */
export function SegmentTabs({ value, rows, loading, onChange }: { value: Segment | undefined; rows?: { segment: Segment }[]; loading?: boolean; onChange: (s: Segment | undefined) => void }) {
  const tabs = segmentTabs(rows, value);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const active = Math.max(0, tabs.findIndex((t) => t.value === value));
  const onKeyDown = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const i = (active + d + tabs.length) % tabs.length;
    onChange(tabs[i].value);
    refs.current[i]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Nappr status"
      // The bottom rule is an inset shadow, not a border, so the row can scroll sideways on narrow screens
      // without clipping the active tab's underline.
      className="-mx-1 flex overflow-x-auto shadow-[inset_0_-1px_0_var(--color-line)] [scrollbar-width:none]"
      onKeyDown={onKeyDown}
    >
      {tabs.map((t, i) => {
        const on = i === active;
        const hint = t.value ? SEGMENT_HINT[t.value] : "Every lead";
        return (
          <button
            key={t.value ?? "all"}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls="leads-list"
            tabIndex={on ? 0 : -1}
            data-tip={hint}
            aria-description={hint}
            onClick={() => onChange(t.value)}
            className={cn(
              "flex shrink-0 flex-col items-start border-b-2 pt-1 pr-5 pb-2 pl-2 text-left whitespace-nowrap transition-colors duration-150",
              on ? "border-sky text-ink" : "border-transparent text-muted hover:text-ink",
            )}
          >
            <span className={cn("font-display text-[17px] leading-tight tnum", on ? "text-ink" : "text-ink-2")}>{t.count != null ? count(t.count) : loading ? <Skeleton className="my-0.5 h-3.5 w-5" /> : "–"}</span>
            <span className="text-[12px] leading-snug font-medium">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function RepliedChip({ on, count: n, set }: { on: boolean; count: number; set: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => set(!on)}
      className={cn(
        "inline-flex h-8 items-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition-colors max-md:h-11",
        on ? "border-[#bfe3cd] bg-good-wash text-good" : "border-line-strong bg-surface text-ink-2 hover:border-faint",
      )}
    >
      <Reply className="size-3.5" aria-hidden />
      Replied
      <span className="text-[12px] text-muted tnum">{n}</span>
    </button>
  );
}

function ExportMenu() {
  const items: { status: "approved" | "sent" | "draft" | "all"; label: string; hint: string }[] = [
    { status: "approved", label: "Approved leads", hint: "Ready to send" },
    { status: "sent", label: "Sent leads", hint: "For follow-ups" },
    { status: "draft", label: "Drafts", hint: "Still to review" },
    { status: "all", label: "All leads", hint: "Every lead with its best contact" },
  ];
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={buttonClass("secondary", "sm", "max-md:h-11")}>
        <Download className="size-4" aria-hidden /> Export CSV
        <ChevronDown className="size-3.5 text-muted" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-40 w-64 rounded-[10px] border border-line bg-surface p-1 shadow-[0_8px_28px_rgba(12,26,43,0.12)]"
        >
          <DropdownMenu.Label className="px-3 pt-2 pb-1 text-[12px] text-muted">One row per lead, ready for mail merge and LinkedIn</DropdownMenu.Label>
          {items.map((i) => (
            <DropdownMenu.Item key={i.status} asChild className="flex cursor-pointer flex-col rounded-md px-3 py-2 outline-none data-[highlighted]:bg-hover">
              <a href={exportCsvUrl(i.status as "all")} download>
                <span className="text-[13px] font-medium text-ink">{i.label}</span>
                <span className="text-[12px] text-muted">{i.hint}</span>
              </a>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
