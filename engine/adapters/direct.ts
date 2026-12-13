/**
 * Does a hotel sell daytime stays on its own website? String Search finds candidate pages; only pages on the
 * hotel's own site count (never an OTA, aggregator, review site, publisher or social network); String Fetch reads
 * the page as Markdown, and the sentence that offers the day stay is kept as evidence.
 */
import type { BrandInfo } from "../../shared/types";
import { foldText } from "../resolve/normalize";
import type { StringClient, StringSearchHit } from "../types";
import { clean } from "./common";

export interface DirectSale {
  url: string;
  /** The sentence on the hotel's site that offers a daytime stay. */
  evidence: string;
}

export function directSearchQuery(hotelName: string): string {
  return `"${hotelName.replace(/"/g, "")}" "day use" OR "day stay" OR "day pass" OR "daycation"`;
}

/** Sites that are never the hotel's own: matched against the host and every parent domain. */
export const NOT_HOTEL_SITES = [
  // Day-use platforms
  "dayuse.com", "hotelsbyday.com", "byhours.com", "daybreakhotels.com", "resortpass.com", "nappr.io", "dayaccess.com",
  "daypass.com", "dayguest.com", "recharge.co", "hotelforaday.com", "roomforday.com", "groupon.com",
  // OTAs and metasearch
  "booking.com", "expedia.com", "hotels.com", "priceline.com", "agoda.com", "kayak.com", "trivago.com", "hotwire.com",
  "orbitz.com", "travelocity.com", "trip.com", "hopper.com", "skyscanner.com", "momondo.com", "hotelscombined.com",
  "getaroom.com", "snaptravel.com", "airbnb.com", "vrbo.com", "google.com",
  // Reviews, guides and publishers
  "tripadvisor.com", "yelp.com", "timeout.com", "cntraveler.com", "travelandleisure.com", "nytimes.com", "forbes.com",
  "thrillist.com", "secretnyc.co", "6sqft.com", "fodors.com", "frommers.com", "lonelyplanet.com", "wikipedia.org",
  "usnews.com", "thepointsguy.com", "afar.com", "medium.com", "substack.com", "newyorker.com", "nymag.com",
  // Social networks and forums
  "facebook.com", "instagram.com", "tiktok.com", "x.com", "twitter.com", "linkedin.com", "youtube.com", "reddit.com",
  "pinterest.com", "quora.com", "threads.net",
  // People and company directories
  "rocketreach.co", "zoominfo.com", "apollo.io", "signalhire.com", "contactout.com", "crunchbase.com", "glassdoor.com",
  "indeed.com", "mapquest.com", "yellowpages.com", "foursquare.com", "hotelplanner.com", "oyster.com",
  "freecancellations.com", "guestreservations.com", "reservations.com", "hrs.com", "wego.com", "roomyeti.com",
];

const DAYTIME_PHRASE = /\b(day[\s-]?use|day[\s-]?stays?|day[\s-]?pass(es)?|daycations?|day[\s-]?rooms?|day[\s-]?rates?)\b/i;
/** A phrase alone is not an offer: the sentence must also say something bookable. */
const OFFER_WORDS = /\b(book|reserve|available|offer|enjoy|hours?|from \$|\$\d|rate|package|check[\s-]?in|until|between)\b/i;
/**
 * A day room is a room: the sentence must say so ("day use room", "dayroom", a stay, check-in or check-out hours).
 * "Day passes ... for non-guests" at a rooftop pool is a pass to an amenity, not a daytime stay.
 */
const ROOM_WORDS = /\b(rooms?|dayrooms?|suites?|stays?|check[\s-]?(in|out))\b/i;
/** Words that mark a pass to an amenity. With them, only explicit room language still counts. */
const AMENITY_WORDS = /\b(pools?|poolside|cabanas?|spa|amenit(y|ies)|fitness|gym|rooftop|beach|lounge|loungers?|daybeds?|sauna)\b/i;
const EXPLICIT_ROOM = /\b(day[\s-]?use rooms?|day[\s-]?rooms?|dayrooms?|guest ?rooms?|hotel rooms?|check[\s-]?(in|out))\b/i;
/** On a hotel's own site these name a room by themselves ("Day use is available from 10am to 5pm"); a pass does not. */
const ROOM_PHRASE = /\b(day[\s-]?use|day[\s-]?stays?|day[\s-]?rooms?|day[\s-]?rates?)\b/i;

