/**
 * BYHOURS, read in a String Browser session (the site sits behind AWS WAF). The rendered list is the tested source:
 * each hotel is an `li` holding `a[data-row-link]` (href `/en/da-vinci-hotel-29328.html`, the trailing number is
 * the id), one `star-solid` icon per star, the name in `[data-row-text]`, then "3 h", "11:30 → 14:30" and
 * "From $79.05" for the check-in the page preselects.
 *
 * The list renders about 8 rows and does not load the rest on scroll in a headless session. The page itself also
 * calls `/api/search` (every hotel with availability for its date, with check-in times per stay length and prices)
 * and `/api/hotels-by-destination` (every BYHOURS hotel in the destination, available or not). Those responses are
 * read passively as the page makes them (never requested, replayed or changed), scrubbed, and the search response
 * is the primary source: id, name, street, ZIP, coordinates, stars, windows, prices. DOM rows are the cross-check and
 * the fallback, merged by the site's id, then by normalised name. Seen on Dec 11: `data.search.hotels[]` with `id`,
 * `name`, `address` (one localised string), `latitude`/`longitude` (strings), `stars.abbr` ("****"), `slug`,
 * `pack_min_price[hours].price`, `checkin_times[hours]["HH:MM"]`, `rooms[id].packs[hours].price` and
 * `rooms[id].checkin_times[hours]`. Any other shape adds nothing and never fails the step.
 */
import * as cheerio from "cheerio";
import { MAX_STAY_HOURS } from "../../shared/constants";
import type { Listing, Offer, TimeSlot } from "../../shared/types";
import { normalizeName } from "../resolve/normalize";
import { scrubCommission, scrubCommissionDeep } from "../string/scrub";
import type { StringClient } from "../types";
import { clean, formatClock, parseClock, parseMoney, parseSlotRange, type BrowserCrawlOptions, type CrawlOutput } from "./common";

export const BYHOURS_ORIGIN = "https://www.byhours.com";
export const BYHOURS_LISTING_URL = `${BYHOURS_ORIGIN}/en/new-york-city-527826d.html`;
const API_PATH = /\/api\/(search|hotels-by-destination)\b/;

export function parseByhoursDom(html: string, capturedAt: string): Listing[] {
  const $ = cheerio.load(html);
  const listings: Listing[] = [];
  $("a[data-row-link]").each((_, el) => {
    const link = $(el);
    const href = link.attr("href") ?? "";
    const id = href.match(/-(\d+)\.html/)?.[1];
    const name = clean(link.find("[data-row-text]").first().text());
    if (!id || !name) return;
    const row = link.closest("li");
    const text = clean(row.text());
    const window = text.match(/(\d{1,2}:\d{2})\s*→\s*(\d{1,2}:\d{2})/);
    const slot = window ? parseSlotRange(`${window[1]} - ${window[2]}`) : undefined;
    const stars = link.find('[class*="star-solid"]').length;
    listings.push({
      platform: "byhours",
      platformHotelId: id,
      name,
      url: new URL(href, BYHOURS_ORIGIN).href,
      city: clean(link.find(".text-neutral-500").first().text()) || undefined,
      stars: stars || undefined,
      slots: slot ? [slot] : [],
      offers: [],
      fromPrice: parseMoney(text.match(/From\s*\$\s*([\d,]+(?:\.\d+)?)/)?.[1]),
      currency: "USD",
      capturedAt,
      via: "browser",
    });
  });
  return listings;
}

