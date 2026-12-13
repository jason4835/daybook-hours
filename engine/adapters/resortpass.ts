/**
 * ResortPass, day-room category page, read as Markdown (the page is a React Server Components app with no JSON
 * blob, and its Markdown is clean). A card is `## [Day Rooms at <Hotel>](<hotel url>)`, then the city, an optional
 * vibe ("Trendy"), a 0-10 guest score with its label and review count, then one link per product:
 * "Day Room / From / $109 / 2 guests". Only day-room products are kept; pool, spa and cabana passes are not
 * comparable. The listing shows no time windows.
 */
import type { Listing } from "../../shared/types";
import type { StringClient } from "../types";
import { clean, minOf, parseCount, parseMoney, stateCode, type CrawlOutput } from "./common";

export const RESORTPASS_LISTING_URL = "https://www.resortpass.com/s/us/ny/new-york/day-room";

export function parseResortPass(markdown: string, capturedAt: string): Listing[] {
  const listings: Listing[] = [];
  const cardRe = /^## \[Day Rooms at ([^\]]+)\]\((https:\/\/www\.resortpass\.com\/hotels\/[^)\s?]+)[^)]*\)\s*$([\s\S]*?)(?=^## |(?![\s\S]))/gm;
  for (const [, rawName, hotelUrl, body] of markdown.matchAll(cardRe)) {
    const prices: number[] = [];
    for (const [, product, price] of body.matchAll(/\[\s*([^\]\n]+?)\s+From\s+\$([\d,.]+)[^\]]*\]\(https:\/\/www\.resortpass\.com\/experiences\//g)) {
      if (/day\s*room/i.test(product)) prices.push(parseMoney(price)!);
    }
    if (prices.length === 0) continue;
    const place = body.match(/^\s*([A-Za-z .'-]+),\s*([A-Z]{2})\s*$/m);
    const score = body.match(/^(\d{1,2}(?:\.\d)?)[ \t]*\n\s*[A-Za-z][A-Za-z ]*\n\s*\(([\d,]+)\)/m);
    listings.push({
      platform: "resortpass",
      platformHotelId: new URL(hotelUrl).pathname.split("/").at(-1)!,
      name: clean(rawName),
      url: `${hotelUrl}?product_category=day+room`,
      city: place ? clean(place[1]) : undefined,
      state: place ? stateCode(place[2]) : undefined,
      // ResortPass scores out of 10.
      rating: score ? Math.round((Number(score[1]) / 2) * 100) / 100 : undefined,
      reviewCount: score ? parseCount(score[2]) : undefined,
      slots: [],
      offers: [],
      fromPrice: minOf(prices),
      currency: "USD",
      labels: ["Day room"],
      capturedAt,
      via: "fetch",
    });
  }
  return listings;
}

export async function crawlResortPass(string: StringClient, capturedAt: string): Promise<CrawlOutput> {
  const res = await string.fetch({ url: RESORTPASS_LISTING_URL, format: "markdown" });
  if (!res.ok) throw new Error(`ResortPass listing failed (${res.status})`);
  const listings = parseResortPass(res.body, capturedAt);
  return { listings, detail: `${listings.length} hotels with day rooms` };
}