/** True when a sentence offers a daytime stay in a room, not a day pass to a pool, cabana, spa or other amenity. */
export function offersDayRoom(sentence: string): boolean {
  if (!DAYTIME_PHRASE.test(sentence) || !OFFER_WORDS.test(sentence)) return false;
  if (AMENITY_WORDS.test(sentence)) return ROOM_WORDS.test(sentence) && EXPLICIT_ROOM.test(sentence);
  // A day pass or a daycation is a room only when the sentence says so.
  return ROOM_PHRASE.test(sentence) || ROOM_WORDS.test(sentence);
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

function isListed(host: string, sites: readonly string[]): boolean {
  return sites.some((s) => host === s || host.endsWith(`.${s}`));
}

/** Words of the hotel name that could appear in its domain ("aliz", "times", "square"; not "hotel" or "new"). */
function distinctiveTokens(name: string): string[] {
  const filler = new Set(["hotel", "hotels", "the", "and", "new", "york", "nyc", "inn", "suites", "by", "at", "of", "a", "an"]);
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !filler.has(t));
}

/**
 * A search hit is on the hotel's own site when it is on the hotel's known website domain, or, with no website on
 * record, when it is not a listed third-party site and its domain carries a distinctive word of the hotel's name.
 */
export function isOwnSite(hit: StringSearchHit, hotel: { name: string; website?: string }): boolean {
  const host = hostOf(hit.url);
  if (!host || isListed(host, NOT_HOTEL_SITES)) return false;
  const site = hotel.website ? hostOf(hotel.website) : undefined;
  if (site) return host === site || host.endsWith(`.${site}`) || site.endsWith(`.${host}`);
  const compact = host.replace(/[^a-z0-9]/g, "");
  return distinctiveTokens(hotel.name).some((t) => compact.includes(t));
}

/** The first sentence that offers a daytime stay, trimmed to a readable length. */
export function findDaytimeEvidence(text: string): string | undefined {
  const plain = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|]/g, " ");
  const sentences = plain.split(/(?<=[.!?])\s+|\n+/).map(clean);
  const hit = sentences.find((s) => s.length >= 20 && offersDayRoom(s));
  if (!hit) return undefined;
  return hit.length > 220 ? `${hit.slice(0, 217).trimEnd()}...` : hit;
}

/** Words that name a place, not a hotel: a domain that shares only one of these with the hotel's name proves nothing. */
const PLACE_WORDS = new Set([
  "times", "square", "manhattan", "midtown", "downtown", "uptown", "queens", "brooklyn", "bronx", "jamaica", "astoria",
  "laguardia", "kennedy", "jfk", "lga", "airport", "city", "central", "park", "avenue", "street", "broadway", "soho",
  "chelsea", "tribeca", "harlem", "financial", "district", "wall", "penn", "station", "grand", "east", "west", "north",
  "south", "side", "long", "island", "hudson", "yards", "village", "empire", "state", "garden", "fifth", "madison",
  "lexington", "herald", "bryant", "union", "world", "trade", "center", "resort", "boutique", "luxury",
]);

/** True for a URL on a booking site, directory, publisher or social network: never a hotel's own website. */
export function isThirdPartySite(url: string): boolean {
  const host = hostOf(url);
  return !host || isListed(host, NOT_HOTEL_SITES);
}

/**
 * Domains that host the pages of every hotel of one group, by the group's parent name as brand detection gives it
 * (`BrandInfo.parent`). Staypineapple is not a brand we detect from names, but its domain still names a group.
 */
export const GROUP_DOMAINS: Record<string, string[]> = {
  Hilton: ["hilton.com", "hiltonhotels.com", "hamptoninn.com"],
  Marriott: ["marriott.com"],
  IHG: ["ihg.com", "holidayinn.com", "kimptonhotels.com"],
  Hyatt: ["hyatt.com"],
  Wyndham: ["wyndhamhotels.com"],
  Choice: ["choicehotels.com"],
  "Best Western": ["bestwestern.com"],
  Radisson: ["radissonhotels.com", "radissonhotelsamericas.com"],
  Sonesta: ["sonesta.com"],
  Millennium: ["millenniumhotels.com"],
  "Red Roof": ["redroof.com"],
  G6: ["motel6.com"],
  Accor: ["accor.com"],
  Staypineapple: ["staypineapple.com"],
};