/** The total the page states ("View the 12 hotels available in New York"), which can exceed the rows rendered. */
export function byhoursStatedTotal(html: string): number | undefined {
  const m = cheerio.load(html).root().text().match(/View the ([\d,]+) hotels? available/i);
  const n = m ? Number(m[1].replace(/,/g, "")) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** "8 of 12 hotels (the rest load on scroll)" when the page says it has more than it rendered. */
export function byhoursDetail(html: string, rows: number): string {
  const total = byhoursStatedTotal(html);
  return total !== undefined && total > rows ? `${rows} of ${total} hotels (the rest load on scroll)` : `${rows} hotels`;
}

type Extra = Pick<Listing, "lat" | "lng" | "address" | "rating" | "reviewCount" | "zip">;

function num(...values: unknown[]): number | undefined {
  for (const v of values) {
    const n = typeof v === "string" ? Number(v) : v;
    if (typeof n === "number" && Number.isFinite(n)) return n;
  }
  return undefined;
}

function str(...values: unknown[]): string | undefined {
  for (const v of values) if (typeof v === "string" && v.trim()) return clean(v);
  return undefined;
}

/** What one API hotel object can add, whatever its exact field names turn out to be. */
function extraFrom(o: Record<string, any>): Extra {
  const loc = o.location ?? o.geo ?? o.coordinates ?? {};
  const address = typeof o.address === "object" && o.address ? o.address : {};
  const rawRating = num(o.rating, o.score, o.review_score, o.reviewScore, o.reviews_average, o.average_rating);
  return {
    lat: num(o.latitude, o.lat, loc.latitude, loc.lat),
    lng: num(o.longitude, o.lng, o.lon, loc.longitude, loc.lng, loc.lon),
    address: str(o.address, address.street, address.line1, address.address),
    zip: str(o.zip, o.postal_code, o.postalCode, address.zip, address.postal_code, address.postalCode),
    // Normalized to 0..5: a score above 5 is read as out of 10.
    rating: rawRating === undefined ? undefined : rawRating > 5 && rawRating <= 10 ? rawRating / 2 : rawRating <= 5 ? rawRating : undefined,
    reviewCount: num(o.reviews_count, o.reviewsCount, o.review_count, o.reviewCount, o.num_reviews),
  };
}

/** Hotel-like objects (an id and a name) anywhere in the captured JSON, keyed by id. */
export function byhoursApiExtras(payloads: unknown[]): Map<string, Extra> {
  const extras = new Map<string, Extra>();
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== "object" || depth > 8 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const v of value) visit(v, depth + 1);
      return;
    }
    const o = value as Record<string, any>;
    const id = num(o.id, o.hotel_id, o.hotelId);
    if (id !== undefined && typeof o.name === "string") {
      const extra = extraFrom(o);
      const defined = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined)) as Extra;
      extras.set(String(id), { ...extras.get(String(id)), ...defined });
    }
    for (const v of Object.values(o)) visit(v, depth + 1);
  };
  try {
    for (const p of payloads) visit(p, 0);
  } catch {
    // Defensive by design: the shapes are unverified.
  }
  return extras;
}

/** "Da Vinci Hotel, 244 West 56th Street, Nueva York, Nueva York 10019, Estados Unidos…" -> street and ZIP. */
export function byhoursAddress(text: unknown, name: string): { address?: string; zip?: string } {
  if (typeof text !== "string" || !text.trim()) return {};
  const parts = text.split(/\s*,\s*/).map(clean).filter(Boolean);
  const rest = parts.filter((p) => normalizeName(p) !== normalizeName(name));
  const street = rest.find((p) => /^\d/.test(p)) ?? rest[0];
  return { address: street || undefined, zip: text.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1] };
}

function isRecord(v: unknown): v is Record<string, any> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Check-in times ({ "11:00": true }) for a stay of `hours`, as windows. */
function windowsFor(times: unknown, hours: number): TimeSlot[] {
  if (!isRecord(times)) return [];
  const out: TimeSlot[] = [];
  for (const [time, open] of Object.entries(times)) {
    const start = parseClock(time);
    if (open !== true || start === undefined || start >= 24 * 60) continue;
    const end = (start + hours * 60) % (24 * 60);
    out.push({ start: formatClock(start), end: end === 0 ? "24:00" : formatClock(end), durationMin: hours * 60 });
  }
  return out;
}

