/**
 * Nappr's own public New York listing, read in a String Browser session from the rendered page only (Nappr's
 * backend API is never called). Class names are hashed CSS modules, so cards are found by structure, ARIA and text:
 * `a[href^="/hotel/"]` with href `/hotel/{id}/{provider}/us/new-york-ny-usa/{slug}?date=…`, the name in `h3`,
 * `aria-label="Rated 3.9 out of 5 from 1198 reviews"`, an address paragraph "49-53 Ann St · New York, New York",
 * `aria-label="Available 9 AM – 5 PM"`, and "from $125" (optionally "– $135").
 *
 * The provider segment says which provider Nappr gets the hotel through. A deployment may map provider codes to
 * platforms (DAYBOOK_NAPPR_PROVIDERS); without a mapping the hotel is on Nappr through an aggregator, unnamed.
 */
import * as cheerio from "cheerio";
import { MIN_ROOM_PRICE, UNNAMED_AGGREGATOR } from "../../shared/constants";
import type { Listing, NapprInventory, NapprInventorySource, NapprProviders } from "../../shared/types";
import type { StringClient } from "../types";
import {
  clean,
  parseCount,
  parseMoney,
  parseSlotRange,
  stateCode,
  uniqueListings,
  type BrowserCrawlOptions,
  type CrawlOutput,
} from "./common";

export const NAPPR_ORIGIN = "https://www.nappr.io";
export const NAPPR_LISTING_URL = `${NAPPR_ORIGIN}/hotels/us/new-york-ny-usa`;

export function napprListingUrl(date: string): string {
  return `${NAPPR_LISTING_URL}?date=${date}`;
}

/** `{ id, provider }` from a Nappr hotel URL. */
export function napprHotelRef(url: string): { id: string; provider: string } | undefined {
  const m = new URL(url, NAPPR_ORIGIN).pathname.match(/^\/hotel\/([^/]+)\/([^/]+)\//);
  return m ? { id: m[1], provider: m[2] } : undefined;
}

/**
 * A card's "from" price, or undefined when it is too low to be a room: Nappr's card for the Aiden Newark Airport
 * says "from $10", which is its parking pass, not a day room (shared/constants MIN_ROOM_PRICE).
 */
function roomPrice(price: number | undefined): number | undefined {
  return price !== undefined && price >= MIN_ROOM_PRICE ? price : undefined;
}

export function parseNapprListing(html: string, capturedAt: string): Listing[] {
  const $ = cheerio.load(html);
  const listings: Listing[] = [];
  $('a[href^="/hotel/"]').each((_, el) => {
    const card = $(el);
    const href = card.attr("href")!;
    const ref = napprHotelRef(href);
    const name = clean(card.find("h3").first().text());
    if (!ref || !name) return;

    const rated = card.find('[aria-label^="Rated "]').attr("aria-label") ?? "";
    const rating = rated.match(/Rated ([\d.]+) out of 5/)?.[1];
    const reviews = rated.match(/from ([\d,]+) reviews/)?.[1];
    const addressText = card
      .find("p")
      .map((_, p) => clean($(p).text()))
      .get()
      .find((t) => t.includes("·"));
    const [street, place] = (addressText ?? "").split(/\s*·\s*/);
    const [city, state] = (place ?? "").split(/,\s*/);
    const band = card.find('[aria-label^="Available "]').attr("aria-label")?.replace(/^Available\s+/, "");
    const slot = band ? parseSlotRange(band) : undefined;
    const priceText = card
      .find("p")
      .map((_, p) => clean($(p).text()))
      .get()
      .find((t) => /^from\b/i.test(t));

    listings.push({
      platform: "nappr",
      platformHotelId: ref.id,
      name,
      url: new URL(href, NAPPR_ORIGIN).href,
      address: street || undefined,
      city: city || undefined,
      state: stateCode(state),
      rating: rating ? Number(rating) : undefined,
      reviewCount: parseCount(reviews),
      slots: slot ? [slot] : [],
      offers: [],
      fromPrice: roomPrice(parseMoney(priceText)),
      currency: "USD",
      capturedAt,
      via: "browser",
    });
  });
  return uniqueListings(listings);
}

/**
 * Where a Nappr listing comes from, by its URL's provider segment: the platform the deployment maps that code to, an
 * unnamed aggregator when the code is not mapped, or Nappr itself when the URL carries no provider code.
 */
export function napprSource(listing: Listing, providers: NapprProviders = {}): NapprInventorySource {
  const provider = napprHotelRef(listing.url)?.provider;
  if (provider === undefined) return "nappr";
  return Object.hasOwn(providers, provider) ? providers[provider] : UNNAMED_AGGREGATOR;
}

/** Demo-mode inventory: Nappr's side of every comparison, from its public listing. */
export function buildDemoInventory(napprListings: Listing[], providers: NapprProviders = {}): NapprInventory {
  const capturedAt = napprListings.map((l) => l.capturedAt).sort().at(-1) ?? new Date().toISOString();
  return {
    mode: "demo",
    capturedAt,
    hotels: napprListings.map((l) => ({
      hotelId: l.platformHotelId,
      name: l.name,
      address: l.address,
      city: l.city,
      state: l.state,
      zip: l.zip,
      lat: l.lat,
      lng: l.lng,
      rating: l.rating,
      reviewCount: l.reviewCount,
      source: napprSource(l, providers),
      listingUrl: l.url,
      slots: l.slots,
      offers: [],
      fromPrice: l.fromPrice,
    })),
  };
}

export async function crawlNappr(string: StringClient, opts: BrowserCrawlOptions & { date: string }): Promise<CrawlOutput> {
  return string.browser({ label: "Nappr NYC listing", timeout: "4m", onSession: opts.onSession }, async ({ page }) => {
    await page.goto(napprListingUrl(opts.date), { waitUntil: "domcontentloaded" });
    await page.waitForSelector('a[href^="/hotel/"]', { timeout: 30_000 });
    // The list may grow as it scrolls: scroll until the number of cards stops changing.
    let count = 0;
    for (let i = 0; i < 15; i++) {
      const now = await page.locator('a[href^="/hotel/"]').count();
      if (now === count) break;
      count = now;
      await page.mouse.wheel(0, 20_000);
      await page.waitForTimeout(800);
    }
    const listings = parseNapprListing(await page.content(), opts.capturedAt);
    const expected = parseCount(
      await page
        .getByText(/\d+ places in New York/)
        .first()
        .textContent({ timeout: 2_000 })
        .catch(() => null) ?? undefined,
    );
    return {
      listings,
      detail: `${listings.length}${expected ? ` of ${expected}` : ""} hotels on Nappr's public listing for stays on ${opts.date}`,
    };
  });
}
