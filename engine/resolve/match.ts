/**
 * Pairwise matching: do two listings describe the same property?
 *
 * Names are compared on their distinctive core (the name without filler and without the brand), with locality
 * words ("times square", "downtown", "airport") counting half, because NYC hotel names share them constantly.
 * Coordinates and street numbers support or veto. Brands veto: "Hampton Inn Times Square South" and
 * "La Quinta Times Square South" are 68 m apart and are still two hotels.
 */
import type { BrandInfo } from "../../shared/types";
import { detectBrand } from "./brands";
import { normalizeName, streetNumber } from "./normalize";
import { distanceM } from "./zones";

/** Tokens that describe a location rather than identify a hotel. They count half. */
const WEAK_TOKENS = new Set([
  "airport",
  "suites",
  "inn",
  "and",
  "hotels",
  "resort",
  "near",
  "times",
  "square",
  "midtown",
  "downtown",
  "uptown",
  "south",
  "north",
  "east",
  "west",
  "central",
  "park",
  "brooklyn",
  "queens",
  "bronx",
  "jfk",
  "laguardia",
  "chelsea",
  "soho",
  "fidi",
  "financial",
  "district",
  "street",
  "st",
  "avenue",
  "ave",
  "view",
  "long",
  "island",
]);

/** Geo thresholds for matching two listings. */
export const GEO_STRONG_M = 120;
export const GEO_VETO_M = 600;
/**
 * Beyond GEO_VETO_M only identical names that say more than the brand may still merge ("beyond 600 m vetoes
 * unless names are identical"), up to this distance. Platforms geocode airport hotels loosely: Dayuse puts the
 * "Marriott New York JFK Airport" 2.8 km from where DayBreak puts it, same name, same $179. A bare brand name
 * ("Sleep Inn") never merges this far.
 */
export const GEO_IDENTICAL_MAX_M = 5000;

export interface NameKey {
  normalized: string;
  tokens: string[];
  /** Tokens without brand words: what identifies this property inside its brand. */
  core: string[];
  brand: BrandInfo;
  stripTokens: string[];
}

/**
 * "Hotel OPUS Bronx Near Bay Plaza Mall": a trailing "near <landmark>" says where the hotel is, not which hotel it
 * is, so it is left out of the tokens that are compared, as long as something distinctive is left ("opus"). When
 * only the brand and place words would be left ("Super 8 Bronx Near Stadium"), the landmark stays: it is then what
 * tells this hotel apart.
 */
function withoutNearTail(tokens: string[], strip: Set<string>): string[] {
  const at = tokens.indexOf("near");
  if (at <= 0) return tokens;
  const head = tokens.slice(0, at);
  return head.some((t) => !strip.has(t) && !WEAK_TOKENS.has(t)) ? head : tokens;
}

export function nameKey(name: string, hints: { brand?: string; chain?: string; group?: string }[] = []): NameKey {
  const normalized = normalizeName(name);
  const { brand, stripTokens } = detectBrand(name, hints);
  const strip = new Set(stripTokens);
  const tokens = withoutNearTail(normalized.split(" ").filter(Boolean), strip);
  return { normalized, tokens, core: tokens.filter((t) => !strip.has(t)), brand, stripTokens };
}

const weight = (t: string) => (WEAK_TOKENS.has(t) ? 0.5 : 1);
const sum = (ts: Iterable<string>) => [...ts].reduce((acc, t) => acc + weight(t), 0);

