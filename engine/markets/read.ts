/**
 * Turning one site's city page into saved hotels. Shared by the snapshot script (`scripts/markets.ts`) and the live
 * scan (`scanMarket`), so a page read today and a page saved earlier go through the same parsers and the same shape.
 * Pure functions, no I/O.
 */
import * as cheerio from "cheerio";
import type { Listing } from "../../shared/types";
import { byhoursStatedTotal, parseByhoursAll } from "../adapters/byhours";
import { clean, minOf, parseCount, parseMoney, stateCode } from "../adapters/common";
import { parseDaybreakHtml } from "../adapters/daybreak";
import { parseDayuseListing } from "../adapters/dayuse";
import { nextHotelsByDayPage, parseHotelsByDay } from "../adapters/hotelsbyday";
import { parseNapprListing } from "../adapters/nappr";
import { parseResortPass, RESORTPASS_LISTING_URL } from "../adapters/resortpass";
import type { MarketSite } from "./catalog";
import { relativeUrl, type SavedHotel } from "./snapshot";

/** At most this many result pages are read per market and site. */
export const MAX_PAGES = 3;

const round = (n: number | undefined, places: number) =>
  n === undefined || !Number.isFinite(n) ? undefined : Math.round(n * 10 ** places) / 10 ** places;

/** One parsed listing in the snapshot's compact shape. */
export function savedHotel(site: MarketSite, l: Listing, cityUrl?: string): SavedHotel {
  const h: SavedHotel = { n: l.name };
  const nb = l.neighborhood ?? l.city;
  if (nb) h.nb = nb;
  if (l.stars) h.s = l.stars;
  if (l.rating !== undefined) h.r = round(l.rating, 2);
  if (l.reviewCount) h.rc = l.reviewCount;
  if (l.fromPrice !== undefined) h.p = round(l.fromPrice, 2);
  if (l.slots.length) h.h = l.slots.map((s) => `${s.start}-${s.end}`);
  // A hotel with no page of its own links to the city page: nothing worth keeping.
  if (l.url && l.url !== cityUrl) h.u = relativeUrl(site, l.url);
  if (l.lat !== undefined && l.lng !== undefined) {
    h.la = round(l.lat, 5);
    h.lo = round(l.lng, 5);
  }
  return h;
}

/** Later pages win for the same hotel (DayBreak's later pages carry full cards for page 1's map markers). */
export function uniqueSaved(hotels: SavedHotel[]): SavedHotel[] {
  const byName = new Map<string, SavedHotel>();
  for (const h of hotels) byName.set(h.n.toLowerCase(), { ...byName.get(h.n.toLowerCase()), ...h });
  return [...byName.values()];
}

/** What one result page gave. `undefined` from a parser: the page had no listing data. */
export interface PageRead {
  hotels: SavedHotel[];
  /** The total the page states, if it states one. */
  stated?: number;
  /** Result pages the site says there are (when it says). */
  lastPage?: number;
  /** The next page's address, for sites paged by a link. */
  next?: string;
}

export function readDayusePage(html: string, at: string): PageRead | undefined {
  const page = parseDayuseListing(html, at);
  if (!page) return undefined;
  return { hotels: page.listings.map((l) => savedHotel("dayuse", l)), stated: page.total, lastPage: page.lastPage };
}

export function readDaybreakPage(html: string, at: string, cityUrl: string): PageRead | undefined {
  const page = parseDaybreakHtml(html, at, cityUrl);
  if (!page) return undefined;
  return {
    hotels: page.listings.map((l) => savedHotel("daybreak", l, cityUrl)),
    stated: page.total,
    lastPage: Math.max(1, Math.ceil(page.total / 20)),
  };
}

export function readHotelsByDayPage(html: string, at: string): PageRead | undefined {
  const listings = parseHotelsByDay(html, at);
  if (listings.length === 0 && !/data-hotel-item|s-hotel/.test(html)) return undefined;
  return { hotels: listings.map((l) => savedHotel("hotelsbyday", l)), next: nextHotelsByDayPage(html) };
}

export function readByhoursPage(html: string, payloads: unknown[], at: string): PageRead | undefined {
  const parsed = parseByhoursAll(html, payloads, at);
  if (parsed.listings.length === 0) return undefined;
  return { hotels: parsed.listings.map((l) => savedHotel("byhours", l)), stated: byhoursStatedTotal(html) };
}

/** ResortPass' Markdown, as String Fetch returns it (the live scan). */
export function readResortPassPage(markdown: string, at: string): PageRead | undefined {
  if (!/resortpass/i.test(markdown)) return undefined;
  return { hotels: parseResortPass(markdown, at).map((l) => savedHotel("resortpass", l)) };
}

