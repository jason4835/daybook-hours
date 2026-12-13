import { Activity, Inbox, Info, Radar, Settings, Sun, type LucideIcon } from "lucide-react";
import { hoursParam, parseHoursParam } from "@shared/hours";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Second key of the "g <key>" chord. Never one of RESERVED_KEYS (h focuses the market clock; j, k, a, s, e act on Leads). */
  key: string;
  end: boolean;
  /** Primary items lead the sidebar; secondary ones sit quietly at its foot (on phones, in the header). */
  group: "primary" | "secondary";
}

export const NAV: readonly NavItem[] = [
  { to: "/", label: "Today", icon: Sun, key: "t", end: true, group: "primary" },
  { to: "/leads", label: "Leads", icon: Inbox, key: "l", end: false, group: "primary" },
  { to: "/radar", label: "Radar", icon: Radar, key: "r", end: false, group: "primary" },
  { to: "/runs", label: "Runs", icon: Activity, key: "u", end: false, group: "primary" },
  // "g d", kept from the Data screen Settings replaced: "s" also skips the open lead on Leads, so "g s" would skip it.
  { to: "/settings", label: "Settings", icon: Settings, key: "d", end: false, group: "secondary" },
  { to: "/about", label: "About", icon: Info, key: "b", end: false, group: "secondary" },
];

export const PRIMARY_NAV = NAV.filter((n) => n.group === "primary");
export const SECONDARY_NAV = NAV.filter((n) => n.group === "secondary");
/** Phone: the four working screens are the tab strip under the header; Settings and About are icons in the header. */
export const PHONE_TAB_NAV = PRIMARY_NAV;
export const PHONE_HEADER_NAV = SECONDARY_NAV;

/**
 * Single keys other parts of the app own, so no navigation chord may use them: the second key of a chord also reaches
 * their handlers (h focuses the market clock; on Leads j and k move, a approves, s skips, e edits).
 */
export const RESERVED_KEYS = ["h", "j", "k", "a", "s", "e"] as const;

export interface PaletteLink {
  /** Text cmdk matches on. */
  value: string;
  label: string;
  to: string;
}

/** Views one step deeper than a page, offered in the command palette. The supplier trace only when it may be shown. */
export function paletteLinks(showSuppliers: boolean | undefined): PaletteLink[] {
  const links: PaletteLink[] = [
    { value: "market clock hours radar", label: "Open the market clock", to: "/radar?tab=clock" },
    { value: "evenings 6pm 10pm fill hours leads", label: "Hotels that would fill evenings (6pm to 10pm)", to: "/leads?hours=18-22" },
    { value: "early mornings 6am 9am fill hours leads", label: "Hotels that would fill early mornings (6am to 9am)", to: "/leads?hours=6-9" },
    { value: "radar hours windows", label: "Radar · Hours", to: "/radar?tab=hours" },
    { value: "radar prices nappr higher cheaper", label: "Radar · Prices", to: "/radar?tab=prices" },
    { value: "radar map", label: "Radar · Map", to: "/radar?tab=map" },
  ];
  if (showSuppliers) links.push({ value: "supplier trace aggregator radar", label: "Supplier trace", to: "/radar?tab=suppliers" });
  return links;
}

/** Screens the hour brush belongs to: links to them carry the current `?hours=`; Runs, Settings and About do not. */
export const BRUSH_PATHS: readonly string[] = ["/", "/leads", "/radar"];

/**
 * `to` with the current brush added when `to` is a brush screen and does not set its own hours.
 * `search` is the current location's query string ("?hours=18-22&tab=map" or a URLSearchParams); only `hours` is kept.
 * Invalid values are dropped so a bad link never spreads.
 */
export function withBrush(to: string, search: string | URLSearchParams): string {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  const hours = parseHoursParam(params.get("hours"));
  if (!hours) return to;
  const q = to.indexOf("?");
  const path = q === -1 ? to : to.slice(0, q);
  const own = new URLSearchParams(q === -1 ? "" : to.slice(q + 1));
  const onBrushScreen = BRUSH_PATHS.some((p) => (p === "/" ? path === "/" : path === p || path.startsWith(`${p}/`)));
  if (!onBrushScreen || own.has("hours")) return to;
  own.set("hours", hoursParam(hours));
  return `${path}?${own.toString()}`;
}

/** Where an old /data address goes (Settings replaced the Data screen): Settings' Data section, same query string. */
export function dataRedirectTarget(url: string): string {
  return `/settings${new URL(url).search}#data`;
}
