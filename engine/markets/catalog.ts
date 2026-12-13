/**
 * The United States metros Lucy can read, and where each site keeps its public city page for them. Found on
 * Dec 12, 2026 from each site's own links (Dayuse's country page, DayBreakHotels' city list, HotelsByDay's city
 * list, BYHOURS' sitemap, ResortPass' category links, Nappr's home page) and checked by opening every page once.
 *
 * Address patterns (New York's are the ones the daily crawl uses):
 * - Dayuse        https://www.dayuse.com/s/united-states/{state}/{county}/{city}?sort=distanceAsc&page=N
 *                 (New York is the state page `/s/united-states/new-york`); 50 hotels a page; total stated in the page data.
 * - DayBreakHotels https://www.daybreakhotels.com/US/en-US/29/day-use-hotel-room/{city-(st)}, then `/2`, `/3`;
 *                 20 cards a page, every result on page 1's map; total stated.
 * - HotelsByDay   https://www.hotelsbyday.com/en/hotels/united-states/{city}, then `?page=N` ("More hotels" link);
 *                 15 cards a page; no total stated.
 * - BYHOURS       https://www.byhours.com/en/{city}-{id}d.html (ten US cities in its sitemap); the list loads from
 *                 the page's own search response; total stated ("View the N hotels available").
 * - ResortPass    https://www.resortpass.com/s/us/{st}/{city}/day-room, read as Markdown; one page.
 * - Nappr         https://www.nappr.io/hotels/us/{city}-{st}-usa?date=YYYY-MM-DD; one scrolling page; "N places in …".
 *
 * A path left out means the site has no page for that metro (or its address sent us elsewhere when read).
 */
import type { MarketRef } from "../../shared/lucy";
import type { PlatformId } from "../../shared/types";
import { BYHOURS_LISTING_URL } from "../adapters/byhours";
import { DAYBREAK_LISTING_URL } from "../adapters/daybreak";
import { DAYUSE_LISTING_URL } from "../adapters/dayuse";
import { HOTELSBYDAY_LISTING_URL } from "../adapters/hotelsbyday";
import { NAPPR_LISTING_URL } from "../adapters/nappr";
import { RESORTPASS_LISTING_URL } from "../adapters/resortpass";

/** The sites a market scan reads: the competitors' city pages and Nappr's own. */
export type MarketSite = Exclude<PlatformId, "direct">;
export type CompetitorSite = Exclude<MarketSite, "nappr">;

export const COMPETITOR_SITES: CompetitorSite[] = ["dayuse", "daybreak", "hotelsbyday", "byhours", "resortpass"];
export const MARKET_SITES: MarketSite[] = [...COMPETITOR_SITES, "nappr"];

export interface MarketDef {
  id: string;
  name: string;
  state: string;
  /** Other ways a salesperson writes it, matched as whole words, any case. */
  aliases: string[];
  /** Words dropped from hotel names before matching across sites ("Sonesta Philadelphia Rittenhouse Square"). */
  cityWords: string[];
  paths: Partial<Record<MarketSite, string>>;
}

export const DAYUSE_CITY_BASE = "https://www.dayuse.com/s/united-states/";
export const DAYBREAK_CITY_BASE = "https://www.daybreakhotels.com/US/en-US/29/day-use-hotel-room/";
export const HOTELSBYDAY_CITY_BASE = "https://www.hotelsbyday.com/en/hotels/united-states/";
export const BYHOURS_CITY_BASE = "https://www.byhours.com/en/";
export const RESORTPASS_CITY_BASE = "https://www.resortpass.com/s/us/";
export const NAPPR_CITY_BASE = "https://www.nappr.io/hotels/us/";

/** The city page's address for one site (without paging or date). */
export function cityPageUrl(site: MarketSite, path: string): string {
  switch (site) {
    case "dayuse":
      return `${DAYUSE_CITY_BASE}${path}`;
    case "daybreak":
      return `${DAYBREAK_CITY_BASE}${path}`;
    case "hotelsbyday":
      return `${HOTELSBYDAY_CITY_BASE}${path}`;
    case "byhours":
      return `${BYHOURS_CITY_BASE}${path}.html`;
    case "resortpass":
      return `${RESORTPASS_CITY_BASE}${path}/day-room`;
    case "nappr":
      return `${NAPPR_CITY_BASE}${path}`;
  }
}