/** Stay lengths (hours) a hotel object offers: the keys of its check-in times, day stays only. */
function stayHours(o: Record<string, any>): number[] {
  const keys = new Set<string>([...Object.keys(isRecord(o.checkin_times) ? o.checkin_times : {}), ...Object.keys(isRecord(o.pack_min_price) ? o.pack_min_price : {})]);
  return [...keys].map(Number).filter((h) => Number.isInteger(h) && h > 0 && h <= MAX_STAY_HOURS).sort((a, b) => a - b);
}

function sortedSlots(slots: TimeSlot[]): TimeSlot[] {
  const seen = new Map<string, TimeSlot>();
  for (const s of slots) seen.set(`${s.start}-${s.end}`, s);
  return [...seen.values()].sort((a, b) => a.start.localeCompare(b.start) || a.durationMin - b.durationMin);
}

/** One listing per hotel in the page's own `/api/search` responses. Unknown shapes give nothing. */
export function byhoursSearchListings(captured: { url?: string; body: unknown }[] | unknown[], capturedAt: string): Listing[] {
  const out = new Map<string, Listing>();
  for (const item of captured) {
    const wrapped = isRecord(item) && "body" in item;
    const body = wrapped ? (item as { body: unknown }).body : item;
    const url = wrapped ? (item as { url?: string }).url : undefined;
    const date = typeof url === "string" ? /[?&]date=(\d{4}-\d{2}-\d{2})/.exec(url)?.[1] : undefined;
    const hotels = isRecord(body) && isRecord(body.data) && isRecord(body.data.search) ? body.data.search.hotels : undefined;
    if (!Array.isArray(hotels)) continue;
    for (const h of hotels) {
      try {
        if (!isRecord(h)) continue;
        const id = num(h.id);
        const name = str(h.name);
        if (id === undefined || !name) continue;
        const hours = stayHours(h);
        const slots = sortedSlots(hours.flatMap((n) => windowsFor(h.checkin_times?.[n], n)));
        const offers = new Map<string, Offer>();
        for (const room of isRecord(h.rooms) ? Object.values(h.rooms) : []) {
          if (!isRecord(room)) continue;
          for (const n of hours) {
            const price = num(room.packs?.[n]?.price);
            if (price === undefined || price <= 0) continue;
            for (const slot of windowsFor(room.checkin_times?.[n], n)) {
              const key = `${slot.start}-${slot.end}`;
              if ((offers.get(key)?.price ?? Number.POSITIVE_INFINITY) <= price) continue;
              offers.set(key, { slot, price, currency: "USD", roomName: str(room.info?.name), ...(date ? { date } : {}) });
            }
          }
        }
        const prices = hours.map((n) => num(h.pack_min_price?.[n]?.price)).filter((p): p is number => p !== undefined && p > 0);
        const stars = typeof h.stars?.abbr === "string" ? (h.stars.abbr.match(/\*/g) ?? []).length : num(h.stars?.order);
        const lat = num(h.latitude);
        const lng = num(h.longitude);
        const slug = str(h.slug);
        const listing: Listing = {
          platform: "byhours",
          platformHotelId: String(id),
          name,
          url: slug ? `${BYHOURS_ORIGIN}/en/${slug}-${id}.html` : BYHOURS_LISTING_URL,
          ...byhoursAddress(h.address, name),
          city: str(h.city),
          lat: lat !== undefined && Math.abs(lat) <= 90 && lat !== 0 ? lat : undefined,
          lng: lng !== undefined && Math.abs(lng) <= 180 && lng !== 0 ? lng : undefined,
          stars: stars && stars >= 1 && stars <= 5 ? stars : undefined,
          slots,
          offers: [...offers.values()].sort((a, b) => a.slot.start.localeCompare(b.slot.start) || a.slot.durationMin - b.slot.durationMin),
          fromPrice: prices.length ? Math.min(...prices) : undefined,
          currency: "USD",
          capturedAt,
          via: "browser",
        };
        for (const k of Object.keys(listing) as (keyof Listing)[]) if (listing[k] === undefined) delete listing[k];
        out.set(String(id), listing);
      } catch {
        // One odd hotel object never costs the others.
      }
    }
  }
  return [...out.values()];
}