function trigrams(text: string): Set<string> {
  const padded = `  ${text} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  return out;
}

function trigramDice(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return ta.size + tb.size === 0 ? 0 : (2 * inter) / (ta.size + tb.size);
}

function brandsConflict(a: BrandInfo, b: BrandInfo): boolean {
  return Boolean(a.name && b.name && a.name !== b.name);
}

/** The two token lists to compare. A branded name loses its brand words; the other side loses them too. */
function comparable(a: NameKey, b: NameKey): [string[], string[]] {
  const strip = new Set([...a.stripTokens, ...b.stripTokens]);
  return [a.tokens.filter((t) => !strip.has(t)), b.tokens.filter((t) => !strip.has(t))];
}

/**
 * 0..1 name similarity, or 0 when the names clearly name different properties: different brands, or each side
 * has an identifying word the other lacks ("Empire State" vs "Herald Square"), or an unbranded name with its own
 * identifying word against a branded one ("Aliz Hotel Times Square" vs "Hampton Inn Times Square South").
 */
export function nameSimilarity(a: NameKey, b: NameKey): number {
  if (brandsConflict(a.brand, b.brand)) return 0;
  const [ca, cb] = comparable(a, b);
  if (ca.length === 0 && cb.length === 0) return 1;
  const setA = new Set(ca);
  const setB = new Set(cb);
  const strongOnlyA = [...setA].filter((t) => !setB.has(t) && !WEAK_TOKENS.has(t));
  const strongOnlyB = [...setB].filter((t) => !setA.has(t) && !WEAK_TOKENS.has(t));
  if (strongOnlyA.length > 0 && strongOnlyB.length > 0) return 0;
  const oneBranded = Boolean(a.brand.name) !== Boolean(b.brand.name);
  if (oneBranded && (a.brand.name ? strongOnlyB : strongOnlyA).length > 0) return 0;

  const inter = [...setA].filter((t) => setB.has(t));
  const dice = (2 * sum(inter)) / (sum(setA) + sum(setB));
  const score = 0.85 * dice + 0.15 * trigramDice(ca.join(" "), cb.join(" "));
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  const subsetWithWeakExtras =
    small.size > 0 && [...small].every((t) => large.has(t)) && [...large].every((t) => small.has(t) || WEAK_TOKENS.has(t));
  return Math.min(1, subsetWithWeakExtras ? Math.max(score, 0.9) : score);
}

export interface MatchSide {
  key: NameKey;
  lat?: number;
  lng?: number;
  address?: string;
}

export interface MatchResult {
  /** 0 = not the same hotel. Otherwise the confidence of the match, 0.5..1. */
  confidence: number;
  nameScore: number;
  distanceM?: number;
}

const NO_MATCH = (nameScore: number, d?: number): MatchResult => ({ confidence: 0, nameScore, distanceM: d });

function coords(s: MatchSide): { lat: number; lng: number } | undefined {
  return Number.isFinite(s.lat) && Number.isFinite(s.lng) ? { lat: s.lat as number, lng: s.lng as number } : undefined;
}

export function sameName(a: NameKey, b: NameKey): boolean {
  return a.normalized === b.normalized && a.brand.name === b.brand.name;
}

/** Identical names that carry more than the brand ("Marriott New York JFK Airport", not "Sleep Inn"). */
function identicalAndDistinctive(a: NameKey, b: NameKey): boolean {
  return sameName(a, b) && a.core.length > 0;
}

/** Combine name, distance and street number into one decision. */
export function matchListings(a: MatchSide, b: MatchSide): MatchResult {
  const s = nameSimilarity(a.key, b.key);
  const identical = sameName(a.key, b.key);
  const ca = coords(a);
  const cb = coords(b);
  const d = ca && cb ? distanceM(ca, cb) : undefined;
  if (s === 0) return NO_MATCH(s, d);
  const na = streetNumber(a.address);
  const nb = streetNumber(b.address);
  if (na && nb && na !== nb) return NO_MATCH(s, d);

  if (d !== undefined) {
    if (d > GEO_VETO_M) {
      if (d > GEO_IDENTICAL_MAX_M || !identicalAndDistinctive(a.key, b.key)) return NO_MATCH(s, d);
      // Far apart but named identically: a geocoding difference. Merged, with a confidence that says so.
      return { confidence: round2(0.75 - 0.15 * ((d - GEO_VETO_M) / (GEO_IDENTICAL_MAX_M - GEO_VETO_M))), nameScore: s, distanceM: d };
    }
    if (d <= GEO_STRONG_M && s >= 0.5) return { confidence: round2(0.7 + 0.3 * s), nameScore: s, distanceM: d };
    if (s >= 0.8) return { confidence: round2(0.55 + 0.4 * s - (d / 2000) * 0.1), nameScore: s, distanceM: d };
    return NO_MATCH(s, d);
  }
  if (identical) return { confidence: 0.85, nameScore: s };
  if (s >= 0.9) return { confidence: round2(0.5 + 0.35 * s), nameScore: s };
  return NO_MATCH(s);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