export const MARKET_DEFS: MarketDef[] = [
  {
    id: "new-york",
    name: "New York",
    state: "NY",
    aliases: ["new york city", "nyc", "manhattan", "ny"],
    cityWords: ["new york", "nyc"],
    paths: {
      dayuse: "new-york",
      daybreak: "new-york-city",
      hotelsbyday: "new-york",
      byhours: "new-york-city-527826d",
      resortpass: "ny/new-york",
      nappr: "new-york-ny-usa",
    },
  },
  {
    id: "los-angeles",
    name: "Los Angeles",
    state: "CA",
    aliases: ["la", "l.a.", "lax"],
    cityWords: ["los angeles", "la"],
    paths: {
      dayuse: "california/los-angeles-county/los-angeles",
      daybreak: "los-angeles",
      hotelsbyday: "los-angeles",
      byhours: "los-angeles-625988d",
      resortpass: "ca/los-angeles",
      nappr: "los-angeles-ca-usa",
    },
  },
  {
    id: "chicago",
    name: "Chicago",
    state: "IL",
    aliases: ["chi-town", "chitown"],
    cityWords: ["chicago"],
    paths: {
      dayuse: "illinois/cook-county/chicago",
      daybreak: "chicago",
      hotelsbyday: "chicago",
      byhours: "chicago-594721d",
      resortpass: "il/chicago",
      nappr: "chicago-il-usa",
    },
  },
  {
    id: "miami",
    name: "Miami",
    state: "FL",
    aliases: [],
    cityWords: ["miami"],
    paths: {
      dayuse: "florida/miami-dade-county/miami",
      daybreak: "miami",
      hotelsbyday: "miami",
      byhours: "miami-617031d",
      resortpass: "fl/miami",
      nappr: "miami-fl-usa",
    },
  },
  {
    id: "las-vegas",
    name: "Las Vegas",
    state: "NV",
    aliases: ["vegas", "sin city"],
    cityWords: ["las vegas", "vegas"],
    paths: {
      dayuse: "nevada/clark-county/las-vegas",
      daybreak: "las-vegas-(nv)",
      hotelsbyday: "las-vegas",
      resortpass: "nv/las-vegas",
      nappr: "las-vegas-nv-usa",
    },
  },
  {
    id: "san-francisco",
    name: "San Francisco",
    state: "CA",
    aliases: ["sf", "san fran", "frisco", "bay area"],
    cityWords: ["san francisco", "sf"],
    paths: {
      dayuse: "california/san-francisco-county/san-francisco",
      daybreak: "san-francisco",
      hotelsbyday: "san-francisco",
      byhours: "san-francisco-628671d",
      resortpass: "ca/san-francisco",
      nappr: "san-francisco-ca-usa",
    },
  },
  {
    id: "boston",
    name: "Boston",
    state: "MA",
    aliases: [],
    cityWords: ["boston"],
    paths: {
      dayuse: "massachusetts/suffolk-county/boston",
      daybreak: "boston-(ma)",
      hotelsbyday: "boston",
      byhours: "boston-578827d",
      resortpass: "ma/boston",
      nappr: "boston-ma-usa",
    },
  },
  {
    id: "washington-dc",
    name: "Washington DC",
    state: "DC",
    aliases: ["washington", "washington d.c.", "dc", "d.c.", "district of columbia"],
    cityWords: ["washington dc", "washington", "dc"],
    paths: {
      dayuse: "district-of-columbia/washington",
      daybreak: "washington-(dc)",
      hotelsbyday: "washington-dc",
      byhours: "washington-dc-621140d",
      resortpass: "dc/washington",
      nappr: "washington-dc-usa",
    },
  },
  {
    id: "philadelphia",
    name: "Philadelphia",
    state: "PA",
    aliases: ["philly", "phl"],
    cityWords: ["philadelphia", "philly", "phl"],
    paths: {
      dayuse: "pennsylvania/philadelphia-county/philadelphia",
      daybreak: "philadelphia-(pa)",
      hotelsbyday: "philadelphia",
      resortpass: "pa/philadelphia",
      nappr: "philadelphia-pa-usa",
    },
  },
  {
    id: "atlanta",
    name: "Atlanta",
    state: "GA",
    aliases: ["atl", "hotlanta"],
    cityWords: ["atlanta"],
    paths: {
      dayuse: "georgia/fulton-county/atlanta",
      daybreak: "atlanta-(ga)",
      hotelsbyday: "atlanta",
      resortpass: "ga/atlanta",
      nappr: "atlanta-ga-usa",
    },
  },
  {
    id: "dallas",
    name: "Dallas",
    state: "TX",
    aliases: ["dfw", "dallas fort worth", "dallas-fort worth"],
    cityWords: ["dallas"],
    paths: {
      dayuse: "texas/dallas-county/dallas",
      daybreak: "dallas-(tx)",
      hotelsbyday: "dallas",
      byhours: "dallas-485871d",
      resortpass: "tx/dallas",
      nappr: "dallas-tx-usa",
    },
  },
  {
    id: "houston",
    name: "Houston",
    state: "TX",
    aliases: ["h-town"],
    cityWords: ["houston"],
    paths: {
      dayuse: "texas/harris-county/houston",
      daybreak: "houston-(tx)",
      hotelsbyday: "houston",
      byhours: "houston-487739d",
      resortpass: "tx/houston",
      nappr: "houston-tx-usa",
    },
  },
  {
    id: "orlando",
    name: "Orlando",
    state: "FL",
    aliases: [],
    cityWords: ["orlando"],
    paths: {
      dayuse: "florida/orange-county/orlando",
      daybreak: "orlando-(fl)",
      hotelsbyday: "orlando",
      resortpass: "fl/orlando",
      nappr: "orlando-fl-usa",
    },
  },
  {
    id: "seattle",
    name: "Seattle",
    state: "WA",
    aliases: [],
    cityWords: ["seattle"],
    paths: {
      dayuse: "washington/king-county/seattle",
      daybreak: "seattle-(wa)",
      hotelsbyday: "seattle",
      resortpass: "wa/seattle",
      nappr: "seattle-wa-usa",
    },
  },
  {
    id: "san-diego",
    name: "San Diego",
    state: "CA",
    aliases: [],
    cityWords: ["san diego"],
    paths: {
      dayuse: "california/san-diego-county/san-diego",
      daybreak: "san-diego-(ca)",
      hotelsbyday: "san-diego",
      resortpass: "ca/san-diego",
      nappr: "san-diego-ca-usa",
    },
  },
  {
    id: "denver",
    name: "Denver",
    state: "CO",
    aliases: ["mile high city"],
    cityWords: ["denver"],
    paths: {
      dayuse: "colorado/denver-county/denver",
      daybreak: "denver-(co)",
      hotelsbyday: "denver",
      resortpass: "co/denver",
      nappr: "denver-co-usa",
    },
  },
  {
    id: "phoenix",
    name: "Phoenix",
    state: "AZ",
    aliases: ["phx"],
    cityWords: ["phoenix"],
    paths: {
      dayuse: "arizona/maricopa-county/phoenix",
      daybreak: "phoenix-(az)",
      hotelsbyday: "phoenix",
      byhours: "phoenix-631785d",
      resortpass: "az/phoenix",
      nappr: "phoenix-az-usa",
    },
  },
  {
    id: "austin",
    name: "Austin",
    state: "TX",
    aliases: ["atx"],
    cityWords: ["austin"],
    paths: {
      dayuse: "texas/travis-county/austin",
      daybreak: "austin-(tx)",
      hotelsbyday: "austin",
      resortpass: "tx/austin",
      nappr: "austin-tx-usa",
    },
  },
  {
    id: "nashville",
    name: "Nashville",
    state: "TN",
    aliases: ["music city"],
    cityWords: ["nashville"],
    paths: {
      dayuse: "tennessee/davidson-county/nashville",
      daybreak: "nashville-(tn)",
      hotelsbyday: "nashville",
      resortpass: "tn/nashville",
      nappr: "nashville-tn-usa",
    },
  },
  {
    id: "new-orleans",
    name: "New Orleans",
    state: "LA",
    aliases: ["nola", "msy"],
    cityWords: ["new orleans", "nola"],
    paths: {
      dayuse: "louisiana/orleans-parish/new-orleans",
      daybreak: "new-orleans",
      hotelsbyday: "new-orleans",
      resortpass: "la/new-orleans",
      nappr: "new-orleans-la-usa",
    },
  },
];

/** New York's city pages are the very pages the daily crawl reads. */
export const NEW_YORK_URLS: Record<MarketSite, string> = {
  dayuse: DAYUSE_LISTING_URL,
  daybreak: DAYBREAK_LISTING_URL,
  hotelsbyday: HOTELSBYDAY_LISTING_URL,
  byhours: BYHOURS_LISTING_URL,
  resortpass: RESORTPASS_LISTING_URL,
  nappr: NAPPR_LISTING_URL,
};

export function marketRef(def: MarketDef): MarketRef {
  return { id: def.id, name: def.name, state: def.state, crawled: def.id === "new-york" };
}

export function marketDef(id: string): MarketDef | undefined {
  return MARKET_DEFS.find((d) => d.id === id);
}

/** The city page for a market and site, or undefined when the site has none. */
export function marketUrl(def: MarketDef, site: MarketSite): string | undefined {
  const path = def.paths[site];
  return path === undefined ? undefined : cityPageUrl(site, path);
}
