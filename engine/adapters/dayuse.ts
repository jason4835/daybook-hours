/**
 * Dayuse (most important competitor). Read with a plain String Fetch: the pages are server-rendered Next.js, and
 * everything is in `<script id="__NEXT_DATA__">`.
 * - City listing, 50 hotels a page: `props.pageProps.prefetchedHotels.{hotels[], pagination}`.
 * - Hotel page: `props.pageProps.hotel` (address) and the dehydrated `["rate-plans", id, …]` query (per-slot offers).
 * Only the fields named below are read. Commission fields on the hotel page are never read or stored.
 */
import type { Listing, Offer, TimeSlot } from "../../shared/types";
import { StringBudgetError, type StringClient, type StringFetchResult } from "../types";
import { clean, makeSlot, normalizeSlots, parseSlotRange, stateCode, uniqueListings, failedPage, type CrawlOutput, type FailedPage } from "./common";
import { notReadText, readPage, type PageOptions } from "./pages";

export const DAYUSE_ORIGIN = "https://www.dayuse.com";
export const DAYUSE_LISTING_URL = `${DAYUSE_ORIGIN}/s/united-states/new-york`;

interface Money {
  amount?: number;
  currency?: string;
  subunitDivisor?: number;
}

interface DayuseCard {
  id?: number;
  name?: string;
  slug?: string;
  starRating?: number;
  review?: { globalAverageRating?: number; count?: number };
  city?: string;
  position?: { lat?: number; lon?: number };
  offerAvailabilities?: { timeslots?: { startHour?: string; endHour?: string }[] };
  pricingInformation?: { minimumOfferPrice?: Money; comparativePrice?: Money };
  chain?: string | null;
  group?: string | null;
  breadcrumb?: { name?: string }[];
}

export interface DayusePage {
  listings: Listing[];
  page: number;
  lastPage: number;
  total: number;
}

/**
 * Dayuse's default order ("Popularity") is personalised per visitor, so consecutive pages fetched as separate
 * visitors overlap and miss hotels (a first crawl saw 190 of 235). Sorting by distance is deterministic, which
 * makes the pages a clean partition of the listing.
 */
export function dayuseListingUrl(page: number, cityUrl: string = DAYUSE_LISTING_URL): string {
  return `${cityUrl}?sort=distanceAsc&page=${page}`;
}

export function dayuseHotelUrl(slug: string): string {
  return `${DAYUSE_ORIGIN}/hotels/${slug}`;
}

function nextData(html: string): Record<string, any> | undefined {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]);
  } catch {
    return undefined;
  }
}

function money(m: Money | undefined): number | undefined {
  if (!m || typeof m.amount !== "number") return undefined;
  return m.amount / (m.subunitDivisor || 100);
}

/** Dayuse writes raw hours as "10:0". */
function rawSlot(t: { startHour?: string; endHour?: string }): TimeSlot | undefined {
  return t.startHour && t.endHour ? makeSlot(t.startHour, t.endHour) : undefined;
}

/** Breadcrumb is Home > Country > State > (County >) City/Borough > … */
function placeFromBreadcrumb(crumbs: { name?: string }[] | undefined): { state?: string; city?: string } {
  const names = (crumbs ?? []).map((c) => clean(c.name));
  const state = stateCode(names[2]);
  const countyAt = names.findIndex((n) => / County$/.test(n));
  const city = names[countyAt >= 0 ? countyAt + 1 : 3];
  return { state, city: city || undefined };
}

/** One listing page. Returns undefined when the page has no listing data (blocked, or the layout changed). */
export function parseDayuseListing(html: string, capturedAt: string): DayusePage | undefined {
  const data = nextData(html)?.props?.pageProps?.prefetchedHotels;
  if (!data || !Array.isArray(data.hotels)) return undefined;
  const listings: Listing[] = [];
  for (const h of data.hotels as DayuseCard[]) {
    if (typeof h.id !== "number" || !h.name || !h.slug) continue;
    const { state, city } = placeFromBreadcrumb(h.breadcrumb);
    const price = money(h.pricingInformation?.minimumOfferPrice);
    const rating = h.review?.globalAverageRating;
    listings.push({
      platform: "dayuse",
      platformHotelId: String(h.id),
      name: clean(h.name),
      url: dayuseHotelUrl(h.slug),
      city,
      state,
      neighborhood: h.city ? clean(h.city) : undefined,
      lat: h.position?.lat,
      lng: h.position?.lon,
      stars: h.starRating || undefined,
      rating: rating ? rating : undefined,
      reviewCount: rating ? h.review?.count : undefined,
      chain: h.chain ?? undefined,
      group: h.group ?? undefined,
      slots: normalizeSlots((h.offerAvailabilities?.timeslots ?? []).map(rawSlot).filter((s): s is TimeSlot => !!s)),
      offers: [],
      fromPrice: price,
      currency: h.pricingInformation?.minimumOfferPrice?.currency ?? "USD",
      capturedAt,
      via: "fetch",
    });
  }
  const pagination = data.pagination ?? {};
  return {
    listings,
    page: Number(pagination.page) || 1,
    lastPage: Number(pagination.lastPage) || 1,
    total: Number(pagination.total) || listings.length,
  };
}

export interface DayuseHotelDetail {
  platformHotelId: string;
  address?: string;
  zip?: string;
  rating?: number;
  reviewCount?: number;
  slots: TimeSlot[];
  offers: Offer[];
}