/**
 * ResortPass' city page as a browser renders it, for when String Fetch (whose Markdown `parseResortPass` reads) is
 * not available. Same rules as the Markdown parser: a card is the `hotel-card-name-link` heading "Day Rooms at
 * <Hotel>"; only day-room products count ("Day Room", "From", "$165"); the 0-10 guest score is halved; no hours.
 */
export function parseResortPassHtml(html: string, capturedAt: string): Listing[] {
  const $ = cheerio.load(html);
  const listings: Listing[] = [];
  const seen = new Set<string>();
  $('a[data-testid="hotel-card-name-link"]').each((_, el) => {
    const link = $(el);
    const name = clean(link.text()).replace(/^Day Rooms? at\s+/i, "");
    const href = link.attr("href") ?? "";
    const slug = href.split("?")[0].split("/").filter(Boolean).at(-1);
    if (!name || !slug || seen.has(slug)) return;
    // The card: the widest ancestor that still holds this one hotel.
    let card = link.parent();
    for (let i = 0; i < 15; i++) {
      const up = card.parent();
      if (!up.length || up.find('a[data-testid="hotel-card-name-link"]').length > 1) break;
      card = up;
    }
    const tokens: string[] = [];
    card.find("*").contents().each((_, node) => {
      if (node.type === "text") {
        const t = clean($(node).text());
        if (t) tokens.push(t);
      }
    });
    const prices: number[] = [];
    tokens.forEach((t, i) => {
      if (!/^from$/i.test(t) || !/^\$[\d,.]+/.test(tokens[i + 1] ?? "")) return;
      const product = [...tokens.slice(Math.max(0, i - 3), i)].reverse().find((x) => /[a-z]/i.test(x));
      if (product && /day\s*room/i.test(product)) prices.push(parseMoney(tokens[i + 1])!);
    });
    if (prices.length === 0) return;
    seen.add(slug);
    const place = tokens.map((t) => t.match(/^([A-Za-z .'-]+),\s*([A-Z]{2})$/)).find(Boolean);
    const scoreAt = tokens.findIndex((t, i) => /^\d{1,2}(?:\.\d)?$/.test(t) && Number(t) <= 10 && tokens.slice(i + 1, i + 5).includes("("));
    const reviews = scoreAt >= 0 ? tokens.slice(scoreAt + 1, scoreAt + 6).find((t) => /^[\d,]+$/.test(t)) : undefined;
    const url = `${new URL(RESORTPASS_LISTING_URL).origin}/hotels/${slug}?product_category=day+room`;
    listings.push({
      platform: "resortpass",
      platformHotelId: slug,
      name,
      url,
      city: place ? clean(place[1]) : undefined,
      state: place ? stateCode(place[2]) : undefined,
      rating: scoreAt >= 0 ? Math.round((Number(tokens[scoreAt]) / 2) * 100) / 100 : undefined,
      reviewCount: parseCount(reviews),
      slots: [],
      offers: [],
      fromPrice: minOf(prices),
      currency: "USD",
      labels: ["Day room"],
      capturedAt,
      via: "browser",
    });
  });
  return listings;
}

export function readResortPassHtmlPage(html: string, at: string): PageRead | undefined {
  const hasCards = /hotel-card-name-link/.test(html);
  // The title's "Top 15 Day Rooms" is not a count (New York's page shows 20 cards under it): the cards are.
  if (!hasCards && !/\bDay Rooms? in\b/i.test(html)) return undefined;
  return { hotels: parseResortPassHtml(html, at).map((l) => savedHotel("resortpass", l)) };
}

/** Nappr's page: hotel names only, and the count it states ("4 places in Philadelphia"). */
export function readNapprPage(html: string, at: string): { names: string[]; stated?: number } | undefined {
  const listings = parseNapprListing(html, at);
  const stated = parseCount(html.replace(/<[^>]+>/g, " ").match(/\b([\d,]+)\s+places?\s+in\b/i)?.[1]);
  if (listings.length === 0 && stated === undefined) return undefined;
  return { names: [...new Set(listings.map((l) => l.name))], stated };
}

/**
 * A block page or a challenge rather than a listing: an error status that sites use for bots, or the words such
 * pages show. Checked on the start of the page, where these notices sit.
 */
export function looksBlocked(status: number, html: string): boolean {
  if (status === 403 || status === 429) return true;
  const head = html.slice(0, 60_000).replace(/<script[\s\S]*?<\/script>/gi, " ");
  return /captcha|are you (a )?human|verify (that )?you are human|access denied|request blocked|unusual traffic|just a moment\.\.\.|attention required/i.test(
    head,
  );
}
