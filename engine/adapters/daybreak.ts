/**
 * DayBreakHotels. The city page is server-rendered with its search state in `<script id="dbh-app-state">`:
 * `hotels.hotelsApiData[0].items` holds the 20 hotels of the page with every bookable package (check-in, check-out,
 * price, struck-through night price), and `hotels.hotelsMarkersApiData[0].items` the map markers of all results
 * (coordinates, stars, min price, earliest check-in and latest check-out). Page 2 is at `/new-york-city/2`.
 * The page's Markdown (cards with slot strings run together, "10AM-4PM9AM-2PM") is the fallback.
 */
import type { Listing, Offer } from "../../shared/types";
import { StringBudgetError, type StringClient } from "../types";
import { notReadText, readPage, type PageOptions } from "./pages";
import {
  type FailedPage,
  clean,
  failedPage,
  makeSlot,
  minOf,
  normalizeSlots,
  parseCount,
  parseMoney,
  parseRunTogetherSlots,
  uniqueListings,
  type CrawlOutput,
} from "./common";

export const DAYBREAK_ORIGIN = "https://www.daybreakhotels.com";
export const DAYBREAK_LISTING_URL = `${DAYBREAK_ORIGIN}/US/en-US/29/day-use-hotel-room/new-york-city`;

/** `cityUrl` defaults to New York; other cities' pages (`…/day-use-hotel-room/philadelphia-(pa)`) page the same way. */
export function daybreakListingUrl(page: number, cityUrl: string = DAYBREAK_LISTING_URL): string {
  return page === 1 ? cityUrl : `${cityUrl}/${page}`;
}

interface Package {
  day?: string;
  prices?: { actual?: number; night?: number };
  bookingAttributes?: { checkInTime?: string; checkOutTime?: string };
  packageAttributes?: { name?: string; macroCategoriesReferences?: string[] };
}

interface Item {
  id?: number;
  name?: string;
  address?: string;
  url?: string;
  stars?: number;
  postalCode?: string;
  minPrice?: number;
  rating?: { average?: number };
  city?: { name?: string };
  location?: { lat?: number; lng?: number };
  packages?: Package[];
}

interface Marker {
  id?: number;
  name?: string;
  latitude?: number;
  longitude?: number;
  stars?: number;
  minPrice?: number;
  minCheckin?: string;
  maxCheckout?: string;
}

export interface DaybreakPage {
  listings: Listing[];
  /** "39 properties found" */
  total: number;
  /** Hotels on this page with full package data (the rest are map markers only). */
  detailed: number;
}

function appState(html: string): Record<string, any> | undefined {
  const m = html.match(/<script[^>]*id="dbh-app-state"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]);
  } catch {
    return undefined;
  }
}

/** "New York City (NY)" → city and state. */
function cityState(text: string | undefined): { city?: string; state?: string } {
  const m = clean(text).match(/^(.*?)\s*\(([A-Z]{2})\)$/);
  return m ? { city: m[1], state: m[2] } : { city: clean(text) || undefined };
}

function packageOffer(p: Package): Offer | undefined {
  const slot = makeSlot(p.bookingAttributes?.checkInTime ?? "", p.bookingAttributes?.checkOutTime ?? "");
  const price = p.prices?.actual;
  // Overnight packages (check-out the next day) are not day slots, and makeSlot rejects them.
  if (!slot || typeof price !== "number") return undefined;
  return {
    slot,
    price,
    comparePrice: p.prices?.night,
    currency: "USD",
    roomName: p.packageAttributes?.name ? clean(p.packageAttributes.name) : undefined,
    date: p.day?.slice(0, 10),
  };
}

function itemListing(item: Item, capturedAt: string, cityUrl: string): Listing {
  const offers = (item.packages ?? [])
    .map(packageOffer)
    .filter((o): o is Offer => !!o)
    .sort((a, b) => a.slot.start.localeCompare(b.slot.start) || a.price - b.price);
  const { city, state } = cityState(item.city?.name);
  return {
    platform: "daybreak",
    platformHotelId: String(item.id),
    name: clean(item.name),
    url: item.url ? new URL(item.url, DAYBREAK_ORIGIN).href : cityUrl,
    address: item.address ? clean(item.address) : undefined,
    city,
    state,
    // Sometimes written "NY 11354".
    zip: item.postalCode?.match(/\b\d{5}\b/)?.[0],
    lat: item.location?.lat,
    lng: item.location?.lng,
    stars: item.stars || undefined,
    rating: item.rating?.average || undefined,
    slots: normalizeSlots(offers.map((o) => o.slot)),
    offers,
    fromPrice: minOf(offers.map((o) => o.price)) ?? item.minPrice,
    currency: "USD",
    capturedAt,
    via: "fetch",
  };
}

function markerListing(m: Marker, capturedAt: string, cityUrl: string): Listing {
  const window = makeSlot(m.minCheckin ?? "", m.maxCheckout ?? "");
  return {
    platform: "daybreak",
    platformHotelId: String(m.id),
    name: clean(m.name),
    url: cityUrl,
    lat: m.latitude,
    lng: m.longitude,
    stars: m.stars || undefined,
    slots: window ? [window] : [],
    offers: [],
    fromPrice: m.minPrice,
    currency: "USD",
    capturedAt,
    via: "fetch",
  };
}

/**
 * One listing page from its HTML. Hotels that appear only as map markers (on other pages) are included with what
 * the marker says; a later page's full card replaces them (see `crawlDaybreak`). Undefined if there is no app state.
 * `cityUrl` (default New York) is the city page itself: map-marker hotels, which have no page of their own, link to it.
 */
