/**
 * Google Hotels through String's `googlehotels` site integration (needs a key). Two uses:
 * - Attributes for hotels we already know: star class, website, phone, Google rating.
 * - Whitespace: 3 to 5 star hotels in the priority zones that are on no day-use platform.
 *
 * Google is not a day-use platform, so its rows are not Listings. They come back as `GoogleHotel` records and the
 * pipeline either applies them to a matching Hotel or turns them into a whitespace candidate.
 * Docs: sites/googlehotels (search: query, checkIn, checkOut, hotelClass, limit; hotel: items, checkIn, checkOut).
 */
import { MIN_ROOM_PRICE } from "../../shared/constants";
import type { OvernightRate, ZoneId } from "../../shared/types";
import { detectBrand } from "../resolve/brands";
import { foldText, normalizeName } from "../resolve/normalize";
import type { StringClient } from "../types";
import { clean } from "./common";

export interface GoogleHotel {
  propertyToken: string;
  name: string;
  /** Google Hotels page for the property. */
  url: string;
  category?: string;
  stars?: number;
  rating?: number;
  reviewCount?: number;
  lat?: number;
  lng?: number;
  website?: string;
  phone?: string;
  address?: string;
  neighborhood?: string;
  /** The priority zone whose search found it. */
  zone: ZoneId;
  /** Read only to fill in a known hotel's website, phone and stars: never a whitespace candidate. */
  attributesOnly?: boolean;
  /** When an earlier crawl read this row. Unset for rows read by the current crawl. */
  capturedAt?: string;
}

/** Places Google Hotels resolves, one per priority zone. A phrase like "hotels near X" resolves to nothing. */
export const ZONE_QUERIES: { zone: ZoneId; query: string }[] = [
  { zone: "midtown", query: "Midtown Manhattan" },
  { zone: "penn", query: "Penn Station" },
  { zone: "fidi", query: "Financial District, Manhattan" },
  { zone: "jfk", query: "JFK Airport" },
  { zone: "lga", query: "LaGuardia Airport" },
];

interface Row {
  propertyToken?: string;
  name?: string;
  url?: string;
  kind?: string | null;
  category?: string | null;
  hotelClass?: number | null;
  rating?: number | null;
  reviewCount?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  website?: string | null;
  phone?: string | null;
  address?: string | null;
  neighborhood?: string | null;
}

const opt = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);

export function mapGoogleRows(rows: unknown, zone: ZoneId): GoogleHotel[] {
  if (!Array.isArray(rows)) return [];
  return (rows as Row[])
    .filter((r) => r && r.propertyToken && r.name && r.kind !== "vacationRental")
    .map((r) => ({
      propertyToken: r.propertyToken!,
      name: clean(r.name),
      url: r.url ?? `https://www.google.com/travel/hotels/entity/${r.propertyToken}`,
      category: opt(r.category),
      stars: opt(r.hotelClass),
      rating: opt(r.rating),
      reviewCount: opt(r.reviewCount),
      lat: opt(r.latitude),
      lng: opt(r.longitude),
      website: opt(r.website),
      phone: opt(r.phone),
      address: opt(r.address),
      neighborhood: opt(r.neighborhood),
      zone,
    }));
}

