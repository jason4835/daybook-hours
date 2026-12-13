/**
 * Words for the day sheet line: a hotel’s public day price against the lowest overnight rate Google Hotels showed for
 * the same hotel. The sheet is the only screen that shows it. Only public prices: never Nappr’s own rates, never
 * commission, never another hotel.
 */
import { TONIGHT_SOURCES } from "@shared/constants";
import type { DayPrice, DayRatio } from "@shared/types";
import { money } from "./format";
import { platformLabel } from "./platform";
import { formatLocalDate, formatWindow } from "./time";

/** 0.413 -> "41%". */
export function ratioPct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/** Whole dollars when the site shows whole dollars, cents when it shows cents. */
export function priceText(n: number): string {
  return Number.isInteger(n) ? money(n) : money(n, { cents: true });
}

/** "Your 9am–3pm room on Dayuse is listed at $129" / "Your day rooms on Dayuse are listed from $95". */
function dayPhrase(d: DayPrice): string {
  // A direct sale is the hotel's own website, which the sheet calls that rather than "Hotel direct".
  const site = d.platform === "direct" ? "your own website" : platformLabel(d.platform);
  if (d.slot) return `Your ${formatWindow(d.slot.start, d.slot.end)} room on ${site} is listed at ${priceText(d.price)}`;
  return `Your day rooms on ${site} are listed from ${priceText(d.price)}`;
}

/**
 * "Your 9am–3pm room on Dayuse is listed at $129, 41% of the lowest overnight rate Google Hotels showed for the night
 * of Dec 12 ($315 before taxes, on Vio.com)." Past tense and dated: a shared sheet is read days after the crawl. When
 * the day price is for another date than the night, both dates are named.
 */
export function tonightLine(r: DayRatio): string {
  const night = formatLocalDate(r.overnight.date);
  const day = r.day.date === r.overnight.date ? dayPhrase(r.day) : `${dayPhrase(r.day)} (for ${formatLocalDate(r.day.date)})`;
  return `${day}, ${ratioPct(r.ratio)} of the lowest overnight rate Google Hotels showed for the night of ${night} (${priceText(r.overnight.lowest)} before taxes, on ${r.overnight.lowestSite}).`;
}

/** The industry rules quoted beside the ratio, with their sources. */
export const TONIGHT_RULES = [TONIGHT_SOURCES.dayuse, TONIGHT_SOURCES.usali];

/** What the ratio counts, for the footnote. */
export const TONIGHT_BASIS =
  "Day price: the lowest public price on a day-use site that lists hours. Overnight: the lowest nightly price before taxes over every booking site Google Hotels listed for that night, two adults.";
