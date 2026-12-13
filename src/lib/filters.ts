/**
 * Leads filter state <-> URL search params. Pure; no DOM.
 * Unknown values are dropped so a stale or hand-edited link never breaks the page.
 */
import { ZONE_ORDER, ZONES } from "@shared/constants";
import type { NapprStatus, OutreachStatus, Segment, Tier, ZoneId } from "@shared/types";
import { hoursParam, parseHoursParam, type HourRange } from "@shared/hours";
import { clampToDay } from "./brush";

export type StatusFilter = OutreachStatus | "none";

export interface LeadFilters {
  /** One zone id, or several joined by commas (the API accepts both; Today's "In priority zones" links to several). */
  zone?: ZoneId | string;
  segment?: Segment;
  tier?: Tier;
  status?: StatusFilter;
  q?: string;
  /**
   * The hour brush as the API wants it, "18-22": only hotels that would fill that stretch (the market sells some hour
   * of it that Nappr does not). Same parameter as the brush, so a brushed link lands on the matching list.
   */
  hours?: string;
}

/** The five priority zones as one zone filter value, in ZONE_ORDER. */
export const PRIORITY_ZONES_VALUE = ZONE_ORDER.filter((z) => ZONES[z].priority).join(",");

/**
 * The choices of the Leads zone filter: all the priority zones together, then each zone in ZONE_ORDER under the group it
 * belongs to ("Priority zones" are where Nappr is focused; the rest are "Other zones"). Settings offers the same list
 * for the default zone.
 */
export function zoneChoices(): { value: string; label: string; group?: string }[] {
  return [
    { value: PRIORITY_ZONES_VALUE, label: "All priority zones" },
    ...ZONE_ORDER.map((z) => ({ value: z as string, label: ZONES[z].label, group: ZONES[z].priority ? "Priority zones" : "Other zones" })),
  ];
}

/** Keeps known zone ids, in ZONE_ORDER, without repeats. "midtown,nowhere,penn" → "midtown,penn". */
export function parseZone(v: string | null): string | undefined {
  if (!v) return undefined;
  const want = new Set(v.split(",").map((z) => z.trim()));
  const ok = ZONE_ORDER.filter((z) => want.has(z));
  return ok.length ? ok.join(",") : undefined;
}

export const SEGMENTS: Segment[] = ["net_new", "convert_direct", "whitespace"];
export const TIERS: Tier[] = ["A", "B", "C"];
export const STATUSES: StatusFilter[] = ["none", "draft", "approved", "skipped", "sent"];

export const STATUS_LABEL: Record<StatusFilter, string> = {
  none: "No draft",
  draft: "Draft",
  approved: "Approved",
  skipped: "Skipped",
  sent: "Sent",
};

export const FILTER_KEYS = ["zone", "segment", "tier", "status", "q", "hours"] as const;

/** "18-22" for a valid stretch inside the shown day, otherwise undefined. */
export function parseHoursFilter(v: string | null | undefined): string | undefined {
  const r = clampToDay(parseHoursParam(v));
  return r ? hoursParam(r) : undefined;
}

/** The `hours` filter as a range, for labels and bands. */
export function hoursFilterRange(f: LeadFilters): HourRange | null {
  return clampToDay(parseHoursParam(f.hours));
}

function pick<T extends string>(v: string | null, allowed: readonly T[]): T | undefined {
  return v && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;
}

export function parseFilters(params: URLSearchParams): LeadFilters {
  const q = params.get("q")?.trim();
  const f: LeadFilters = {
    zone: parseZone(params.get("zone")),
    segment: pick(params.get("segment"), SEGMENTS),
    tier: pick(params.get("tier"), TIERS),
    status: pick(params.get("status"), STATUSES),
    q: q ? q.slice(0, 120) : undefined,
    hours: parseHoursFilter(params.get("hours")),
  };
  return compact(f);
}

function compact(f: LeadFilters): LeadFilters {
  const out: LeadFilters = {};
  for (const k of FILTER_KEYS) {
    const v = f[k];
    if (v !== undefined && v !== "") (out as Record<string, string>)[k] = v;
  }
  return out;
}

/** Writes filters into a copy of `base`, keeping unrelated params (e.g. other UI state). */
export function writeFilters(base: URLSearchParams, f: LeadFilters): URLSearchParams {
  const next = new URLSearchParams(base);
  for (const k of FILTER_KEYS) next.delete(k);
  const c = compact(f);
  for (const k of FILTER_KEYS) {
    const v = c[k];
    if (v) next.set(k, v);
  }
  return next;
}

/** Query string for GET /api/leads (stable key order, empty string when no filters). */
export function filtersToQuery(f: LeadFilters): string {
  const p = new URLSearchParams();
  const c = compact(f);
  for (const k of FILTER_KEYS) {
    const v = c[k];
    if (v) p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function activeFilterCount(f: LeadFilters): number {
  return Object.keys(compact(f)).length;
}

/**
 * The segment split Jared asked for, as tabs above the Leads list: All · Not on Nappr · On Nappr via aggregator.
 * "No day-use presence yet" gets a tab only when there are such leads (or the URL asks for it), so nothing is hidden.
 * Counts come from the list with every other filter applied, so they always match what a tab shows.
 */
export interface SegmentTab {
  value: Segment | undefined;
  label: string;
  count: number | undefined;
}

export const SEGMENT_TAB_LABEL: Record<Segment, string> = {
  net_new: "Not on Nappr",
  convert_direct: "On Nappr via aggregator",
  whitespace: "No day-use yet",
};

export function segmentTabs(rows: { segment: Segment }[] | undefined, current: Segment | undefined): SegmentTab[] {
  const n: Record<Segment, number> = { net_new: 0, convert_direct: 0, whitespace: 0 };
  for (const r of rows ?? []) n[r.segment] = (n[r.segment] ?? 0) + 1;
  const c = (v: number) => (rows ? v : undefined);
  const tabs: SegmentTab[] = [
    { value: undefined, label: "All", count: c(rows?.length ?? 0) },
    { value: "net_new", label: SEGMENT_TAB_LABEL.net_new, count: c(n.net_new) },
    { value: "convert_direct", label: SEGMENT_TAB_LABEL.convert_direct, count: c(n.convert_direct) },
  ];
  if (n.whitespace > 0 || current === "whitespace") tabs.push({ value: "whitespace", label: SEGMENT_TAB_LABEL.whitespace, count: c(n.whitespace) });
  return tabs;
}

/** The lead /leads opens with no id: the top one not yet on Nappr (a hotel to sign), else the top one. */
export function defaultLeadId(rows: readonly { id: string; napprStatus: NapprStatus }[]): string | undefined {
  return (rows.find((r) => r.napprStatus === "not_on_nappr") ?? rows[0])?.id;
}
