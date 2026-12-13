/**
 * The saved snapshot of every market's public city pages (`snapshot.json`, written by `scripts/markets.ts`). Plain
 * JSON imported statically, so it ships inside the server functions. No raw HTML: only what each card shows.
 *
 * Keys are short on purpose (the file holds a few thousand hotels):
 * n name, nb neighbourhood or city as the card writes it, s stars, r rating out of 5, rc review count,
 * p "from" price in USD, h windows as "HH:MM-HH:MM", u listing address (relative to the site's origin when it is on
 * the site), la/lo coordinates.
 */
import type { MarketSite } from "./catalog";

export interface SavedHotel {
  n: string;
  nb?: string;
  s?: number;
  r?: number;
  rc?: number;
  p?: number;
  h?: string[];
  u?: string;
  la?: number;
  lo?: number;
}

export type SavedStatus =
  /** The city page was read. */
  | "read"
  /** The site has no city page for this market. */
  | "not-covered"
  /** The site answered with a block page or a challenge; reading it stopped there. */
  | "blocked"
  /** The page could not be read (error, timeout, no listing data). */
  | "failed";

export interface SavedSite {
  status: SavedStatus;
  /** The city page (page 1) as read. */
  url?: string;
  /** ISO date (New York) the page was read. */
  readOn?: string;
  /** How it was read: String Fetch or the local Chrome of the machine that ran the script. */
  via?: "fetch" | "chrome";
  /** Result pages read. */
  pages?: number;
  /** The total the page itself states, when it states one. */
  stated?: number;
  /** Hotels the site lists by the day: the stated total, or the hotels read. */
  count?: number;
  /** True when `count` is a floor: more result pages were left unread (at most 3 are read). */
  floor?: boolean;
  /** The hotels read. Absent for Nappr, which keeps names only. */
  hotels?: SavedHotel[];
  /** Nappr only: hotel names on its public page. */
  names?: string[];
  /** Why the page was not read, in plain words. */
  reason?: string;
}

export interface SavedMarket {
  id: string;
  sites: Partial<Record<MarketSite, SavedSite>>;
}

export interface MarketsSnapshot {
  /** The latest date any page in the file was read. */
  readOn: string;
  markets: SavedMarket[];
  /** What a single String Fetch of each site's Philadelphia (or Boston) page returned when checked. */
  fetchChecks?: Partial<Record<MarketSite, { url: string; ok: boolean; status: number; hotels: number; credits: number }>>;
}

/** Site origins for relative listing addresses. */
export const SITE_ORIGINS: Record<MarketSite, string> = {
  dayuse: "https://www.dayuse.com",
  daybreak: "https://www.daybreakhotels.com",
  hotelsbyday: "https://www.hotelsbyday.com",
  byhours: "https://www.byhours.com",
  resortpass: "https://www.resortpass.com",
  nappr: "https://www.nappr.io",
};

/** A saved listing address, absolute again. */
export function absoluteUrl(site: MarketSite, u: string | undefined): string | undefined {
  if (!u) return undefined;
  return /^https?:\/\//.test(u) ? u : `${SITE_ORIGINS[site]}${u.startsWith("/") ? "" : "/"}${u}`;
}

/** A listing address made relative to its site's origin when it is on that site. */
export function relativeUrl(site: MarketSite, url: string | undefined): string | undefined {
  if (!url) return undefined;
  const origin = SITE_ORIGINS[site];
  return url.startsWith(origin) ? url.slice(origin.length) || "/" : url;
}