export interface ByhoursParse {
  listings: Listing[];
  /** Hotels found in the page's own data responses. */
  fromData: number;
  /** Rows rendered in the list. */
  rendered: number;
  /** Rows rendered in the list that the data responses do not have. */
  domOnly: number;
}

/**
 * Data responses first, DOM rows as cross-check and fallback: a hotel in both keeps the data's fields and fills gaps
 * from its row; a row the data lacks is kept as it is. Matched by the site's id, then by normalised name.
 */
export function mergeByhours(dom: Listing[], data: Listing[]): ByhoursParse {
  const byId = new Map(dom.map((l) => [l.platformHotelId, l]));
  const byName = new Map(dom.map((l) => [normalizeName(l.name), l]));
  const used = new Set<Listing>();
  const listings = data.map((d) => {
    const row = byId.get(d.platformHotelId) ?? byName.get(normalizeName(d.name));
    if (!row || used.has(row)) return d;
    used.add(row);
    return {
      ...row,
      ...d,
      url: row.platformHotelId === d.platformHotelId ? row.url : d.url,
      city: row.city ?? d.city,
      slots: d.slots.length ? d.slots : row.slots,
      offers: d.offers.length ? d.offers : row.offers,
      fromPrice: d.fromPrice ?? row.fromPrice,
      stars: d.stars ?? row.stars,
      rating: d.rating ?? row.rating,
      reviewCount: d.reviewCount ?? row.reviewCount,
    };
  });
  const domOnly = dom.filter((l) => !used.has(l));
  return { listings: [...listings, ...domOnly], fromData: data.length, rendered: dom.length, domOnly: domOnly.length };
}

/** "11 of 11 hotels: 11 from the page's own data responses, 8 rendered in its list". */
export function byhoursMergeDetail(html: string, parsed: ByhoursParse): string {
  const n = parsed.listings.length;
  if (parsed.fromData === 0) return byhoursDetail(html, n);
  const total = Math.max(byhoursStatedTotal(html) ?? 0, n);
  const extra = parsed.domOnly ? `, ${parsed.domOnly} only in the list` : "";
  return `${n} of ${total} hotels: ${parsed.fromData} from the page's own data responses, ${parsed.rendered} rendered in its list${extra}`;
}

/** Every hotel: the page's own search responses first, then the rendered rows (enriched by id) as the fallback. */
export function parseByhoursAll(html: string, apiPayloads: unknown[], capturedAt: string): ByhoursParse {
  let data: Listing[] = [];
  try {
    data = byhoursSearchListings(apiPayloads, capturedAt);
  } catch {
    data = [];
  }
  return mergeByhours(parseByhoursRows(html, apiPayloads.map((p) => (isRecord(p) && "body" in p ? p.body : p)), capturedAt), data);
}

