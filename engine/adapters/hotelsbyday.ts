/**
 * HotelsByDay, read in a String Browser session (the listing is behind a cookie wall and paginated with a
 * "More hotels" link). 15 cards a page; `?page=N` until the link is gone (6 pages, 80 hotels on Dec 11).
 *
 * A card is `div.s-hotel[data-hotel-item]` with `data-id` (the site's own hotel id),
 * `data-lt`/`data-lg`; `h2 a` name and URL; `address` ("Manhattan, NY"); `.hg-g-rating-value` ("4.4 / 5");
 * `.hg-g-rating-reviews`; `.hg-rate-value s` list price and `b` sale price; `.hg-timeband` windows ("11AM - 3PM",
 * "11AM - 3<sup>30</sup>PM"); `.hg-label-static span` tags. The "Mystery Hotel" card has no `data-hotel-item`.
 */
import * as cheerio from "cheerio";
import { MIN_ROOM_PRICE } from "../../shared/constants";
import type { Listing, TimeSlot } from "../../shared/types";
import type { StringClient } from "../types";
import {
  clean,
  normalizeSlots,
  parseCount,
  parseMoney,
  parseSlotRange,
  stateCode,
  uniqueListings,
  type BrowserCrawlOptions,
  type CrawlOutput,
} from "./common";

export const HOTELSBYDAY_LISTING_URL = "https://www.hotelsbyday.com/en/hotels/united-states/new-york";

/**
 * A listed price is a comparable day-room "from" price only for "Day use room" products in this range, and never on
 * a "Room selection" card. Those cards price whichever room the product menu shows first, often a suite or a larger
 * room type: on Dec 11 they showed $413 for The Bernic (DayBreak $119, Dayuse $127), $599 for Hilton Brooklyn (its
 * plain day-use card: $99), $1,653 for New York Hilton Midtown and $279 for Hilton Garden Inn West 35th (Dayuse $138).
 */
const DAY_ROOM_PRICE = { min: MIN_ROOM_PRICE, max: 700 } as const;
export const ROOM_SELECTION_LABEL = "Room selection";

function number(value: string | undefined): number | undefined {
  const n = Number(value);
  return value && Number.isFinite(n) ? n : undefined;
}

/** All cards in the HTML: one page as the browser renders it, or several pages saved together. */
export function parseHotelsByDay(html: string, capturedAt: string): Listing[] {
  const $ = cheerio.load(html);
  const listings: Listing[] = [];
  $("div.s-hotel[data-hotel-item]").each((_, el) => {
    const card = $(el);
    const id = card.attr("data-id");
    const link = card.find("h2 a").first();
    const name = clean(link.attr("title") || link.text());
    if (!id || !name) return;

    const [place, region] = clean(card.find("address").first().text()).split(/,\s*/);
    const labels = card
      .find(".hg-label-static span")
      .map((_, s) => clean($(s).text()))
      .get()
      .filter(Boolean);
    const sale = parseMoney(card.find(".hg-rate-value b").first().text());
    const isDayRoom = labels.includes("Day use room") && !labels.includes(ROOM_SELECTION_LABEL);
    const comparable = isDayRoom && sale !== undefined && sale >= DAY_ROOM_PRICE.min && sale <= DAY_ROOM_PRICE.max;
    // A card whose price reads "services from" shows a non-room product. When that product is a pass (the Aiden
    // Newark card: "Day use room" + "Parking Pass", "services from 10 USD", one 9AM-4PM band), the bands are the
    // pass's, not a room's: the hotel stays listed, without hours.
    const service = /^services\b/i.test(clean(card.find(".hg-rate-value > span").first().text()));
    const passCard = service && labels.some((l) => /\bpass\b/i.test(l));
    const slots = passCard
      ? []
      : card
      .find(".hg-timeband")
      .map((_, t) => parseSlotRange(clean($(t).text())))
      .get()
      .filter((s): s is TimeSlot => !!s);
    const rating = parseMoney(card.find(".hg-g-rating-value").first().text());

    listings.push({
      platform: "hotelsbyday",
      platformHotelId: id,
      name,
      url: link.attr("href") || HOTELSBYDAY_LISTING_URL,
      // "Newark (NJ), NJ": the parenthesised state is noise.
      city: place ? place.replace(/\s*\([A-Z]{2}\)$/, "") : undefined,
      state: stateCode(region),
      lat: number(card.attr("data-lt")),
      lng: number(card.attr("data-lg")),
      rating: rating && rating <= 5 ? rating : undefined,
      reviewCount: parseCount(card.find(".hg-g-rating-reviews").first().text()),
      slots: normalizeSlots(slots),
      offers: [],
      fromPrice: comparable ? sale : undefined,
      currency: "USD",
      labels,
      capturedAt,
      via: "browser",
    });
  });
  return listings;
}

/** The "More hotels" link of a page, if there is one. */
export function nextHotelsByDayPage(html: string): string | undefined {
  return cheerio.load(html)("a.more-hotels-button").last().attr("href") || undefined;
}

export async function crawlHotelsByDay(string: StringClient, opts: BrowserCrawlOptions): Promise<CrawlOutput> {
  return string.browser({ label: "HotelsByDay NYC listing", timeout: "5m", onSession: opts.onSession }, async ({ page }) => {
    const listings: Listing[] = [];
    const visited = new Set<string>();
    let url: string | undefined = HOTELSBYDAY_LISTING_URL;
    let pages = 0;
    while (url && !visited.has(url) && pages < 10) {
      visited.add(url);
      await page.goto(url, { waitUntil: "domcontentloaded" });
      if (pages === 0) {
        // Cookie wall: choose the privacy-preserving option when it is shown.
        await page
          .getByRole("button", { name: /reject optional/i })
          .click({ timeout: 5_000 })
          .catch(() => undefined);
      }
      await page.waitForSelector("[data-hotel-item]", { timeout: 20_000 });
      const html = await page.content();
      listings.push(...parseHotelsByDay(html, opts.capturedAt));
      pages++;
      url = nextHotelsByDayPage(html);
    }
    const unique = uniqueListings(listings);
    return { listings: unique, detail: `${unique.length} hotels across ${pages} pages` };
  });
}
