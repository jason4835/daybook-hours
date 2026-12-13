/**
 * Price comparison helpers. Pure; no DOM.
 * Only like-for-like rows (both sides one bookable stay of about the same length) may be counted or called
 * Nappr higher / Nappr lower. "not_comparable" rows are shown side by side but never flagged.
 */
import { MAX_STAY_HOURS } from "@shared/constants";
import type { PriceComparison, PricePoint } from "@shared/types";
import { money } from "./format";
import { formatHours, formatWindow } from "./time";

export function isLikeForLike(r: PriceComparison): boolean {
  return r.flag !== "not_comparable";
}

export function priceCounts(rows: PriceComparison[]): { all: number; like: number; higher: number; lower: number; same: number; notComparable: number } {
  let like = 0;
  let higher = 0;
  let lower = 0;
  let same = 0;
  for (const r of rows) {
    if (!isLikeForLike(r)) continue;
    like++;
    if (r.flag === "nappr_higher") higher++;
    else if (r.flag === "nappr_lower") lower++;
    else same++;
  }
  return { all: rows.length, like, higher, lower, same, notComparable: rows.length - like };
}

/** "from $159" when the listing shows the lowest price it has, not an exact offer for that window. */
export function priceText(p: PricePoint): string {
  return p.basis === "from_price" ? `from ${money(p.price)}` : money(p.price);
}

/**
 * How far the competitor is from Nappr, measured against Nappr's price (the stored deltaPct is measured against the
 * competitor's, so 79 against 159 is "+101.3%" there and 49.7% here). `below` = the competitor is cheaper. Only for
 * rows flagged higher or lower; a row within 5% or not like-for-like has no gap to state.
 */
export function gapVsNappr(r: PriceComparison): { pct: number; below: boolean } | null {
  if (r.flag !== "nappr_higher" && r.flag !== "nappr_lower") return null;
  const n = r.nappr.price;
  return { pct: (Math.abs(n - r.competitor.price) / n) * 100, below: r.flag === "nappr_higher" };
}

export type FlagView = { label: string; tone: "bad" | "good" | "neutral"; deltaClass: string; title?: string };

/** Chip text, tone and delta colour. Never says "parity": in this industry that means rate parity, not equal prices. */
export function flagView(flag: PriceComparison["flag"]): FlagView {
  switch (flag) {
    case "nappr_higher":
      return { label: "Nappr higher", tone: "bad", deltaClass: "text-bad" };
    case "nappr_lower":
      return { label: "Nappr lower", tone: "good", deltaClass: "text-good" };
    case "parity":
      return { label: "Within 5%", tone: "neutral", deltaClass: "text-ink-2" };
    default:
      return {
        label: "Different stay lengths",
        tone: "neutral",
        deltaClass: "text-muted",
        title: "The two prices are for stays of different lengths, so neither is called higher or lower.",
      };
  }
}

/** True when the listed window is a selling window rather than one stay (longer than MAX_STAY_HOURS). */
export function isWindow(p: PricePoint): boolean {
  return p.perHour == null && p.slot.durationMin > MAX_STAY_HOURS * 60;
}

/** "10am–6pm, 8 h", or "6am–9pm, 15 h window" when the window is a selling window, not one stay. */
export function stayText(p: PricePoint): string {
  const hours = formatHours(p.slot.durationMin / 60);
  const win = formatWindow(p.slot.start, p.slot.end);
  return `${win}, ${hours}${isWindow(p) ? " window" : ""}`;
}

export function basisText(r: PriceComparison): string {
  if (!isLikeForLike(r)) {
    return isWindow(r.nappr) || isWindow(r.competitor) ? "One side is a selling window, not one stay" : "Stays of different lengths";
  }
  return r.nappr.basis === "offer" && r.competitor.basis === "offer" ? "Same stay, exact prices" : "Lowest listed prices";
}