interface RateOffer {
  type?: string;
  timeslot?: string;
  duration?: number;
  name?: string;
  pricingInformation?: { offerPrice?: Money; offerPriceWithoutBookingFees?: Money; comparativePrice?: Money };
}

/** A hotel page: street address and the exact price of every bookable window. */
export function parseDayuseHotel(html: string, date?: string): DayuseHotelDetail | undefined {
  const props = nextData(html)?.props?.pageProps;
  const hotel = props?.hotel;
  if (!hotel || typeof hotel.id !== "number") return undefined;
  const queries: { queryKey?: unknown[]; state?: { data?: any } }[] = props.dehydratedState?.queries ?? [];
  const ratePlans = queries.find((q) => q.queryKey?.[0] === "rate-plans" && q.queryKey?.[1] === hotel.id)?.state?.data;
  const availability = ratePlans?.offerAvailabilities ?? {};

  const offers: Offer[] = [];
  for (const o of (availability.offers ?? []) as RateOffer[]) {
    if (!o.type?.startsWith("dayuse") || !o.timeslot) continue;
    const slot = parseSlotRange(o.timeslot);
    const price = money(o.pricingInformation?.offerPrice);
    if (!slot || price === undefined) continue;
    offers.push({
      slot: o.duration ? { ...slot, durationMin: o.duration } : slot,
      price,
      priceBeforeFees: money(o.pricingInformation?.offerPriceWithoutBookingFees),
      comparePrice: money(o.pricingInformation?.comparativePrice),
      currency: o.pricingInformation?.offerPrice?.currency ?? "USD",
      roomName: o.name ? clean(o.name) : undefined,
      date,
    });
  }
  offers.sort((a, b) => a.slot.start.localeCompare(b.slot.start) || a.price - b.price);

  const rawSlots: TimeSlot[] = (availability.rawTimeslots ?? []).map(rawSlot).filter((s: TimeSlot | undefined) => !!s);
  const rating = hotel.review?.globalAverageRating;
  return {
    platformHotelId: String(hotel.id),
    address: typeof hotel.address === "string" ? clean(hotel.address.replace(/,\s*USA$/, "")) : undefined,
    zip: typeof hotel.postalCode === "string" ? hotel.postalCode.trim() : undefined,
    rating: rating ? rating : undefined,
    reviewCount: rating ? hotel.review?.count : undefined,
    slots: normalizeSlots([...rawSlots, ...offers.map((o) => o.slot)]),
    offers,
  };
}

/** The listing with what its hotel page adds. Its `fromPrice` becomes the cheapest exact offer when there is one. */
export function applyDayuseDetail(listing: Listing, detail: DayuseHotelDetail): Listing {
  const cheapest = detail.offers.reduce<number | undefined>((min, o) => (min === undefined || o.price < min ? o.price : min), undefined);
  return {
    ...listing,
    address: detail.address ?? listing.address,
    zip: detail.zip ?? listing.zip,
    rating: detail.rating ?? listing.rating,
    reviewCount: detail.reviewCount ?? listing.reviewCount,
    slots: normalizeSlots([...listing.slots, ...detail.slots]),
    offers: detail.offers,
    fromPrice: cheapest ?? listing.fromPrice,
  };
}

/**
 * Every page of the New York listing (5 pages, 235 hotels on Dec 11). A page that fails is tried up to three times;
 * pages still missing after that are reported in `paged` for the pipeline to carry forward. Page 1 failing fails the
 * crawl, since without it the number of pages is unknown.
 */
export async function crawlDayuse(string: StringClient, capturedAt: string, opts: PageOptions = {}): Promise<CrawlOutput> {
  const parse = (res: StringFetchResult) => parseDayuseListing(res.body, capturedAt);
  const first = await readPage(string, { url: dayuseListingUrl(1) }, parse, opts);
  const page1 = first.value;
  if (!page1) {
    if (first.budget && first.tries === 0) throw new StringBudgetError();
    throw new Error(`Dayuse page 1 ${notReadText(first)}`);
  }

  const listings = [...page1.listings];
  const ids: (string[] | undefined)[] = [page1.listings.map((l) => l.platformHotelId)];
  const failed: FailedPage[] = [];
  const pages = Math.min(page1.lastPage, 20);
  for (let page = 2; page <= pages; page++) {
    const read = await readPage(string, { url: dayuseListingUrl(page) }, parse, opts);
    ids.push(read.value?.listings.map((l) => l.platformHotelId));
    if (read.value) listings.push(...read.value.listings);
    else failed.push(failedPage(page, read));
  }
  const unique = uniqueListings(listings);
  const read = failed.length ? " read" : "";
  return {
    listings: unique,
    detail: `${unique.length} of ${page1.total} hotels${read} across ${page1.lastPage} pages`,
    paged: { pages, failed, ids, ordered: true },
  };
}

/** One hotel page, for per-slot prices. Undefined when the page could not be read. */
export async function crawlDayuseHotel(
  string: StringClient,
  listing: Listing,
  date: string,
): Promise<DayuseHotelDetail | undefined> {
  const res = await string.fetch({ url: listing.url });
  const detail = res.ok ? parseDayuseHotel(res.body, date) : undefined;
  // A retired hotel URL can redirect to another hotel; never attach that one's prices.
  return detail?.platformHotelId === listing.platformHotelId ? detail : undefined;
}
