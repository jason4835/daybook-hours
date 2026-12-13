/**
 * Hover explanations for a lead row: what each element is, and this hotel's own value. Plain text only (the shared
 * hover layer renders it as text, never as HTML); a line break starts a new line in the tooltip.
 *
 * Every sentence says only what the row's data supports:
 * - `rank` is the lead's place among all scored leads, by score (engine/score/score.ts buildLeads), not its place in a
 *   filtered list.
 * - `fromPrice` is the lowest of the per-site "from" prices (netlify/functions/lib/rows.ts fromPriceOf), each the lowest
 *   comparable day-room price that site shows for the hotel (shared/types.ts PlatformPresence.fromPrice).
 * - `stars` is the hotel class from the first listing that gives one; `rating` is the guest rating out of 5 from the
 *   source with the most reviews (engine/resolve/index.ts). The row does not say which source, so no source is named.
 * - `napprVia` arrives only when the session may see which site supplies Nappr; without it no site is named.
 */
import type { LeadRow } from "@shared/api";
import { formatHourRange, DAY_MASK, maskRanges, type HourRange } from "@shared/hours";
import { PLATFORM_ORDER, PRIORITY_ZONES, SIGNAL_QUESTION, ZONES } from "@shared/constants";
import type { HourMask, NapprStatus, PlatformId } from "@shared/types";
import { money } from "./format";
import { platformLabel, sortPlatforms } from "./platform";
import { describeStrip, formatMinutes, formatWindow, type StripRow } from "./time";
import { impliedMultiplier, scoreSegments, type SignalPoints } from "./score";

const NB = " ";