export function parseDaybreakHtml(html: string, capturedAt: string, cityUrl: string = DAYBREAK_LISTING_URL): DaybreakPage | undefined {
  const hotels = appState(html)?.hotels;
  const page = hotels?.hotelsApiData?.[0];
  if (!page || !Array.isArray(page.items)) return undefined;
  const items = (page.items as Item[]).filter((i) => typeof i.id === "number" && i.name);
  const markers = ((hotels.hotelsMarkersApiData?.[0]?.items ?? []) as Marker[]).filter((m) => typeof m.id === "number" && m.name);
  const detailedIds = new Set(items.map((i) => String(i.id)));
  const listings = [
    ...markers.filter((m) => !detailedIds.has(String(m.id))).map((m) => markerListing(m, capturedAt, cityUrl)),
    ...items.map((i) => itemListing(i, capturedAt, cityUrl)),
  ];
  // `totalItems` is the page size; the result count is `totalResultsCountFromBeApi`.
  const total = Number(page.totalResultsCountFromBeApi) || Math.max(markers.length, items.length);
  return { listings, total, detailed: items.length };
}

/**
 * Cards from the page's Markdown, the fallback when the HTML has no app state. A card is the `## Name` link block;
 * its slots run together ("10AM-2:30PM12PM-4:30PM"), and with a discount the struck-through night price comes
 * before the day price. The Markdown has no hotel id, so the URL slug stands in for it.
 */
export function parseDaybreakMarkdown(markdown: string, capturedAt: string): DaybreakPage {
  const total = parseCount(markdown.match(/(\d+)\s+properties found/)?.[1]) ?? 0;
  const listings: Listing[] = [];
  // Link targets escape parentheses: ".../day-use-New-York-City-\(NY\)/...".
  const cardRe = /\[\s*##\s+([^\n]+?)\s*\]\(((?:\\\)|[^\s)])+)[^)]*\)([\s\S]*?)(?=\n-\s+!\[|\n##\s|$)/g;
  for (const m of markdown.matchAll(cardRe)) {
    const [, rawName, rawUrl, body] = m;
    const url = rawUrl.replace(/\\([()])/g, "$1");
    const prices = [...body.matchAll(/^\$([\d,]+(?:\.\d+)?)\s*$/gm)].map((p) => parseMoney(p[1]));
    const rating = body.match(/^(\d(?:\.\d+)?)\/5\s*$/m)?.[1];
    listings.push({
      platform: "daybreak",
      platformHotelId: new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? clean(rawName),
      name: clean(rawName),
      url,
      ...cityStateFromCard(body),
      rating: rating ? Number(rating) : undefined,
      slots: normalizeSlots(parseRunTogetherSlots(body.match(/Occupancy Time\s*\n([^\n]+)/)?.[1] ?? "")),
      offers: [],
      fromPrice: prices.at(-1),
      currency: "USD",
      capturedAt,
      via: "fetch",
    });
  }
  return { listings, total, detailed: listings.length };
}

function cityStateFromCard(body: string): { city?: string; state?: string } {
  const line = body
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /\([A-Z]{2}\)$/.test(l));
  return line ? cityState(line) : {};
}

/**
 * Both pages of the New York listing (39 properties, 20 a page). Each page is tried up to three times (page 1 as
 * HTML, then as Markdown); later pages still missing after that are reported in `paged`. Page 1's map lists every
 * result, so with page 1 read as HTML a failed later page loses per-slot prices but no hotel.
 */
export async function crawlDaybreak(string: StringClient, capturedAt: string, opts: PageOptions = {}): Promise<CrawlOutput> {
  // HTML without app state is a layout change, not a hiccup: go straight to the Markdown.
  const first = await readPage(string, { url: daybreakListingUrl(1) }, (res) => parseDaybreakHtml(res.body, capturedAt), {
    ...opts,
    retryUnreadable: false,
  });
  if (first.budget && first.tries === 0) throw new StringBudgetError();
  let page1 = first.value;
  let source = "page data";
  if (!page1) {
    const md = await readPage(string, { url: daybreakListingUrl(1), format: "markdown" }, (res) => parseDaybreakMarkdown(res.body, capturedAt), opts);
    if (!md.value) {
      const read = { tries: first.tries + md.tries, status: md.status || first.status, budget: md.budget, late: md.late };
      throw new Error(`DayBreakHotels page 1 ${notReadText(read)}`);
    }
    page1 = md.value;
    source = "Markdown";
  }
  const listings = [...page1.listings];
  const ids: (string[] | undefined)[] = [page1.listings.map((l) => l.platformHotelId)];
  const failed: FailedPage[] = [];
  const pages = Math.min(Math.max(1, Math.ceil(page1.total / 20)), 10);
  for (let page = 2; page <= pages; page++) {
    const read = await readPage(string, { url: daybreakListingUrl(page) }, (res) => parseDaybreakHtml(res.body, capturedAt), opts);
    // Later pages carry full cards for hotels page 1 only had as map markers; keep the fuller record.
    const cards = read.value?.listings.filter((l) => l.url !== DAYBREAK_LISTING_URL);
    ids.push(cards?.map((l) => l.platformHotelId));
    if (cards) listings.push(...cards);
    else failed.push(failedPage(page, read));
  }
  const unique = uniqueListings(listings);
  const withSlots = unique.filter((l: Listing) => l.offers.length > 0).length;
  const read = failed.length ? " read" : "";
  return {
    listings: unique,
    detail: `${unique.length} of ${page1.total} hotels${read} across ${pages} pages from ${source}; ${withSlots} with per-slot prices`,
    // The map is in the page data only, not in the Markdown.
    paged: { pages, failed, ids, complete: source === "page data" && uniqueListings(page1.listings).length >= page1.total },
  };
}