function nextDay(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** 3 to 5 star hotels around each priority zone, for one night from `date`. */
export async function searchPriorityZones(string: StringClient, date: string, maxQueries = 5): Promise<GoogleHotel[]> {
  const found = new Map<string, GoogleHotel>();
  for (const { zone, query } of ZONE_QUERIES.slice(0, maxQueries)) {
    const res = await string.integration<Row[]>("googlehotels", "search", {
      query,
      checkIn: date,
      checkOut: nextDay(date),
      hotelClass: [3, 4, 5],
      limit: 40,
    });
    for (const h of mapGoogleRows(res.data, zone)) if (!found.has(h.propertyToken)) found.set(h.propertyToken, h);
  }
  return [...found.values()];
}

/**
 * More places inside and around the priority zones. Google Hotels answers a place, not a hotel name or an address,
 * with about 40 hotels, each with its own website: the only dependable source of one. These rows only fill in
 * hotels we already know.
 */
export const NEIGHBOURHOOD_QUERIES = [
  "Times Square, Manhattan", "Hell's Kitchen, Manhattan", "Midtown East, Manhattan", "Murray Hill, Manhattan",
  "Herald Square, Manhattan", "Grand Central Terminal", "Chelsea, Manhattan", "Lower Manhattan",
  "Long Island City, Queens", "Jamaica, Queens", "East Elmhurst, Queens", "Flushing, Queens",
];

/** Hotels of any class around each neighbourhood, marked `attributesOnly`. A place that fails is passed over. */
export async function searchNeighbourhoods(string: StringClient, date: string, maxQueries = NEIGHBOURHOOD_QUERIES.length): Promise<GoogleHotel[]> {
  const found = new Map<string, GoogleHotel>();
  for (const query of NEIGHBOURHOOD_QUERIES.slice(0, maxQueries)) {
    const res = await string.integration<Row[]>("googlehotels", "search", { query, checkIn: date, checkOut: nextDay(date), limit: 40 });
    for (const h of mapGoogleRows(res.data, "other")) if (!found.has(h.propertyToken)) found.set(h.propertyToken, { ...h, attributesOnly: true });
  }
  return [...found.values()];
}

// ---------------------------------------------------------------------------------------------
// Tonight's rate: one night's offers from every booking site (googlehotels/hotel `offers[]`)
// ---------------------------------------------------------------------------------------------

/** The property token in a Google Hotels entity URL, the form the crawl keeps on a hotel's sources. */
export function tokenOf(url: string): string | undefined {
  return /google\.com\/travel\/hotels\/entity\/([A-Za-z0-9_-]+)/.exec(url)?.[1];
}

/** A hotel whose overnight rate is asked for. */
export interface OvernightTarget {
  hotelId: string;
  name: string;
  token: string;
  website?: string;
  /** Brand and parent names ("Moxy", "Marriott"): Google names a chain's own site after one of them. */
  brands?: string[];
}

/** What came back for one target: a rate, or why there is none. */
export interface OvernightRead {
  hotelId: string;
  rate?: OvernightRate;
  /** "no_rate": Google listed no priced offer for the night; "name_differs": the property is not this hotel. */
  missing?: "no_rate" | "name_differs" | "not_returned";
}

interface OfferRow {
  bookingSite?: string | null;
  pricePerNight?: number | null;
  link?: string | null;
  bookingLink?: string | null;
}

interface HotelRow extends Row {
  currency?: string | null;
  offers?: OfferRow[] | null;
}

function hostOf(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** Words that tell sibling properties of one brand apart: "Hampton Inn Times Square North" and "... South". */
const SIBLING_WORDS = new Set(["north", "south", "east", "west", "central"]);

/**
 * Google's property is this hotel when the names agree once filler is removed ("M Social Hotel New York Downtown"
 * and "M Social New York Downtown"), or every word of the shorter name is in the longer one. The crawl matches
 * Google rows to hotels by place as well as name, and a place match alone has paired two hotels on the same block.
 * Word containment alone would pair a brand's neighbours, so two names that carry different brands ("Hilton Garden
 * Inn Times Square Central" and "Hilton Times Square") or differ by a word such as "North" are not the same hotel.
 */
export function sameProperty(googleName: string, hotelName: string): boolean {
  const a = normalizeName(googleName);
  const b = normalizeName(hotelName);
  if (a === b) return true;
  const brandA = detectBrand(googleName).brand.name;
  const brandB = detectBrand(hotelName).brand.name;
  if (brandA && brandB && brandA !== brandB) return false;
  const [short, long] = [a.split(" "), b.split(" ")].sort((x, y) => x.length - y.length);
  if (short.length < 2 || !short.every((t) => long.includes(t))) return false;
  return !long.some((t) => SIBLING_WORDS.has(t) && !short.includes(t));
}

/**
 * The offer from the hotel's own website. Google names it after the property ("Best Western Premier Empire State
 * Hotel") or the chain ("Marriott"), and its booking link can be on the hotel's own domain.
 */
export function isOwnSite(offer: OfferRow, target: OvernightTarget, googleName: string): boolean {
  const site = offer.bookingSite?.trim();
  if (!site) return false;
  const key = normalizeName(site);
  if (key === normalizeName(googleName) || key === normalizeName(target.name)) return true;
  const folded = foldText(site).replace(/ com$/, "");
  if ((target.brands ?? []).some((b) => foldText(b) === folded)) return true;
  const own = hostOf(target.website);
  return !!own && hostOf(offer.bookingLink) === own;
}

const isRate = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n >= MIN_ROOM_PRICE;

/** One `hotel` row as the night's rate for `target`: the lowest priced offer, and the hotel's own site's if listed. */
export function overnightFromRow(row: HotelRow, target: OvernightTarget, date: string, capturedAt: string): OvernightRead {
  const googleName = clean(row.name ?? "");
  if (!sameProperty(googleName, target.name)) return { hotelId: target.hotelId, missing: "name_differs" };
  // Rows come back in dollars unless another currency is asked for; anything else is not compared with day prices.
  if ((row.currency ?? "USD") !== "USD") return { hotelId: target.hotelId, missing: "no_rate" };
  const offers = (row.offers ?? []).filter((o) => o.bookingSite && isRate(o.pricePerNight));
  if (offers.length === 0) return { hotelId: target.hotelId, missing: "no_rate" };
  // Ties go to the site Google lists first.
  const lowest = offers.reduce((best, o) => (o.pricePerNight! < best.pricePerNight! ? o : best));
  const own = offers.find((o) => isOwnSite(o, target, googleName));
  return {
    hotelId: target.hotelId,
    rate: {
      date,
      lowest: lowest.pricePerNight!,
      lowestSite: clean(lowest.bookingSite!),
      currency: "USD",
      ...(own ? { ownSite: { site: clean(own.bookingSite!), price: own.pricePerNight! } } : {}),
      sites: new Set(offers.map((o) => o.bookingSite)).size,
      url: row.url ?? `https://www.google.com/travel/hotels/entity/${target.token}`,
      capturedAt,
    },
  };
}

/**
 * Tonight's offers for up to 300 hotels in one call: check-in `date`, one night, two adults, US dollars. A hotel
 * Google does not return, prices for no site, or names differently is reported as missing, never guessed.
 */
export async function readOvernightRates(string: StringClient, targets: OvernightTarget[], date: string, capturedAt: string): Promise<OvernightRead[]> {
  const asked = targets.slice(0, 300);
  if (asked.length === 0) return [];
  const res = await string.integration<HotelRow[]>("googlehotels", "hotel", {
    items: asked.map((t) => t.token),
    checkIn: date,
    checkOut: nextDay(date),
  });
  if (!res.ok || !Array.isArray(res.data)) throw new Error(`Google Hotels answered ${res.status || "nothing"} for ${asked.length} hotels`);
  const byToken = new Map(res.data.filter((r) => r?.propertyToken).map((r) => [r.propertyToken!, r]));
  return asked.map((t) => {
    const row = byToken.get(t.token);
    return row ? overnightFromRow(row, t, date, capturedAt) : { hotelId: t.hotelId, missing: "not_returned" as const };
  });
}

/** Address and phone (the search rows have neither) for up to 300 properties in one call. */
export async function hotelDetails(string: StringClient, hotels: GoogleHotel[], date: string): Promise<GoogleHotel[]> {
  if (hotels.length === 0) return [];
  const res = await string.integration<Row[]>("googlehotels", "hotel", {
    items: hotels.slice(0, 300).map((h) => h.propertyToken),
    checkIn: date,
    checkOut: nextDay(date),
  });
  const byToken = new Map(mapGoogleRows(res.data, "other").map((d) => [d.propertyToken, d]));
  return hotels.map((h) => {
    const d = byToken.get(h.propertyToken);
    if (!d) return h;
    return {
      ...h,
      address: d.address ?? h.address,
      phone: d.phone ?? h.phone,
      neighborhood: d.neighborhood ?? h.neighborhood,
      website: h.website ?? d.website,
    };
  });
}