function listAnd(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function rankTip(rank: number): string {
  return `Rank ${rank} by score among all leads.`;
}

const PRIORITY_NAMES = listAnd(PRIORITY_ZONES.map((z) => ZONES[z].label));

export function zoneTip(row: Pick<LeadRow, "zone" | "zoneLabel">): string {
  const label = row.zoneLabel || ZONES[row.zone]?.label || "Zone not known";
  if (ZONES[row.zone]?.priority) return `${label}, one of Nappr’s priority zones.`;
  return `${label}: outside Nappr’s priority zones (${PRIORITY_NAMES}).`;
}

/** Same rounding as the Stars chip. Undefined when the row has no class. */
export function starsTip(stars: number | undefined): string | undefined {
  if (!stars) return undefined;
  const v = Math.round(stars * 2) / 2;
  return `Hotel class: ${v}${NB}${v === 1 ? "star" : "stars"}.`;
}

export function ratingTip(rating: number | undefined, reviewCount?: number): string | undefined {
  if (rating == null || !Number.isFinite(rating)) return undefined;
  const reviews = reviewCount ? `, from ${reviewCount.toLocaleString("en-US")}${NB}${reviewCount === 1 ? "review" : "reviews"}` : "";
  return `Guest rating: ${rating.toFixed(1)} out of 5${reviews}.`;
}

export function priceTip(fromPrice: number | undefined): string | undefined {
  if (fromPrice == null || !Number.isFinite(fromPrice)) return undefined;
  return `Lowest day-room price listed for this hotel on any site: ${money(fromPrice)}.`;
}

/** The score's three signals, this hotel's points out of each maximum, and what each one measures. */
export function scoreTip(total: number, points: SignalPoints, multiplier = impliedMultiplier(total, points)): string {
  const lines = [`Lead score: ${Math.round(total)} of 100.`];
  for (const s of scoreSegments(points)) {
    lines.push(`${s.label}: ${Math.round(s.points)} of ${s.max}${NB}points. ${SIGNAL_QUESTION[s.signal]}`);
  }
  if (multiplier < 1) lines.push(`Quality gate: the score is multiplied by ${multiplier.toFixed(2)}.`);
  return lines.join("\n");
}

/**
 * The Nappr badge. In demo mode Nappr's side is only its public New York page, so "not on Nappr" is limited to that
 * page. `via` names the supplying site only when the API sent it.
 */
export function napprTip({ status, via, platforms, demo }: { status: NapprStatus; via?: PlatformId; platforms: PlatformId[]; demo: boolean }): string {
  if (status === "direct") return "Nappr sells this hotel directly, with no booking site in between.";
  if (status === "via_aggregator") {
    const through = via ? platformLabel(via) : "another booking site";
    return `Nappr lists this hotel through ${through}, not directly: a candidate for a direct deal.`;
  }
  const where = demo ? "Nappr’s public New York page" : "Nappr";
  const others = platforms.filter((p) => p !== "nappr").length;
  const first = others
    ? `Sells day rooms on ${others === 1 ? "another site" : "other sites"} but is not on ${where}: a hotel to sign.`
    : `Not on ${where}, and no day-room sales found on other sites yet.`;
  return demo ? `${first} In demo mode that page is Daybook’s only Nappr source.` : first;
}

/** One site chip: filled when the hotel sells day rooms there, outlined when it is not listed. */
export function siteChipTip(platform: PlatformId, listed: boolean, slots: { start: string; end: string }[] = []): string {
  const name = platformLabel(platform);
  if (!listed) return platform === "direct" ? `${name}: no day-room offer found on the hotel’s own website.` : `${name}: not listed there.`;
  const where = platform === "direct" ? "sells day rooms on its own website" : "sells day rooms for this hotel";
  if (slots.length) return `${name}: ${where}, ${slots.map((s) => formatWindow(s.start, s.end)).join(", ")}.`;
  if (platform === "resortpass") return `${name}: ${where}; its page shows no hours.`;
  return `${name}: ${where}; no hours listed.`;
}

/** Tips for the six site chips (every platform but Nappr), from the row's platforms and strip slots. */
export function siteChipTips(row: Pick<LeadRow, "platforms" | "slots">): Partial<Record<PlatformId, string>> {
  const listed = new Set(row.platforms);
  const out: Partial<Record<PlatformId, string>> = {};
  for (const p of PLATFORM_ORDER) {
    if (p === "nappr") continue;
    out[p] = siteChipTip(p, listed.has(p), row.slots.filter((s) => s.platform === p));
  }
  return out;
}

/** " Brushed hours: 6pm to 10pm." (leading space), or "" with no brush. Shared with the strip's text alternative. */
export function brushedText(band: HourRange | null | undefined): string {
  return band ? ` Brushed hours: ${formatMinutes(band.fromHour * 60)} to ${formatMinutes(band.toHour * 60)}.` : "";
}

/** " Offered in a reply: 7am to 10am." (leading space), or "" when the hotel has not replied with hours. */
export function offeredHoursText(offered: HourMask | undefined): string {
  const ranges = offered ? maskRanges(offered & DAY_MASK) : [];
  return ranges.length ? ` Offered in a reply: ${ranges.map(formatHourRange).join(", ")}.` : "";
}

/** The mini day strip: what it is, then this hotel's lines in words, then the brush and reply when they are drawn. */
export function stripTip(rows: StripRow[], band?: HourRange | null, offered?: HourMask): string {
  const sorted = sortPlatforms(rows).filter((r) => r.slots.length > 0);
  const lines = [
    "The day from 6am to midnight. Each line is one site, drawn across the hours it sells a day room.",
    sorted.length ? `${describeStrip(sorted)}.` : "No hours listed on any site.",
  ];
  const extra = `${brushedText(band)}${offeredHoursText(offered)}`.trim();
  if (extra) lines.push(extra);
  return lines.join("\n");
}

export interface RowTips {
  rank: string;
  zone: string;
  stars?: string;
  rating?: string;
  price?: string;
  score: string;
  chips: Partial<Record<PlatformId, string>>;
  nappr: (demo: boolean) => string;
}

/** Every explanation for one row. */
export function rowTips(row: LeadRow): RowTips {
  const points = { evidence: row.evidence, location: row.location, relationship: row.relationship };
  return {
    rank: rankTip(row.rank),
    zone: zoneTip(row),
    stars: starsTip(row.stars),
    rating: ratingTip(row.rating, row.reviewCount),
    price: priceTip(row.fromPrice),
    score: scoreTip(row.score, points),
    chips: siteChipTips(row),
    nappr: (demo) => napprTip({ status: row.napprStatus, via: row.napprVia, platforms: row.platforms, demo }),
  };
}