/** The hotel group whose own domain this URL is on, if any. */
export function groupOfSite(url: string): string | undefined {
  const host = hostOf(url);
  if (!host) return undefined;
  return Object.keys(GROUP_DOMAINS).find((group) => isListed(host, GROUP_DOMAINS[group]));
}

/**
 * Could this website be the hotel's own? Not when it is on another group's domain (a Courtyard page for the Tribeca
 * Hotel, a hilton.com DoubleTree page for a Candlewood Suites). A chain hotel's site off its group's domain must carry
 * its brand, its group or a word of its own name in the domain: a Fairfield Inn is not at staypineapple.com.
 * Independent hotels may use any domain that is not a group's. Strict on purpose: a wrong site is worse than none.
 */
export function websiteFitsHotel(url: string, hotel: { name: string; brand?: BrandInfo }): boolean {
  const host = hostOf(url);
  if (!host) return false;
  const group = groupOfSite(url);
  const parent = hotel.brand?.parent;
  const compact = (text: string) => foldText(text).replace(/[^a-z0-9]/g, "");
  // The group may be named longer where the brand came from a platform: Dayuse gives Staypineapple's hotels the chain
  // "Staypineapple Group", and staypineapple.com is still their own site.
  if (group) return [parent, hotel.brand?.name].some((n) => !!n && compact(n).includes(compact(group)));
  if (!parent || !GROUP_DOMAINS[parent]) return true;
  const words = [
    compact(hotel.brand?.name ?? ""),
    compact(parent),
    ...foldText(hotel.brand?.name ?? "").split(" "),
    ...distinctiveTokens(hotel.name).filter((t) => !PLACE_WORDS.has(t)),
  ].filter((w) => w.length >= 4 && !["suites", "hotel", "hotels", "collection"].includes(w));
  const domain = compact(host.split(".").slice(0, -1).join(""));
  return words.some((w) => domain.includes(w));
}

/** Top-level domains a New York hotel's own site uses. Travel resellers favour country domains (bestwestern.fi). */
/** Top-level domains a hotel site may use. "test" is reserved (RFC 2606): it never appears in real results and lets tests use placeholder domains. */
const SITE_TLDS = new Set(["com", "net", "org", "nyc", "us", "co", "test"]);

/**
 * The hotel's own website among search results, as an origin ("https://www.hotel48lex.com"), or undefined. Search
 * results are full of resellers that put the hotel's name in a subdomain (hotel-48lex.at-hotels.com), so a result
 * counts only when it is not a listed third-party site and the registered domain itself (the label before .com)
 * carries a word of the hotel's name that is not a place word. Strict on purpose: a wrong site is worse than none.
 */
export function pickWebsite(hits: StringSearchHit[], hotel: { name: string }): string | undefined {
  const tokens = distinctiveTokens(hotel.name).filter((t) => !PLACE_WORDS.has(t));
  if (tokens.length === 0) return undefined;
  for (const hit of hits) {
    const host = hostOf(hit.url);
    if (!host || isListed(host, NOT_HOTEL_SITES) || !/^https?:/.test(hit.url)) continue;
    const labels = host.split(".");
    if (labels.length < 2 || !SITE_TLDS.has(labels[labels.length - 1])) continue;
    const registered = labels[labels.length - 2].replace(/[^a-z0-9]/g, "");
    if (tokens.some((t) => registered.includes(t))) return new URL(hit.url).origin;
  }
  return undefined;
}

/** Checks at most `maxPages` own-site pages. Null when nothing on the hotel's site offers a daytime stay. */
export async function checkDirectSeller(
  string: StringClient,
  hotel: { name: string; website?: string },
  maxPages = 2,
): Promise<DirectSale | null> {
  const search = await string.search({ query: directSearchQuery(hotel.name), country: "US", limit: 10 });
  const candidates = search.hits.filter((h) => isOwnSite(h, hotel)).slice(0, maxPages);
  for (const hit of candidates) {
    const page = await string.fetch({ url: hit.url, format: "markdown" });
    const evidence = page.ok ? findDaytimeEvidence(page.body) : undefined;
    if (evidence) return { url: page.finalUrl || hit.url, evidence };
  }
  return null;
}
