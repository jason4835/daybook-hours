/**
 * Prospects from city pages: the same hotel merged across sites, scored 0 to 100 from what the listings show, with
 * plain reasons. Pure functions, no I/O.
 *
 * Score (listing evidence only, nothing about demand or revenue):
 * - sites that list it: 15 for one, 27 for two, 35 for three, 40 for four or more;
 * - width of the hours on offer (earliest start to latest end across its listings): up to 25 at 12 hours;
 * - rating (3 to 5 out of 5 maps to 0 to 12) and review count (up to 8 at 1,000 reviews);
 * - a price shown: 15.
 * A hotel already on Nappr's public page keeps half its score and ranks below every hotel that is not.
 */
import type { ProspectRow } from "../../shared/lucy";
import type { PlatformId } from "../../shared/types";
import { PLATFORMS } from "../../shared/constants";
import { formatHour } from "../../shared/hours";
import { matchListings, nameKey, nameSimilarity, sameName, type NameKey } from "../resolve/match";
import { foldText, slugify } from "../resolve/normalize";
import type { CompetitorSite } from "./catalog";
import { absoluteUrl, type SavedHotel } from "./snapshot";

/** Typographic apostrophe and non-breaking space, for text a person reads. */
const NBSP = "\u00a0";

/** One site's card for a hotel. */
export interface SiteHotel {
  site: CompetitorSite;
  hotel: SavedHotel;
}

/** Order used to pick a merged hotel's name and details: the site with the richest cards first. */
const DETAIL_ORDER: CompetitorSite[] = ["dayuse", "daybreak", "hotelsbyday", "byhours", "resortpass"];

/** The name without the market's own city words, so "Sonesta Philadelphia Rittenhouse Square" meets "Sonesta Rittenhouse Square". */
export function marketNameKey(name: string, cityWords: string[]): NameKey {
  let text = ` ${foldText(name)} `;
  for (const w of [...cityWords].sort((a, b) => b.length - a.length)) text = text.replace(new RegExp(` ${foldText(w)} `, "g"), " ");
  const stripped = text.replace(/\s+/g, " ").trim();
  return nameKey(stripped || name);
}

interface Member extends SiteHotel {
  key: NameKey;
}

/**
 * Groups the cards of several sites into hotels with the project's own matching (names normalised the same way as
 * the New York resolver, coordinates where both cards have them). A hotel holds at most one card per site.
 */
export function mergeSiteHotels(items: SiteHotel[], cityWords: string[]): Member[][] {
  const groups: Member[][] = [];
  const ordered = [...items].sort((a, b) => DETAIL_ORDER.indexOf(a.site) - DETAIL_ORDER.indexOf(b.site));
  for (const item of ordered) {
    const member: Member = { ...item, key: marketNameKey(item.hotel.n, cityWords) };
    // One site listing the same hotel twice (HotelsByDay has a card per product): the first card stands for both.
    const twin = groups.flat().find((m) => m.site === member.site && sameName(m.key, member.key));
    if (twin) {
      twin.hotel = { ...member.hotel, ...twin.hotel, h: [...new Set([...(twin.hotel.h ?? []), ...(member.hotel.h ?? [])])] };
      continue;
    }
    let best: { group: Member[]; confidence: number } | undefined;
    for (const group of groups) {
      if (group.some((m) => m.site === member.site)) continue;
      for (const m of group) {
        const r = matchListings(
          { key: m.key, lat: m.hotel.la, lng: m.hotel.lo },
          { key: member.key, lat: member.hotel.la, lng: member.hotel.lo },
        );
        if (r.confidence > 0 && (!best || r.confidence > best.confidence)) best = { group, confidence: r.confidence };
      }
    }
    if (best) best.group.push(member);
    else groups.push([member]);
  }
  return groups;
}

/** Whether a name is on Nappr's public page for the market. */
export function onNapprPage(keys: NameKey[], napprKeys: NameKey[]): boolean {
  return napprKeys.some((n) => keys.some((k) => sameName(k, n) || nameSimilarity(k, n) >= 0.9));
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
};

