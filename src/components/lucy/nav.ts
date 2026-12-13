/**
 * Lucy's place in the navigation. `src/lib/nav.ts` keeps the established screens; the shell, the command palette and
 * the shortcut sheet read these lists, which add Lucy after Runs.
 */
import { MessageSquareText } from "lucide-react";
import { NAV, type NavItem } from "@/lib/nav";

export type ShellNavItem = NavItem;

/** "g c": c is Lucy's third letter (u, her second, already goes to Runs). */
export const LUCY_NAV: ShellNavItem = { to: "/lucy", label: "Lucy", icon: MessageSquareText, key: "c", end: false, group: "primary" };

function withLucy(items: readonly NavItem[]): ShellNavItem[] {
  const out: ShellNavItem[] = [];
  for (const n of items) {
    out.push(n);
    if (n.to === "/runs") out.push(LUCY_NAV);
  }
  if (!out.includes(LUCY_NAV)) out.push(LUCY_NAV);
  return out;
}

/** Every screen, Lucy after Runs: for "g" chords, page titles, the palette and the shortcut sheet. */
export const APP_NAV: readonly ShellNavItem[] = [...withLucy(NAV.filter((n) => n.group === "primary")), ...NAV.filter((n) => n.group === "secondary")];
export const APP_PRIMARY_NAV: readonly ShellNavItem[] = APP_NAV.filter((n) => n.group === "primary");
/** The phone's tab strip: the five working screens. */
export const APP_PHONE_TAB_NAV = APP_PRIMARY_NAV;