function shortDate(date: string | undefined): string | undefined {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/**
 * No-key fallback: the saved page and the data response it loaded (a JSON text `{ url, capturedOn, body }`, scrubbed
 * again here), through the same merge as the live crawl. The detail says where the hotels came from and, when the
 * response names one, the stay date its hours and prices are for. A missing or unreadable response gives the page alone.
 */
export function parseSavedByhours(html: string, dataText: string | undefined, capturedAt: string): { listings: Listing[]; detail: string } {
  let saved: { url?: string; capturedOn?: string; body?: unknown } | undefined;
  try {
    const parsed: unknown = dataText ? JSON.parse(scrubCommission(dataText)) : undefined;
    if (isRecord(parsed) && "body" in parsed) saved = parsed as typeof saved;
  } catch {
    saved = undefined;
  }
  const merged = parseByhoursAll(html, saved ? [{ url: saved.url, body: saved.body }] : [], capturedAt);
  const n = merged.listings.length;
  if (!saved || merged.fromData === 0) return { listings: merged.listings, detail: `${byhoursDetail(html, n)} from the saved page` };
  const total = Math.max(byhoursStatedTotal(html) ?? 0, n);
  const captured = shortDate(saved.capturedOn ?? capturedAt.slice(0, 10));
  const stay = shortDate(typeof saved.url === "string" ? /[?&]date=(\d{4}-\d{2}-\d{2})/.exec(saved.url)?.[1] : undefined);
  const when = [captured ? `captured ${captured}` : "", stay && stay !== captured ? `hours and prices for stays on ${stay}` : ""].filter(Boolean).join("; ");
  const only = merged.domOnly ? `; ${merged.domOnly} only on the page` : "";
  return {
    listings: merged.listings,
    detail: `${n} of ${total} hotels from the saved page and its saved data response${when ? ` (${when})` : ""}${only}`,
  };
}

export function parseByhours(html: string, apiPayloads: unknown[], capturedAt: string): Listing[] {
  return parseByhoursAll(html, apiPayloads, capturedAt).listings;
}

/** The rendered list, enriched with anything the captured API responses add for the same ids. */
export function parseByhoursRows(html: string, apiPayloads: unknown[], capturedAt: string): Listing[] {
  const extras = byhoursApiExtras(apiPayloads);
  return parseByhoursDom(html, capturedAt).map((l) => {
    const extra = extras.get(l.platformHotelId);
    if (!extra) return l;
    // Destination responses give one localised string ("Hotel, 244 West 56th Street, Nueva York, … 10019, …").
    const split = extra.address?.includes(",") ? byhoursAddress(extra.address, l.name) : { address: extra.address };
    return {
      ...l,
      lat: extra.lat ?? l.lat,
      lng: extra.lng ?? l.lng,
      address: split.address ?? l.address,
      zip: extra.zip ?? split.zip ?? l.zip,
      rating: extra.rating ?? l.rating,
      reviewCount: extra.reviewCount ?? l.reviewCount,
    };
  });
}

export interface ByhoursCrawlOptions extends BrowserCrawlOptions {
  /** Dev only (scripts/browser-check.ts --dump): receives the captured responses, already scrubbed. */
  onPayloads?: (payloads: { url: string; body: unknown }[]) => void | Promise<void>;
}

export async function crawlByhours(string: StringClient, opts: ByhoursCrawlOptions): Promise<CrawlOutput> {
  return string.browser({ label: "BYHOURS NYC listing", timeout: "4m", onSession: opts.onSession }, async ({ page }) => {
    // Passive only: the responses the page requests on its own are read, never requested, replayed or changed.
    const pending: Promise<{ url: string; body: unknown }>[] = [];
    page.on("response", (res) => {
      if (res.ok() && API_PATH.test(new URL(res.url()).pathname)) {
        pending.push(
          res
            .json()
            .catch(() => undefined)
            .then((body) => ({ url: res.url(), body: body === undefined ? undefined : scrubCommissionDeep(body) })),
        );
      }
    });
    await page.goto(BYHOURS_LISTING_URL, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("a[data-row-link]", { timeout: 30_000 });
    // The page renders about 8 rows and loads the rest on scroll: scroll until the row count stops growing
    // (bounded), still collecting the API responses the scrolling triggers.
    // The rows may sit in their own scrolling pane, so bring the last row into view, wheel over it, and scroll the
    // window to the bottom as well.
    const rows = page.locator("a[data-row-link]");
    let count = 0;
    for (let i = 0; i < 15; i++) {
      const now = await rows.count();
      if (now === count) break;
      count = now;
      const last = rows.last();
      await last.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => undefined);
      const box = await last.boundingBox().catch(() => null);
      if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 20_000);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => undefined);
      await page.waitForTimeout(1_500);
    }
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
    const captured = (await Promise.all(pending)).filter((p) => p.body !== undefined);
    await opts.onPayloads?.(captured);
    const html = await page.content();
    const parsed = parseByhoursAll(html, captured, opts.capturedAt);
    const enriched = parsed.listings.filter((l) => l.lat !== undefined).length;
    return {
      listings: parsed.listings,
      detail: `${byhoursMergeDetail(html, parsed)}; ${captured.length} data responses read, ${enriched} hotels with coordinates`,
    };
  });
}
