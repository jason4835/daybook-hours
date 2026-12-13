/**
 * Words for the clock and the hours around it. Counts always come from the API (a finding's `wouldFill`, counted over
 * the same leads /api/leads lists), so a link and the list it opens agree. Counts and windows only.
 */
import type { HotelHours, DataMode, ClockCell, HourMask, PlatformId } from "@shared/types";
import { DAY_MASK, formatHourRange, maskRanges, openHours, rangeMask, slotsMask, type HourRange } from "@shared/hours";
import { PLATFORM_ORDER, PLATFORMS, ROOM_PLATFORMS } from "@shared/constants";

/** How the Nappr side is named: in demo mode it is only Nappr's public page. */
export function napprSide(mode: DataMode): string {
  return mode === "private" ? "Nappr" : "Nappr’s public page";
}

/**
 * The link to the leads that would fill a stretch: "See the 70 hotels that would fill it", "See the 1 hotel that would
 * fill it". Null when no hotel would, or the count is unknown: a link never goes out without its number.
 */
export function fillActionText(fill: number | null | undefined): string | null {
  if (fill == null || !Number.isFinite(fill) || fill <= 0) return null;
  return fill === 1 ? "See the 1 hotel that would fill it" : `See the ${fill.toLocaleString("en-US")} hotels that would fill it`;
}

/** One line of exact numbers for an hour of a row: "6pm to 7pm in Midtown: 15 hotels on the market, 2 on Nappr's public page". */
export function cellReadout(cell: Pick<ClockCell, "hour" | "market" | "nappr">, rowLabel: string, mode: DataMode): string {
  const span = formatHourRange({ fromHour: cell.hour, toHour: cell.hour + 1 });
  const market = `${cell.market} ${cell.market === 1 ? "hotel" : "hotels"} on the market`;
  return `${span} in ${rowLabel}: ${market}, ${cell.nappr} on ${napprSide(mode)}`;
}

/** "a, b and c". */
export function andList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The shown hours of a mask in words: "7am to 10am and 6pm to 9pm". Empty string for no hours. */
export function hoursInWords(mask: HourMask): string {
  return andList(maskRanges(mask & DAY_MASK).map(formatHourRange));
}

/** "would open 7am to 10am and 6pm to 9pm" for a day-sheet reply. */
export function offeredText(mask: HourMask): string {
  const words = hoursInWords(mask);
  return words ? `would open ${words}` : "sent no hours";
}

const ROOM_SET = new Set<string>(ROOM_PLATFORMS);

/**
 * The line under a lead's day strip while hours are brushed: what of the brushed stretch the market sells at this
 * hotel, on which sites, and how much of it Nappr has. "Sells 6pm to 9pm of your 6pm to 10pm on Dayuse; Nappr's
 * public page shows none of it." Null when the masks are missing or the hotel fills none of the stretch.
 */
export function brushedHotelLine(
  hours: HotelHours | undefined,
  presence: readonly { platform: PlatformId; slots: { start: string; end: string }[] }[],
  range: HourRange,
  mode: DataMode,
): string | null {
  if (!hours) return null;
  const mask = rangeMask(range.fromHour, range.toHour);
  if ((openHours(hours) & mask) === 0) return null;
  const sold = hours.market & mask;
  const sites = PLATFORM_ORDER.filter((p) => ROOM_SET.has(p))
    .filter((p) => presence.some((x) => x.platform === p && (slotsMask(x.slots) & mask) !== 0))
    .map((p) => (p === "direct" ? "its own site" : PLATFORMS[p].label));
  const on = sites.length ? ` on ${andList(sites)}` : "";
  const nappr = hours.nappr & mask;
  const napprPart = nappr === 0 ? "none of it" : `${hoursInWords(nappr)} of it`;
  const napprClause = mode === "private" ? `Nappr sells ${napprPart}` : `Nappr’s public page shows ${napprPart}`;
  return `Sells ${hoursInWords(sold)} of your ${formatHourRange(range)}${on}; ${napprClause}.`;
}
