/**
 * Test helper: minimal Listings straight from the saved public pages in fixtures/. Only names, ids and coordinates;
 * the real parsers live in engine/adapters.
 */
import * as cheerio from "cheerio";
import type { Listing, PlatformId } from "../../shared/types";
import { fixture, hasFixture } from "../fixture-files.test-helper";

/** Whether the saved pages these listings come from are present (they are not redistributed with the public copy). */
export const HAS_LISTING_PAGES = hasFixture("hotelsbyday-all.html", "nappr-listing.html", "dayuse-s.html", "byhours-listing.html", "daybreak.md");
const CAPTURED = "2026-12-11T12:00:00.000Z";

function base(platform: PlatformId, platformHotelId: string, name: string, url: string): Listing {
  return { platform, platformHotelId, name, url, slots: [], offers: [], capturedAt: CAPTURED, via: "fetch" };
}

export function hotelsByDayListings(): Listing[] {
  const $ = cheerio.load(fixture("hotelsbyday-all.html"));
  return $("div.s-hotel[data-id]")
    .toArray()
    .map((el) => {
      const card = $(el);
      const id = card.attr("data-id") ?? "";
      const link = card.find("h2 a").first();
      return {
        ...base("hotelsbyday", id, link.text().trim(), link.attr("href") ?? `https://www.hotelsbyday.com/h/${id}`),
        lat: Number(card.attr("data-lt")),
        lng: Number(card.attr("data-lg")),
      };
    });
}

export function napprListings(): Listing[] {
  const $ = cheerio.load(fixture("nappr-listing.html"));
  return $('a[href^="/hotel/"]')
    .toArray()
    .map((el) => {
      const href = $(el).attr("href") ?? "";
      const id = href.split("/")[2];
      return base("nappr", id, $(el).find("h3").first().text().trim(), `https://www.nappr.io${href.split("?")[0]}`);
    });
}

interface DayuseHotel {
  id: number;
  name: string;
  slug: string;
  city?: string;
  chain?: string;
  group?: string;
  position?: { lat: number; lon: number };
}

export function dayuseListings(): Listing[] {
  const $ = cheerio.load(fixture("dayuse-s.html"));
  const data = JSON.parse($("#__NEXT_DATA__").text());
  const hotels: DayuseHotel[] = data.props.pageProps.prefetchedHotels.hotels;
  return hotels.map((h) => ({
    ...base("dayuse", String(h.id), h.name, `https://www.dayuse.com/hotels/${h.slug}`),
    lat: h.position?.lat,
    lng: h.position?.lon,
    neighborhood: h.city,
    chain: h.chain || undefined,
    group: h.group || undefined,
  }));
}

export function byHoursListings(): Listing[] {
  const $ = cheerio.load(fixture("byhours-listing.html"));
  return $("a[data-row-link]")
    .toArray()
    .map((el) => {
      const href = $(el).attr("href") ?? "";
      const id = href.match(/-(\d+)\.html/)?.[1] ?? href;
      const name = $(el).closest("li").find("[data-row-text]").first().text().trim();
      return base("byhours", id, name, `https://www.byhours.com${href}`);
    })
    .filter((l) => l.name);
}

export function daybreakListings(): Listing[] {
  const names = [...fixture("daybreak.md").matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
  // The page ends with editorial sections ("What Are Day Use Hotels in NYC?"); hotel cards come first.
  const cards = names.slice(0, names.findIndex((n) => n.endsWith("?")));
  return cards.map((name) => base("daybreak", name, name, "https://www.daybreakhotels.com/US/en-US/29/day-use-hotel-room/new-york-city"));
}

export function allFixtureListings(): Listing[] {
  return [...hotelsByDayListings(), ...napprListings(), ...dayuseListings(), ...byHoursListings(), ...daybreakListings()];
}