/** "9am", "2:30pm", "noon", "midnight": the app's own style (`formatHour` in shared/hours.ts). */
export function clockText(min: number): string {
  const m = min % 60;
  if (m === 0) return formatHour(min / 60);
  const h = Math.floor(min / 60) % 24;
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`;
}

/** "Dayuse", "Dayuse and ResortPass", "Dayuse, DayBreakHotels and ResortPass". */
export function listText(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export const count = (n: number) => n.toLocaleString("en-US");

function span(windows: string[]): { start: number; end: number } | undefined {
  const parsed = windows
    .map((w) => w.split("-"))
    .filter((p) => p.length === 2)
    .map(([a, b]) => ({ start: minutes(a), end: minutes(b) }))
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start);
  if (parsed.length === 0) return undefined;
  return { start: Math.min(...parsed.map((w) => w.start)), end: Math.max(...parsed.map((w) => w.end)) };
}

export interface ProspectContext {
  marketName: string;
  /** Hotel names on Nappr's public page for the market; undefined when that page was not read. */
  napprNames?: string[];
}

/** One merged hotel as a prospect row, scored. */
export function prospectRow(group: Member[], ctx: ProspectContext, napprKeys: NameKey[] | undefined): ProspectRow {
  const ordered = [...group].sort((a, b) => DETAIL_ORDER.indexOf(a.site) - DETAIL_ORDER.indexOf(b.site));
  const first = <T>(pick: (h: SavedHotel) => T | undefined): T | undefined => {
    for (const m of ordered) {
      const v = pick(m.hotel);
      if (v !== undefined) return v;
    }
    return undefined;
  };
  // The rating that rests on the most reviews.
  const rated = ordered
    .filter((m) => m.hotel.r !== undefined)
    .sort((a, b) => (b.hotel.rc ?? 0) - (a.hotel.rc ?? 0))[0]?.hotel;

  const listings: ProspectRow["listings"] = ordered.map((m) => {
    const w = span(m.hotel.h ?? []);
    return {
      platform: m.site as PlatformId,
      ...(m.hotel.u ? { url: absoluteUrl(m.site, m.hotel.u) } : {}),
      ...(m.hotel.p !== undefined ? { fromPrice: m.hotel.p } : {}),
      ...(w ? { start: hhmm(w.start), end: hhmm(w.end) } : {}),
    };
  });

  const onNappr: ProspectRow["onNappr"] =
    napprKeys === undefined ? "unknown" : onNapprPage(group.map((m) => m.key), napprKeys) ? "yes" : "no";
  const { score, reasons } = scoreProspect({
    sites: ordered.map((m) => m.site),
    windows: ordered.flatMap((m) => m.hotel.h ?? []),
    rating: rated?.r,
    reviewCount: rated?.rc,
    prices: ordered.map((m) => m.hotel.p).filter((p): p is number => p !== undefined),
    onNappr,
    marketName: ctx.marketName,
  });

  const name = ordered[0].hotel.n;
  return {
    id: slugify(name) || "hotel",
    name,
    ...optional("neighborhood", first((h) => h.nb)),
    ...optional("stars", first((h) => h.s)),
    ...optional("rating", rated?.r),
    ...optional("reviewCount", rated?.rc),
    listings,
    onNappr,
    score,
    reasons,
  };
}

function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function hhmm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

export interface ScoreInput {
  sites: CompetitorSite[];
  windows: string[];
  rating?: number;
  reviewCount?: number;
  prices: number[];
  onNappr: ProspectRow["onNappr"];
  marketName: string;
}

const SITE_POINTS = [0, 15, 27, 35, 40];

/** 0 to 100 and the reasons behind it, most important first. */
export function scoreProspect(input: ScoreInput): { score: number; reasons: string[] } {
  const parts: { points: number; text: string }[] = [];
  const sites = [...new Set(input.sites)];
  const labels = sites.map((s) => PLATFORMS[s].label);
  const sitePoints = SITE_POINTS[Math.min(sites.length, 4)];
  parts.push({
    points: sitePoints,
    text: sites.length > 1 ? `Sells day rooms on ${sites.length} sites: ${listText(labels)}.` : `Sells day rooms on ${labels[0]} only.`,
  });

  const w = span(input.windows);
  if (w) {
    const hours = (w.end - w.start) / 60;
    const rounded = Math.round(hours * 10) / 10;
    parts.push({
      points: (Math.min(hours, 12) / 12) * 25,
      text: `Hours on offer run from ${clockText(w.start)} to ${clockText(w.end)}, a ${rounded}${NBSP}h span.`,
    });
  }

  if (input.rating !== undefined) {
    const ratingPoints = ((Math.min(Math.max(input.rating, 3), 5) - 3) / 2) * 12;
    const reviewPoints = input.reviewCount ? Math.min(Math.log10(input.reviewCount + 1) / 3, 1) * 8 : 0;
    const r = Math.round(input.rating * 10) / 10;
    parts.push({
      points: ratingPoints + reviewPoints,
      text: input.reviewCount
        ? `Rated ${r} out of 5 from ${count(input.reviewCount)} review${input.reviewCount === 1 ? "" : "s"}.`
        : `Rated ${r} out of 5.`,
    });
  }

  if (input.prices.length) {
    const low = Math.min(...input.prices);
    parts.push({ points: 15, text: `Shows a price: from $${Number.isInteger(low) ? count(low) : low.toFixed(2)}.` });
  }

  let score = Math.round(parts.reduce((s, p) => s + p.points, 0));
  score = Math.max(0, Math.min(100, score));
  const reasons = [...parts].sort((a, b) => b.points - a.points).map((p) => p.text);
  if (!w) reasons.push("No hours shown on its listings.");

  if (input.onNappr === "yes") {
    score = Math.round(score / 2);
    reasons.unshift("Already on Nappr’s public page, so it ranks below hotels that are not.");
  } else if (input.onNappr === "no") {
    reasons.push("Not on Nappr’s public page.");
  } else {
    reasons.push(`Nappr’s page for ${input.marketName} was not read, so whether it is on Nappr is unknown.`);
  }
  return { score, reasons };
}

/** Best first: hotels not on Nappr before those on it, then by score, then by name. Ids made unique. */
export function rankProspects(rows: ProspectRow[]): ProspectRow[] {
  const sorted = [...rows].sort(
    (a, b) =>
      Number(a.onNappr === "yes") - Number(b.onNappr === "yes") || b.score - a.score || a.name.localeCompare(b.name),
  );
  const seen = new Map<string, number>();
  return sorted.map((r) => {
    const n = (seen.get(r.id) ?? 0) + 1;
    seen.set(r.id, n);
    return n === 1 ? r : { ...r, id: `${r.id}-${n}` };
  });
}

/** Keys for Nappr's names, or undefined when its page was not read. */
export function napprNameKeys(names: string[] | undefined, cityWords: string[]): NameKey[] | undefined {
  return names?.map((n) => marketNameKey(n, cityWords));
}
