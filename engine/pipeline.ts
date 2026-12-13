/**
 * One crawl, start to finish: read every source through String, resolve hotels across platforms, enrich the best
 * leads, score, build the radar, diff against the previous snapshot, and persist. Every stage is a RunStep with the
 * String calls it made, so the Runs page can show exactly what happened. A failing source never fails the run: its
 * step is marked `error` or `skipped` and the rest carries on with what was collected.
 */
import { randomUUID } from "node:crypto";
import { TIMEZONE, TONIGHT_MAX_DAYS_APART, TONIGHT_MAX_LEADS } from "../shared/constants";
import type {
  Alert,
  Brief,
  CaptureMethod,
  Contact,
  Hotel,
  Lead,
  Listing,
  NapprInventory,
  OvernightRate,
  PlatformId,
  Radar,
  Run,
  RunStep,
  Snapshot,
  StepSource,
  StringCall,
} from "../shared/types";
import { crawlByhours, parseSavedByhours } from "./adapters/byhours";
import { uniqueListings, type CrawlOutput, type FailedPage, type PagedRead } from "./adapters/common";
import { LATE_TEXT, triesText, type PageOptions } from "./adapters/pages";
import { crawlDaybreak } from "./adapters/daybreak";
import { checkDirectSeller, isThirdPartySite, offersDayRoom, websiteFitsHotel } from "./adapters/direct";
import { applyDayuseDetail, crawlDayuse, crawlDayuseHotel } from "./adapters/dayuse";
import {
  hotelDetails,
  readOvernightRates,
  searchNeighbourhoods,
  searchPriorityZones,
  tokenOf,
  type GoogleHotel,
  type OvernightTarget,
} from "./adapters/google";
import { crawlHotelsByDay, parseHotelsByDay } from "./adapters/hotelsbyday";
import { buildDemoInventory, crawlNappr, parseNapprListing } from "./adapters/nappr";
import { crawlResortPass } from "./adapters/resortpass";
import { lookupContacts, normalizeTitle } from "./contacts/find";
import { fillEmails } from "./contacts/finder";
import { buildBrief, buildRadar, diffSnapshots } from "./radar";
import { matchListings, nameKey, resolveHotels } from "./resolve";
import { buildLeads, hasSendableEmail } from "./score/score";
import {
  KEYS,
  StringBudgetError,
  StringKeyRequiredError,
  type Dataset,
  type PipelineDeps,
  type PipelineOptions,
  type StringClient,
} from "./types";

const KEEP_RUNS = 20;
const KEEP_ALERT_DAYS = 14;
const BUDGET_REASON = "Credit budget used up";
/** How far past its limit an enrichment step looks for candidates it can still afford (cached answers are free). */
const CANDIDATE_FACTOR = 5;
const KEY_REASON = "Needs STRING_API_KEY";
const BROWSER_KEY_REASON = "Needs STRING_API_KEY for the stealth browser.";
/** No listing page try starts later than this after the run started, so the run ends within the 15-minute limit. */
export const PAGE_DEADLINE_MS = 8 * 60_000;
/** A listing read more than this many days before the run is not carried forward. */
export const CARRY_MAX_DAYS = 3;

type BrowserPlatform = "hotelsbyday" | "byhours" | "nappr";

const STEPS: { id: string; label: string; source: StepSource }[] = [
  { id: "dayuse", label: "Dayuse listings", source: "dayuse" },
  { id: "daybreak", label: "DayBreakHotels listings", source: "daybreak" },
  { id: "resortpass", label: "ResortPass day rooms", source: "resortpass" },
  { id: "hotelsbyday", label: "HotelsByDay listings (String Browser)", source: "hotelsbyday" },
  { id: "byhours", label: "BYHOURS listings (String Browser)", source: "byhours" },
  { id: "nappr", label: "Nappr public listing (String Browser)", source: "nappr" },
  { id: "resolve", label: "Match hotels across platforms", source: "resolve" },
  { id: "dayuse-detail", label: "Dayuse hotel pages for the best leads", source: "dayuse" },
  { id: "google", label: "Google Hotels attributes and whitespace", source: "google" },
  { id: "direct", label: "Hotels selling day-use on their own site", source: "direct" },
  { id: "overnight", label: "Tonight’s overnight rate on Google Hotels for the top leads", source: "google" },
  { id: "contacts", label: "Decision-makers for the top leads", source: "contacts" },
  { id: "score", label: "Score leads, radar, alerts and brief", source: "score" },
  { id: "publish", label: "Replace the dataset the app shows", source: "score" },
];

/** Platform names for step details. */
const SOURCE_NAME: Record<PlatformId | "google", string> = {
  nappr: "Nappr",
  dayuse: "Dayuse",
  daybreak: "DayBreakHotels",
  resortpass: "ResortPass",
  hotelsbyday: "HotelsByDay",
  byhours: "BYHOURS",
  direct: "hotels' own sites",
  google: "Google Hotels",
};

/** A step that chose not to run, with the reason shown on the Runs page. */
class Skip extends Error {}

/** "YYYY-MM-DD" in New York. */
export function localDate(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The stay date that date-specific pages are asked for: the next New York day. Nappr's listing only shows hotels with
 * time still left on the requested day, so asking for "today" in the evening would drop most of them.
 */
export function stayDateFor(date: string): string {
  return addDays(date, 1);
}

/** "2026-12-12" -> "Dec 12". */
export function shortDate(date: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })
    : date;
}

/** Whole days from `from` to `to` (YYYY-MM-DD). */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

/** The New York date of the newest `capturedAt` among the listings, or "". */
function readOnOf(ls: Listing[]): string {
  const latest = ls.map((l) => l.capturedAt).filter(Boolean).sort().at(-1);
  return latest && Number.isFinite(Date.parse(latest)) ? localDate(new Date(latest)) : "";
}

/** The stay date in a listing URL's `date=` parameter (Nappr's saved cards carry it), when every listing agrees. */
function stayDateIn(ls: Listing[]): string | undefined {
  const dates = new Set(ls.map((l) => /[?&]date=(\d{4}-\d{2}-\d{2})/.exec(l.url)?.[1]).filter(Boolean));
  return dates.size === 1 ? [...dates][0] : undefined;
}

/** A step detail that names the date its hours are for; otherwise `fallback` is added in brackets (a date is always stated). */
export function withHoursDate(detail: string, fallback: string): string {
  return /\b(captured|stays on|as listed on|as shown on)\b/.test(detail) ? detail : `${detail} (${fallback})`;
}

/**
 * A step that kept the earlier reading because the new one was less than half as long, on any source:
 * its detail starts with "Warning:" and carries this phrase. Nappr's own reads "Warning: Nappr's page listed".
 */
export const HALVED_MARK = "; kept the earlier ";
/** The halved guard holds for at most this many consecutive crawls, and for at most this many days. */
export const HALVED_MAX_CRAWLS = 2;
export const HALVED_MAX_DAYS = 3;

/** Monday of the week containing `date`. */
export function weekOf(date: string): string {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

function newRunId(at: Date): string {
  const stamp = at.toISOString().replace(/[-:]/g, "").slice(0, 15);
  return `run-${stamp}-${randomUUID().slice(0, 4)}`;
}

function message(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 300);
}

function emptyRadar(at: string): Radar {
  return { generatedAt: at, inventoryMode: "demo", platforms: [], coverage: [], gaps: [], prices: [], slots: [] };
}

/**
 * A Google row is the same hotel only when the resolver would merge the two: names that agree by its rules (brands
 * veto, and neither side may have an identifying word the other lacks) at a distance it accepts. Nearness alone is
 * not enough: Google's nearest row to "Candlewood Suites Times Square" was the DoubleTree next door, and its website
 * filled the Candlewood's.
 */
export function sameHotel(g: GoogleHotel, h: Hotel): boolean {
  const own = nameKey(h.name);
  // A brand a platform gave (Dayuse's chain "TAPESTRY COLLECTION" for "The Bernic Hotel") counts as the name's own.
  const key = own.brand.name || !h.brand.name ? own : { ...own, brand: h.brand };
  return matchListings({ key: nameKey(g.name), lat: g.lat, lng: g.lng, address: g.address }, { key, lat: h.lat, lng: h.lng, address: h.address }).confidence > 0;
}

function websiteOf(url: string | undefined, hotel: Pick<Hotel, "name" | "brand">): string | undefined {
  // Google lists a reseller's booking page as the "website" of some small properties: that is not the hotel's own.
  // Nor is another group's page (a hilton.com DoubleTree page offered for a Candlewood Suites).
  if (!url || isThirdPartySite(url) || !websiteFitsHotel(url, hotel)) return undefined;
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return undefined;
  }
}

/**
 * Google attributes for hotels we know, and whitespace candidates for the rest: 3 to 5 star hotels in a priority
 * zone that are on no day-use platform. A candidate is built by the resolver (so it gets the same id, zone and brand
 * rules as every other hotel) from the Google row, then stripped of the presence that row would imply.
 */
export function applyGoogle(hotels: Hotel[], google: GoogleHotel[], capturedAt: string): { hotels: Hotel[]; matched: number; whitespace: number } {
  const out = hotels.map((h) => ({ ...h, sources: [...h.sources] }));
  const ids = new Set(out.map((h) => h.id));
  let matched = 0;
  let whitespace = 0;
  for (const g of google) {
    // A row carried from an earlier crawl keeps the date it was read.
    const source = { label: "Google Hotels", url: g.url, kind: "google" as const, capturedAt: g.capturedAt ?? capturedAt };
    const known = out.find((h) => sameHotel(g, h));
    if (known) {
      matched++;
      known.stars ??= g.stars;
      known.website ??= websiteOf(g.website, known);
      known.phone ??= g.phone;
      known.address ??= g.address;
      if (known.rating === undefined && g.rating !== undefined) {
        Object.assign(known, { rating: g.rating, reviewCount: g.reviewCount, ratingSource: "google" });
      }
      if (!known.sources.some((s) => s.url === g.url)) known.sources.push(source);
      continue;
    }
    if (g.attributesOnly) continue;
    if (g.category && g.category !== "hotel") continue;
    if ((g.stars ?? 0) < 3) continue;
    const [built] = resolveHotels(
      [
        {
          platform: "direct",
          platformHotelId: g.propertyToken,
          name: g.name,
          url: g.url,
          address: g.address,
          neighborhood: g.neighborhood,
          lat: g.lat,
          lng: g.lng,
          stars: g.stars,
          slots: [],
          offers: [],
          capturedAt,
          via: "integration",
        },
      ],
      null,
    );
    if (!built || !built.zone.priority || built.isMotel || ids.has(built.id)) continue;
    ids.add(built.id);
    whitespace++;
    out.push({
      ...built,
      presence: [],
      napprStatus: "not_on_nappr",
      napprVia: undefined,
      website: websiteOf(g.website, built),
      phone: g.phone,
      rating: g.rating,
      reviewCount: g.reviewCount,
      ratingSource: g.rating !== undefined ? "google" : undefined,
      sources: [source],
    });
  }
  return { hotels: out, matched, whitespace };
}

/** What the overnight step read: the rates, and why the other hotels asked about have none. */
export interface TonightRead {
  rates: Map<string, OvernightRate>;
  /** Leads looked at, best first, until `max` had a Google Hotels match. */
  scanned: number;
  asked: number;
  /** Leads looked at that Google Hotels was never matched to, so there is no property to ask about. */
  noMatch: number;
  noRate: number;
  nameDiffers: number;
  notReturned: number;
}

/**
 * The night's offers on Google Hotels for the best leads Google was matched to: one `googlehotels/hotel` call for up
 * to `max` hotels, check-in `date` (New York), one night. Without a key the client throws StringKeyRequiredError.
 */
export async function readTonight(string: StringClient, leads: Lead[], date: string, capturedAt: string, max = TONIGHT_MAX_LEADS): Promise<TonightRead> {
  const targets: OvernightTarget[] = [];
  let scanned = 0;
  for (const lead of leads) {
    if (targets.length >= max) break;
    scanned++;
    const h = lead.hotel;
    const token = h.sources.filter((s) => s.kind === "google").map((s) => tokenOf(s.url)).find(Boolean);
    if (!token) continue;
    const brands = [h.brand.name, h.brand.parent].filter((b): b is string => !!b);
    targets.push({ hotelId: h.id, name: h.name, token, website: h.website, brands });
  }
  const reads = targets.length ? await readOvernightRates(string, targets, date, capturedAt) : [];
  const rates = new Map<string, OvernightRate>();
  for (const r of reads) if (r.rate) rates.set(r.hotelId, r.rate);
  const missing = (why: string) => reads.filter((r) => r.missing === why).length;
  return {
    rates,
    scanned,
    asked: targets.length,
    noMatch: scanned - targets.length,
    noRate: missing("no_rate"),
    nameDiffers: missing("name_differs"),
    notReturned: missing("not_returned"),
  };
}

/** The Runs line for the overnight step. Says which night, and why a hotel asked about has no rate. */
export function tonightDetail(read: TonightRead, date: string): string {
  if (read.asked === 0) return `None of the top ${read.scanned} leads has a Google Hotels match, so no hotel was asked about`;
  const own = [...read.rates.values()].filter((r) => r.ownSite).length;
  const parts = [
    `${read.rates.size} of ${read.asked} hotels priced for the night of ${shortDate(date)} (lowest nightly rate before taxes; ${own} also list the hotel’s own website)`,
  ];
  if (read.noRate) parts.push(`${read.noRate} with no priced offer`);
  if (read.nameDiffers) parts.push(`${read.nameDiffers} left out because Google’s property has another name`);
  if (read.notReturned) parts.push(`${read.notReturned} not returned`);
  if (read.noMatch) parts.push(`${read.noMatch} of the top ${read.scanned} leads have no Google Hotels match and were not asked`);
  return parts.join("; ");
}

/** Hotels with their overnight rate from `rates`, by id; a hotel not in `rates` keeps none. */
export function withOvernight(hotels: Hotel[], rates: ReadonlyMap<string, OvernightRate>): Hotel[] {
  return hotels.map((h) => {
    const rate = rates.get(h.id);
    if (rate) return { ...h, overnight: rate };
    if (!h.overnight) return h;
    const { overnight: _old, ...rest } = h;
    return rest;
  });
}

/** The evidence of a direct sale becomes a `direct` listing, which the resolver merges into the hotel. */
function directListing(hotel: Hotel, sale: { url: string; evidence: string }, capturedAt: string): Listing {
  return {
    platform: "direct",
    platformHotelId: hotel.id,
    name: hotel.name,
    url: sale.url,
    address: hotel.address,
    city: hotel.city,
    state: hotel.state,
    zip: hotel.zip,
    lat: hotel.lat,
    lng: hotel.lng,
    slots: [],
    offers: [],
    labels: [sale.evidence],
    capturedAt,
    via: "search",
  };
}

/** How many of the newest runs in a row kept the earlier reading of step `id` (the halved guard). */
export function consecutiveHalved(runs: Run[], id: string): number {
  let n = 0;
  for (const run of runs) {
    const step = run.steps.find((x) => x.id === id);
    if (!step?.detail?.startsWith("Warning: ") || !step.detail.includes(HALVED_MARK)) break;
    n++;
  }
  return n;
}

/**
 * The Google Hotels rows an earlier dataset applied, rebuilt from its hotels (a dataset keeps hotels, not raw rows):
 * one per hotel with a Google source, carrying what that hotel holds now. Rows for hotels on a platform only fill in
 * attributes; a whitespace hotel's row can make it a candidate again. Each keeps the date it was read.
 */
export function googleRowsOf(dataset: Pick<Dataset, "snapshot"> | null): GoogleHotel[] {
  const rows: GoogleHotel[] = [];
  for (const h of dataset?.snapshot.hotels ?? []) {
    const source = h.sources.find((s) => s.kind === "google");
    if (!source) continue;
    const google = h.ratingSource === "google";
    rows.push({
      propertyToken: /\/entity\/([^/?#]+)/.exec(source.url)?.[1] ?? h.id,
      name: h.name,
      url: source.url,
      category: "hotel",
      stars: h.stars,
      rating: google ? h.rating : undefined,
      reviewCount: google ? h.reviewCount : undefined,
      lat: h.lat,
      lng: h.lng,
      website: h.website,
      phone: h.phone,
      address: h.address,
      neighborhood: h.neighborhood,
      zone: h.zone.id,
      attributesOnly: h.presence.length > 0,
      capturedAt: source.capturedAt,
    });
  }
  return rows;
}

/**
 * A dataset may not replace the one served when it has lost more than this share of its leads, of its contacts, or of
 * its contacts' sendable email addresses.
 */
export const MAX_LEAD_LOSS = 0.2;

/** Contacts across all leads, and how many of them have an address a draft may be sent to (hasSendableEmail). */
function peopleIn(leads: Lead[]): { contacts: number; emails: number } {
  const all = leads.flatMap((l) => l.contacts);
  return { contacts: all.length, emails: all.filter(hasSendableEmail).length };
}

/** The sources a dataset has anything from: platforms with listings, and Google Hotels when a hotel cites it. */
function sourcesIn(snapshot: Snapshot): (PlatformId | "google")[] {
  // Hotels' own sites are not a source that can go dark: earlier finds carry forward unless the rules reject them.
  const out = new Set<PlatformId | "google">(snapshot.listings.map((l) => l.platform).filter((p) => p !== "direct"));
  if (snapshot.hotels.some((h) => h.sources.some((s) => s.kind === "google"))) out.add("google");
  return [...out];
}

/** "a", "a and b", "a, b and c". */
function andList(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * A served dataset at least this many days older than the crawl is replaced even by a worse one (fewer leads, a source
 * gone), so a real change in the market is not held back for ever. A keyless crawl never replaces a keyed dataset.
 */
export const PUBLISH_HOLD_DAYS = 3;

export interface Hold {
  /** Completes "Kept the previous dataset because …". */
  why: string;
  /** Holds however old the served dataset is. */
  always: boolean;
}

/**
 * Why a new dataset should not replace `previous` as the one the app shows, or undefined when it may. A crawl that
 * is clearly worse than what is served is kept as a run only: one built without STRING_API_KEY over one built with
 * it, one with nothing from a source the served one has, or one with more than MAX_LEAD_LOSS fewer leads, contacts or
 * sendable email addresses (a crawl whose contact lookups were skipped or failed must not wipe the ones found before).
 */
export function holdReason(previous: Dataset | null, next: { snapshot: Snapshot; leads: Lead[]; keyless: boolean }): Hold | undefined {
  if (!previous || previous.leads.length === 0) return undefined;
  const builtBy = previous.runs.find((r) => r.id === previous.snapshot.runId);
  if (next.keyless && builtBy && !builtBy.keyless) {
    return { why: "this crawl ran without STRING_API_KEY and the dataset it would replace was built with one", always: true };
  }
  const now = new Set(sourcesIn(next.snapshot));
  const lost = sourcesIn(previous.snapshot).filter((p) => !now.has(p));
  if (lost.length) {
    return { why: `it has nothing from ${andList(lost.map((p) => SOURCE_NAME[p]))}, which the dataset it would replace has`, always: false };
  }
  if (next.leads.length < previous.leads.length * (1 - MAX_LEAD_LOSS)) {
    const pct = Math.round(MAX_LEAD_LOSS * 100);
    return { why: `it has ${next.leads.length} leads against ${previous.leads.length} in the dataset it would replace (more than ${pct}% fewer)`, always: false };
  }
  const before = peopleIn(previous.leads);
  const after = peopleIn(next.leads);
  for (const [count, what] of [["contacts", "contacts"], ["emails", "sendable email addresses"]] as const) {
    if (after[count] < before[count] * (1 - MAX_LEAD_LOSS)) {
      const pct = Math.round(MAX_LEAD_LOSS * 100);
      return { why: `it has ${after[count]} ${what} against ${before[count]} in the dataset it would replace (more than ${pct}% fewer)`, always: false };
    }
  }
  return undefined;
}

/**
 * The hold that stops `next` (crawled on `date`) replacing `served`, once the served dataset's age is weighed
 * (PUBLISH_HOLD_DAYS), with that age; undefined when it may replace it. The publish step and scripts/seed.ts both use it.
 */
export function publishHold(
  served: Dataset | null,
  next: { snapshot: Snapshot; leads: Lead[]; keyless: boolean },
  date: string,
): (Hold & { age: number; held: boolean }) | undefined {
  const hold = holdReason(served, next);
  if (!hold || !served) return undefined;
  const age = daysBetween(served.snapshot.date, date);
  return { ...hold, age, held: hold.always || age < PUBLISH_HOLD_DAYS };
}

/** A partly read paginated source: the listings to use, and which of them came from the earlier reading. */
export interface CarriedForward {
  listings: Listing[];
  carried: Listing[];
  /** False when the failed pages' hotels could not be told apart, so every earlier hotel not seen today was kept. */
  known: boolean;
}

/**
 * Today's listings of a source some of whose pages failed, plus the earlier reading's listings of the hotels those
 * pages would have shown (matched by the platform's hotel id, or by the hotel's own URL). A hotel missing from a page
 * that did load is gone and is not carried forward. With a fixed sort order (Dayuse) a failed page's hotels are the
 * earlier ones that sat between the hotels around it (hotels that swapped places nearby do not matter); when the
 * order around a failed page does not hold, or the source has none, every earlier hotel today's pages did not show is
 * carried forward (`known: false`).
 */
export function carryForward(earlier: Listing[], today: Listing[], paged: PagedRead): CarriedForward {
  if (paged.complete) return { listings: today, carried: [], known: true };
  const ids = new Set(today.map((l) => l.platformHotelId));
  // DayBreak's Markdown has no hotel id, but a card's own URL names the hotel. A URL several listings share does not.
  const urlCount = new Map<string, number>();
  for (const l of today) urlCount.set(l.url, (urlCount.get(l.url) ?? 0) + 1);
  const seen = (l: Listing) => ids.has(l.platformHotelId) || urlCount.get(l.url) === 1;
  const unseen = uniqueListings(earlier.filter((l) => !seen(l)));
  const placed = paged.ordered ? placeInOrder(earlier, today, paged, unseen) : undefined;
  if (placed) return { ...placed, known: true };
  return { listings: uniqueListings([...today, ...unseen]), carried: unseen, known: false };
}

/** Carried listings put where the failed pages were, so the next crawl can rely on the order again. */
function placeInOrder(earlier: Listing[], today: Listing[], paged: PagedRead, unseen: Listing[]): Omit<CarriedForward, "known"> | undefined {
  const at = new Map(earlier.map((l, i) => [l.platformHotelId, i]));
  const positions = (pages: (string[] | undefined)[]) =>
    [...new Set(pages.flatMap((ids) => ids ?? []))].map((id) => at.get(id)).filter((i): i is number => i !== undefined);
  const missing = new Set(unseen.map((l) => l.platformHotelId));
  const byId = new Map(today.map((l) => [l.platformHotelId, l]));
  const out: Listing[] = [];
  const carried: Listing[] = [];
  for (const [page, ids] of paged.ids.entries()) {
    if (ids) {
      out.push(...ids.map((id) => byId.get(id)).filter((l): l is Listing => !!l));
      continue;
    }
    // The gap runs from the latest earlier position of today's hotels before the failed page to the earliest one
    // after it, so hotels that swapped places on the pages around it do not matter. A side with only failed pages (or
    // none) runs to that end of the earlier reading; a side with pages that loaded but no anchor leaves it unknown.
    const before = paged.ids.slice(0, page);
    const after = paged.ids.slice(page + 1);
    const fromAt = positions(before);
    const toAt = positions(after);
    if ((fromAt.length === 0 && before.some(Boolean)) || (toAt.length === 0 && after.some(Boolean))) return undefined;
    const from = fromAt.length ? Math.max(...fromAt) : -1;
    const to = toAt.length ? Math.min(...toAt) : earlier.length;
    if (from >= to) return undefined;
    for (const l of earlier.slice(from + 1, to)) {
      if (!missing.delete(l.platformHotelId)) continue;
      carried.push(l);
      out.push(l);
    }
  }
  return { listings: uniqueListings([...out, ...today]), carried };
}

/** "page 4", "pages 3 and 4", "pages 2, 3 and 4". */
function pageList(pages: number[]): string {
  return pages.length === 1 ? `page ${pages[0]}` : `pages ${pages.slice(0, -1).join(", ")} and ${pages.at(-1)}`;
}

/**
 * "page 4 failed after 3 tries", "page 4 failed after 1 try (the credit budget could not cover another)",
 * "page 4 failed after 1 try (String could not reach it)", "page 5 was not read (the time allowed for listing pages ran out)".
 */
function failedText(failed: FailedPage[]): string {
  const groups = new Map<string, { tries: number; why: string; pages: number[] }>();
  for (const f of failed) {
    const why =
      f.tries === 0 && !f.late ? "the credit budget was used up"
      : f.budget ? "the credit budget could not cover another"
      : f.late ? LATE_TEXT
      : f.unreachable ? "String could not reach it"
      : "";
    const key = `${f.tries}|${why}`;
    const group = groups.get(key) ?? { tries: f.tries, why, pages: [] };
    group.pages.push(f.page);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ tries, why, pages }) =>
      tries === 0
        ? `${pageList(pages)} ${pages.length === 1 ? "was" : "were"} not read (${why})`
        : `${pageList(pages)} failed after ${triesText(tries)}${why ? ` (${why})` : ""}`,
    )
    .join(" and ");
}

/** The New York dates the listings were read on: "Dec 11", "Dec 10 to Dec 11", or "". */
function datesText(ls: Listing[]): string {
  const dates = [...new Set(ls.map((l) => (Number.isFinite(Date.parse(l.capturedAt)) ? localDate(new Date(l.capturedAt)) : "")).filter(Boolean))].sort();
  if (dates.length <= 1) return dates.map(shortDate).join("");
  return `${shortDate(dates[0])} to ${shortDate(dates.at(-1)!)}`;
}

/** The New York date a listing was read on, or "" when its `capturedAt` does not parse. */
function readDateOf(l: Listing): string {
  return Number.isFinite(Date.parse(l.capturedAt)) ? localDate(new Date(l.capturedAt)) : "";
}

/** Leaves out of `kept` the carried listings read more than CARRY_MAX_DAYS days before `date`; returns those left out. */
export function dropTooOld(kept: CarriedForward, date: string): { kept: CarriedForward; tooOld: Listing[] } {
  const old = (l: Listing) => {
    const on = readDateOf(l);
    return !on || daysBetween(on, date) > CARRY_MAX_DAYS;
  };
  const tooOld = kept.carried.filter(old);
  if (tooOld.length === 0) return { kept, tooOld };
  const out = new Set(tooOld);
  return {
    kept: { ...kept, listings: kept.listings.filter((l) => !out.has(l)), carried: kept.carried.filter((l) => !out.has(l)) },
    tooOld,
  };
}

/** What happened to the failed pages and what was carried forward, for the step detail. */
function carriedText(paged: PagedRead, kept: CarriedForward, earlierOn: string, tooOld: Listing[] = []): string {
  const failed = failedText(paged.failed);
  const n = kept.carried.length;
  if (paged.complete) return `${failed}, but the pages that loaded still list every hotel, so none is carried forward`;
  const readings = (ls: Listing[]) => {
    const dates = datesText(ls);
    return !dates ? "an earlier reading" : dates.includes(" to ") ? `the readings of ${dates}` : `the reading of ${dates}`;
  };
  const oldFrom = readings(tooOld);
  const old = tooOld.length
    ? `${tooOld.length === 1 ? "1 hotel" : `${tooOld.length} hotels`} from ${oldFrom} ${tooOld.length === 1 ? "was" : "were"} not carried forward because ${oldFrom.startsWith("the readings") ? "those readings are" : "that reading is"} more than ${CARRY_MAX_DAYS} days old`
    : "";
  if (n === 0) {
    if (old) return `${failed}; ${old}`;
    return earlierOn
      ? `${failed}; no hotel from the reading of ${shortDate(earlierOn)} needs carrying forward`
      : `${failed}, and there is no earlier reading to carry forward from`;
  }
  const from = readings(kept.carried);
  const unknown = kept.known
    ? ""
    : ` (which hotels were on ${pageList(paged.failed.map((f) => f.page))} cannot be told, so every earlier hotel the other pages did not show is kept${old ? " unless it is too old" : ""})`;
  return `${failed}, so ${n === 1 ? "1 hotel is" : `${n} hotels are`} carried forward from ${from}${unknown}${old ? `; ${old}` : ""}`;
}

export async function runPipeline(opts: PipelineOptions, deps: PipelineDeps): Promise<Dataset> {
  const { store, string } = deps;
  const startedAt = new Date();
  const capturedAt = startedAt.toISOString();
  const pageDeadline = startedAt.getTime() + PAGE_DEADLINE_MS;
  const date = opts.date ?? localDate(startedAt);
  // Date-specific requests always ask for a whole day of availability; the snapshot keeps the crawl date.
  const stayDate = stayDateFor(date);
  const selected = (p: PlatformId) => !opts.sources || opts.sources.includes(p);
  const previous = await store.get<Dataset>(KEYS.dataset).catch(() => null);
  const previousListings = (p: PlatformId) => previous?.snapshot.listings.filter((l) => l.platform === p) ?? [];
  /** When the previous crawl's listings for a source were read: its recorded date, else the listings' own. */
  const previousReadOn = (p: PlatformId) => previous?.snapshot.sources?.[p]?.readOn ?? readOnOf(previousListings(p));
  const sources: NonNullable<Snapshot["sources"]> = {};
  const record = (p: PlatformId, readOn: string, ok: boolean, via?: CaptureMethod) => {
    sources[p] = { readOn, ok, ...(via ? { via } : {}) };
  };

  const run: Run = {
    id: opts.runId ?? newRunId(startedAt),
    trigger: opts.trigger,
    status: "running",
    startedAt: capturedAt,
    keyless: !string.hasKey,
    steps: STEPS.map((s) => ({ ...s, status: "pending", calls: [] })),
    totals: { calls: 0, cached: 0, credits: 0, listings: 0, hotels: 0, leads: 0, alerts: 0 },
  };

  const listings = new Map<PlatformId, Listing[]>();
  let inventory: NapprInventory | null = null;
  let google: GoogleHotel[] = [];
  let hotels: Hotel[] = [];
  let leads: Lead[] = [];
  let radar: Radar = emptyRadar(capturedAt);
  let alerts: Alert[] = [];
  let brief: Brief | null = null;
  let budgetOut = false;
  let coreFailed = false;

  const allListings = () => [...listings.values()].flat();
  const rebuild = () => {
    hotels = applyGoogle(resolveHotels(allListings(), inventory, opts.napprProviders), google, capturedAt).hotels;
  };

  async function progress(step: RunStep): Promise<void> {
    const calls = run.steps.flatMap((s) => s.calls);
    run.totals = {
      calls: calls.length,
      cached: calls.filter((c) => c.cached).length,
      credits: calls.reduce((sum, c) => sum + (c.credits ?? 0), 0),
      listings: allListings().length,
      hotels: hotels.length,
      leads: leads.length,
      alerts: alerts.length,
    };
    try {
      await store.set(KEYS.run(run.id), run);
      await deps.onProgress?.(run, step);
    } catch {
      // Progress reporting is best effort; the final run record is written at the end.
    }
  }

  async function step(id: string, body: (s: RunStep) => Promise<void>, usesString = true): Promise<void> {
    const s = run.steps.find((x) => x.id === id)!;
    s.status = "running";
    s.startedAt = new Date().toISOString();
    await progress(s);
    const unsubscribe = string.onCall((call: StringCall) => {
      s.calls.push(call);
      if (call.replayUrl) s.replayUrl = call.replayUrl;
    });
    try {
      if (usesString && budgetOut) throw new Skip(BUDGET_REASON);
      await body(s);
      const failed = s.calls.filter((c) => !c.ok);
      if (s.status === "running" && s.calls.length > 0 && failed.length === s.calls.length) {
        // Nothing came back, so "0 found" would be a false negative.
        s.status = "error";
        s.error = `All ${failed.length} String calls failed (first: ${failed[0].error ?? `HTTP ${failed[0].httpStatus}`})`;
      }
      if (s.status === "running") s.status = "done";
    } catch (err) {
      if (err instanceof StringBudgetError) budgetOut = true;
      if (err instanceof Skip || err instanceof StringBudgetError || err instanceof StringKeyRequiredError) {
        s.status = "skipped";
        s.skippedReason = err instanceof StringBudgetError ? BUDGET_REASON : err instanceof StringKeyRequiredError ? KEY_REASON : err.message;
      } else {
        s.status = "error";
        s.error = message(err);
      }
    } finally {
      unsubscribe();
      s.endedAt = new Date().toISOString();
      await progress(s);
    }
  }

  /**
   * A source that suddenly lists under half the hotels it listed last time far more likely served a short page than
   * lost its hotels: the earlier listing is kept, so no hotel vanishes or flips to "not on Nappr" and no delisting
   * alert is raised from it. The guard holds for at most two crawls in a row or three days; then the new listing is
   * accepted, with a note saying so. Returns "kept", the note, or undefined when the listing is not that short.
   */
  function halvedGuard(s: RunStep, p: PlatformId, fresh: Listing[]): "kept" | string | undefined {
    const before = previousListings(p);
    if (before.length === 0 || fresh.length * 2 >= before.length) return undefined;
    const guardedBefore = consecutiveHalved(previous?.runs ?? [], p);
    const keptOn = previousReadOn(p) || date;
    const age = daysBetween(keptOn, date);
    if (guardedBefore < HALVED_MAX_CRAWLS && age < HALVED_MAX_DAYS) {
      listings.set(p, before);
      s.detail = `Warning: ${SOURCE_NAME[p]}'s page listed ${fresh.length} hotels against ${before.length} last time${HALVED_MARK}listing (read ${shortDate(keptOn)}).`;
      s.counts = { listings: before.length, listed: fresh.length };
      const prev = previous?.snapshot.sources?.[p];
      record(p, keptOn, true, prev?.via ?? before[0]?.via);
      return "kept";
    }
    return `Accepted: shorter than the earlier listing of ${before.length} for ${guardedBefore + 1} crawls in a row or ${age} days.`;
  }

  function reuse(s: RunStep, p: PlatformId, why: string): void {
    const old = previousListings(p);
    listings.set(p, old);
    s.status = "skipped";
    const readOn = previousReadOn(p);
    s.skippedReason = (old.length ? `${why} Reused ${old.length} listings read ${shortDate(readOn || previous!.snapshot.date)}.` : why).trim();
    s.counts = { listings: old.length };
    const prev = previous?.snapshot.sources?.[p];
    if (old.length) record(p, readOn, prev?.ok ?? true, prev?.via ?? old[0]?.via);
    else record(p, readOn || date, false);
  }

  async function fetchStep(p: PlatformId, crawl: (c: StringClient, at: string, o: PageOptions) => Promise<CrawlOutput>): Promise<void> {
    await step(p, async (s) => {
      if (!selected(p)) return reuse(s, p, "Not selected for this run.");
      if (budgetOut) return reuse(s, p, `${BUDGET_REASON}.`);
      try {
        const out = await crawl(string, capturedAt, { pause: deps.pause, deadline: pageDeadline });
        if (out.listings.length === 0) throw new Error(`No listings came back. ${out.detail}`);
        // These pages take no date: they show the hours (or, for ResortPass, the day rooms) listed when read.
        const hours = `${p === "resortpass" ? "read" : "hours as listed"} on ${shortDate(date)}`;
        if (out.paged?.failed.length) {
          // Some pages never loaded: today's pages plus the earlier reading of the hotels those pages would have
          // listed, so a bad page does not look like mass delisting. A warning, as with the Nappr guard.
          if (out.paged.failed.some((f) => f.budget)) budgetOut = true;
          const earlier = previousListings(p);
          // A listing read more than CARRY_MAX_DAYS days ago says too little about today to stand in for it.
          const { kept, tooOld } = dropTooOld(carryForward(earlier, out.listings, out.paged), date);
          const guard = halvedGuard(s, p, kept.listings);
          if (guard === "kept") return;
          listings.set(p, kept.listings);
          s.detail = `Warning: ${out.detail}; ${carriedText(out.paged, kept, earlier.length ? previousReadOn(p) : "", tooOld)}; ${hours}`;
          const carriedOn = datesText(kept.carried);
          if (carriedOn && carriedOn !== shortDate(date)) s.detail += ` (${carriedOn} for those carried forward)`;
          if (guard) s.detail += `. ${guard}`;
          s.counts = { listings: kept.listings.length, carried: kept.carried.length };
          // Read today, in part: the carried listings keep the date they were read (`capturedAt`).
          record(p, date, true, "fetch");
          return;
        }
        const guard = halvedGuard(s, p, out.listings);
        if (guard === "kept") return;
        listings.set(p, out.listings);
        s.detail = `${out.detail}; ${hours}${guard ? `. ${guard}` : ""}`;
        s.counts = { listings: out.listings.length };
        record(p, date, true, "fetch");
      } catch (err) {
        if (err instanceof StringBudgetError) {
          budgetOut = true;
          return reuse(s, p, `${BUDGET_REASON}.`);
        }
        // A failed source keeps its last known listings, so one bad night does not look like mass delisting.
        reuse(s, p, "");
        s.status = "error";
        s.error = [message(err), s.skippedReason].filter(Boolean).join(" ");
        s.skippedReason = undefined;
      }
    }, false);
  }

  async function browserStep(
    p: BrowserPlatform,
    crawl: (onSession: (info: { sessionId?: string; watchUrl?: string }) => void) => Promise<CrawlOutput>,
    parseSaved: (html: string, at: string) => Listing[],
    /** What was used and from where; ends with the saved-page provenance. */
    savedDetail: (html: string, listings: Listing[]) => string = (_html, ls) => `${ls.length} hotels from the saved page`,
  ): Promise<void> {
    await step(p, async (s) => {
      if (!selected(p)) return reuse(s, p, "Not selected for this run.");
      const saved = opts.fallbackHtml?.[p];
      const savedAt = opts.fallbackHtml?.capturedAt ?? "";
      const savedOn = savedAt.slice(0, 10);
      /**
       * Without a live read: the previous crawl's listings when they are newer than the saved page, else the saved
       * page. The saved page is the last resort.
       */
      const useSaved = (why: string): void => {
        const old = previousListings(p);
        if (!saved || (old.length > 0 && previousReadOn(p) > savedOn)) return reuse(s, p, why);
        const at = savedAt.length === 10 ? `${savedAt}T12:00:00.000Z` : savedAt;
        // Parsed offline from a saved page: "saved", never "browser" (nothing is shown as live that was not).
        const out = parseSaved(saved, at).map((l) => ({ ...l, via: "saved" as const }));
        listings.set(p, out);
        s.status = "skipped";
        s.skippedReason = `${why} Used the public page saved on ${savedOn}.`.trim();
        s.counts = { listings: out.length };
        const stay = stayDateIn(out);
        const when = stay ? `hours for stays on ${shortDate(stay)}` : `hours as listed on ${shortDate(savedOn)}`;
        s.detail = withHoursDate(savedDetail(saved, out), when);
        record(p, savedOn, true, "saved");
      };
      if (!string.hasKey) return useSaved(BROWSER_KEY_REASON);
      if (budgetOut) return useSaved(`${BUDGET_REASON}.`);
      try {
        const out = await crawl(async (info) => {
          s.watchUrl = info.watchUrl;
          await progress(s);
        });
        if (out.listings.length === 0) throw new Error(`No listings came back. ${out.detail}`);
        const guard = halvedGuard(s, p, out.listings);
        if (guard === "kept") return;
        listings.set(p, out.listings);
        s.detail = guard ? `${out.detail}. ${guard}` : withHoursDate(out.detail, `hours as listed on ${shortDate(date)}`);
        s.counts = { listings: out.listings.length };
        record(p, date, true, "browser");
      } catch (err) {
        if (err instanceof StringBudgetError) {
          budgetOut = true;
          return useSaved(`${BUDGET_REASON}.`);
        }
        // Keep the data complete, but the step stays an error: the live session failed.
        useSaved("");
        if (sources[p]) sources[p]!.ok = sources[p]!.ok && listings.get(p)!.length > 0;
        s.status = "error";
        s.error = [message(err), s.skippedReason].filter(Boolean).join(" ");
        s.skippedReason = undefined;
      }
    }, false);
  }

  // 1-3. Plain fetches.
  await fetchStep("dayuse", crawlDayuse);
  await fetchStep("daybreak", crawlDaybreak);
  await fetchStep("resortpass", crawlResortPass);

  // 4-6. String Browser.
  await browserStep("hotelsbyday", (onSession) => crawlHotelsByDay(string, { capturedAt, onSession }), parseHotelsByDay);
  await browserStep(
    "byhours",
    (onSession) => crawlByhours(string, { capturedAt, onSession }),
    (html, at) => parseSavedByhours(html, opts.fallbackHtml?.byhoursData, at).listings,
    (html) => parseSavedByhours(html, opts.fallbackHtml?.byhoursData, opts.fallbackHtml?.capturedAt ?? "").detail,
  );
  await browserStep("nappr", (onSession) => crawlNappr(string, { capturedAt, date: stayDate, onSession }), parseNapprListing);

  // Earlier runs' direct-seller findings carry forward; this run only checks hotels not yet known to sell direct. A
  // find whose evidence today's rules reject (a pool day pass is not a day room) is dropped, and the step says so.
  const earlierDirect = previousListings("direct");
  listings.set("direct", earlierDirect.filter((l) => !l.labels?.length || offersDayRoom(l.labels[0])));
  const directDropped = earlierDirect.length - listings.get("direct")!.length;

  // 7. Resolve.
  await step("resolve", async (s) => {
    const napprListings = listings.get("nappr") ?? [];
    inventory = napprListings.length ? buildDemoInventory(napprListings, opts.napprProviders) : null;
    rebuild();
    const onNappr = hotels.filter((h) => h.napprStatus !== "not_on_nappr").length;
    s.detail = `${hotels.length} hotels from ${allListings().length} listings; ${onNappr} on Nappr, ${hotels.length - onNappr} not on Nappr`;
    s.counts = { listings: allListings().length, hotels: hotels.length, onNappr };
  }, false);
  coreFailed = run.steps.find((x) => x.id === "resolve")!.status === "error";

  const provisional = (): Lead[] => {
    try {
      return buildLeads(hotels, {});
    } catch {
      return [];
    }
  };

  // 8. Dayuse hotel pages: exact per-slot prices for the best leads that are on Dayuse.
  await step("dayuse-detail", async (s) => {
    if (!selected("dayuse")) throw new Skip("Dayuse not selected for this run.");
    const max = opts.maxDetailFetches ?? 20;
    // Ranked candidates, a few past `max`: a page that would cost credits the budget no longer has is passed over
    // (cached pages are free), so a zero-budget rebuild still uses every page already in today's cache.
    const targets = provisional()
      .map((l) => l.hotel.presence.find((p) => p.platform === "dayuse")?.platformHotelId)
      .filter((id): id is string => !!id)
      .slice(0, max * CANDIDATE_FACTOR);
    const dayuse = listings.get("dayuse") ?? [];
    let read = 0;
    let offers = 0;
    let tried = 0;
    let unaffordable = 0;
    for (const id of targets) {
      if (tried >= max) break;
      const i = dayuse.findIndex((l) => l.platformHotelId === id);
      if (i < 0) continue;
      let detail: Awaited<ReturnType<typeof crawlDayuseHotel>>;
      try {
        detail = await crawlDayuseHotel(string, dayuse[i], date);
      } catch (err) {
        if (!(err instanceof StringBudgetError)) throw err;
        unaffordable++;
        continue;
      }
      tried++;
      if (!detail) continue;
      dayuse[i] = applyDayuseDetail(dayuse[i], detail);
      read++;
      offers += detail.offers.length;
    }
    // Nothing affordable: skipped, but later steps still run on whatever is cached.
    if (tried === 0 && unaffordable > 0) Object.assign(s, { status: "skipped", skippedReason: BUDGET_REASON });
    if (unaffordable) s.detail = `${unaffordable} pages passed over: not in today’s cache and the credit budget is used up. `;
    rebuild();
    // Dayuse hotel pages take no stay date: they show the hours and prices of the day they are read.
    s.detail = `${s.detail ?? ""}${read} of ${tried} hotel pages read, ${offers} priced windows (as shown on ${shortDate(date)}; these pages take no stay date)`;
    s.counts = { pages: read, offers };
  });

  // 9. Google Hotels: attributes and whitespace (site integration, key only). Without a fresh read (no key, no budget,
  // a failure) the rows the previous dataset applied are applied again, as the browser sources reuse their last read,
  // so one keyless or failed night does not strip its whitespace hotels, websites, ratings and addresses.
  const earlierGoogle = googleRowsOf(previous);
  const googleReadOn = (rows: GoogleHotel[]) => {
    const on = rows.map((g) => g.capturedAt ?? "").filter((at) => Number.isFinite(Date.parse(at))).sort().at(-1);
    return on ? localDate(new Date(on)) : "";
  };
  await step("google", async (s) => {
    /** Applies the earlier rows; returns `why` (no full stop) and what was reused, for the step. */
    const carry = (why: string): string => {
      google = earlierGoogle;
      rebuild();
      if (earlierGoogle.length === 0) return why;
      s.counts = { reused: earlierGoogle.length };
      const on = googleReadOn(earlierGoogle);
      return `${why ? `${why}. ` : ""}Reused the Google Hotels details of ${earlierGoogle.length} hotels${on ? ` read ${shortDate(on)}` : ""}.`;
    };
    if (!string.hasKey) throw new Skip(carry(KEY_REASON));
    if (budgetOut) throw new Skip(carry(BUDGET_REASON));
    let found: GoogleHotel[] = [];
    let nearby: GoogleHotel[] = [];
    try {
      found = await searchPriorityZones(string, stayDate, opts.maxWhitespaceQueries ?? 5);
      // Search rows carry no phone or address; one `hotel` call adds them for every row.
      const detailed = new Map((await hotelDetails(string, found, stayDate)).map((g) => [g.propertyToken, g]));
      google = found.map((g) => detailed.get(g.propertyToken) ?? g);
      // Neighbourhood by neighbourhood, for the websites of hotels we already know. Never fatal: the zones are in hand.
      try {
        const tokens = new Set(google.map((g) => g.propertyToken));
        nearby = (await searchNeighbourhoods(string, stayDate, opts.maxNeighbourhoodQueries)).filter((g) => !tokens.has(g.propertyToken));
      } catch (err) {
        if (!(err instanceof StringBudgetError)) console.warn(`Google Hotels neighbourhoods were not read: ${err instanceof Error ? err.message : String(err)}`);
      }
    } catch (err) {
      if (err instanceof StringBudgetError) {
        budgetOut = true;
        throw new Skip(carry(BUDGET_REASON));
      }
      if (err instanceof StringKeyRequiredError) throw new Skip(carry(KEY_REASON));
      throw new Error([message(err), carry("")].filter(Boolean).join(" "));
    }
    // Every call failed (String answers an error status without throwing): nothing was read, so it is a failure.
    const failed = s.calls.filter((c) => !c.ok);
    if (failed.length > 0 && failed.length === s.calls.length) {
      const first = failed[0].error ?? `HTTP ${failed[0].httpStatus}`;
      throw new Error([`All ${failed.length} String calls failed (first: ${first}).`, carry("")].filter(Boolean).join(" "));
    }
    google = [...google, ...nearby];
    const before = resolveHotels(allListings(), inventory, opts.napprProviders);
    const result = applyGoogle(before, google, capturedAt);
    // The same halved guard as the listing sources, on the hotels Google Hotels gave details to.
    const cited = (hs: Hotel[]) => hs.filter((h) => h.sources.some((x) => x.kind === "google")).length;
    const now = cited(result.hotels);
    if (earlierGoogle.length > 0 && now * 2 < earlierGoogle.length) {
      const guardedBefore = consecutiveHalved(previous?.runs ?? [], "google");
      const keptOn = googleReadOn(earlierGoogle) || date;
      const age = daysBetween(keptOn, date);
      if (guardedBefore < HALVED_MAX_CRAWLS && age < HALVED_MAX_DAYS) {
        google = earlierGoogle;
        hotels = applyGoogle(before, google, capturedAt).hotels;
        s.detail = `Warning: Google Hotels gave details for ${now} known or whitespace hotels against ${earlierGoogle.length} last time${HALVED_MARK}details (read ${shortDate(keptOn)}).`;
        s.counts = { found: found.length + nearby.length, reused: earlierGoogle.length, cited: now };
        return;
      }
    }
    hotels = result.hotels;
    const websites = hotels.filter((h) => h.website).length - before.filter((h) => h.website).length;
    s.detail = `${found.length} hotels around the priority zones and ${nearby.length} more by neighbourhood; ${result.matched} already known (${websites} with their own website), ${result.whitespace} whitespace candidates`;
    s.counts = { found: found.length + nearby.length, matched: result.matched, whitespace: result.whitespace, websites };
  }, false);

  // 10. Direct sellers: best leads first, priority zones first.
  await step("direct", async (s) => {
    if (!selected("direct")) throw new Skip("Not selected for this run.");
    const max = opts.maxDirectChecks ?? 8;
    const candidates = provisional()
      .filter((l) => !l.hotel.presence.some((p) => p.platform === "direct"))
      .sort((a, b) => Number(b.hotel.zone.priority) - Number(a.hotel.zone.priority) || a.rank - b.rank)
      .slice(0, max * CANDIDATE_FACTOR);
    const found: Listing[] = [];
    let checked = 0;
    let unaffordable = 0;
    for (const lead of candidates) {
      if (checked >= max) break;
      let sale: Awaited<ReturnType<typeof checkDirectSeller>>;
      try {
        sale = await checkDirectSeller(string, { name: lead.hotel.name, website: lead.hotel.website });
      } catch (err) {
        if (!(err instanceof StringBudgetError)) throw err;
        unaffordable++;
        continue;
      }
      checked++;
      if (sale) found.push(directListing(lead.hotel, sale, capturedAt));
    }
    // Nothing affordable: skipped, but later steps still run on whatever is cached.
    if (checked === 0 && unaffordable > 0) Object.assign(s, { status: "skipped", skippedReason: BUDGET_REASON });
    if (unaffordable) s.detail = `${unaffordable} hotels passed over: not in today’s cache and the credit budget is used up. `;
    listings.set("direct", [...(listings.get("direct") ?? []), ...found]);
    rebuild();
    s.detail = `${s.detail ?? ""}${checked} hotels checked, ${found.length} sell day-use on their own site`;
    if (directDropped) {
      s.detail += `; ${directDropped === 1 ? "1 earlier find was" : `${directDropped} earlier finds were`} dropped because the page offers no day room (a day pass to a pool or other amenity is not one)`;
    }
    s.counts = { checked, found: found.length };
  });

  // 11. Tonight's overnight rate for the best leads Google Hotels was matched to (site integration, key only). The
  // previous crawl's rates are kept for a night that is still close enough to compare; anything older is dropped.
  const overnight = new Map<string, OvernightRate>();
  for (const h of previous?.snapshot.hotels ?? []) {
    if (h.overnight && Math.abs(daysBetween(h.overnight.date, date)) <= TONIGHT_MAX_DAYS_APART) overnight.set(h.id, h.overnight);
  }
  await step("overnight", async (s) => {
    if (!string.hasKey) throw new Skip(KEY_REASON);
    const max = opts.maxOvernightLeads ?? TONIGHT_MAX_LEADS;
    if (max === 0) throw new Skip("Not selected for this run.");
    const read = await readTonight(string, provisional(), date, capturedAt, max);
    for (const [id, rate] of read.rates) overnight.set(id, rate);
    s.detail = tonightDetail(read, date);
    s.counts = { asked: read.asked, priced: read.rates.size, ownSite: [...read.rates.values()].filter((r) => r.ownSite).length };
  });

  // 12. Decision-makers for the top leads; earlier finds are reused.
  const contactsByHotel: Record<string, Contact[]> = {};
  await step("contacts", async (s) => {
    for (const key of await store.list("contacts/")) {
      const id = key.slice("contacts/".length);
      const hotel = hotels.find((h) => h.id === id);
      if (!hotel) continue;
      // Stored contacts may predate title clean-up ("General Manager| Hampton…"): normalise on every read.
      contactsByHotel[id] = ((await store.get<Contact[]>(key)) ?? []).map((c) => ({ ...c, title: normalizeTitle(c.title, hotel) }));
    }
    const max = opts.maxContactLookups ?? 25;
    const top = provisional().slice(0, max);
    let websites = 0;
    let looked = 0;
    let reused = 0;
    let withContact = 0;
    let ruleRead = 0;
    try {
      for (const lead of top) {
        if (contactsByHotel[lead.id]?.length) {
          reused++;
          withContact++;
          continue;
        }
        const { contacts, website } = await lookupContacts(lead.hotel, {
          string,
          llm: deps.llm ?? null,
          onFallback: (reason) => {
            ruleRead++;
            console.warn(`Contacts for ${lead.id} were read with rules: ${reason.slice(0, 300)}`);
          },
        });
        looked++;
        if (website) {
          websites++;
          hotels = hotels.map((h) => (h.id === lead.id && !h.website ? { ...h, website } : h));
        }
        if (contacts.length) {
          withContact++;
          contactsByHotel[lead.id] = contacts;
          await store.set(KEYS.contacts(lead.id), contacts);
        }
      }
    } catch (err) {
      if (!(err instanceof StringBudgetError) || looked + reused === 0) throw err;
      budgetOut = true;
      s.detail = `Stopped early: ${BUDGET_REASON.toLowerCase()}. `;
    }
    // Business emails for the people found, new or reused, from the email finder: each person is asked about once.
    const emails = { asked: 0, found: 0, verified: 0, stopped: undefined as string | undefined };
    if (deps.emailFinder) {
      const maxEmails = opts.maxEmailLookups ?? 20;
      for (const lead of top) {
        const known = contactsByHotel[lead.id];
        if (!known?.length || emails.asked >= maxEmails || emails.stopped) continue;
        const hotel = hotels.find((h) => h.id === lead.id) ?? lead.hotel;
        const filled = await fillEmails(hotel, known, deps.emailFinder, { max: maxEmails - emails.asked });
        emails.asked += filled.asked;
        emails.found += filled.found;
        emails.verified += filled.verified;
        emails.stopped = filled.stopped;
        if (filled.asked > 0) {
          contactsByHotel[lead.id] = filled.contacts;
          await store.set(KEYS.contacts(lead.id), filled.contacts);
        }
      }
      if (emails.stopped) console.warn(`${deps.emailFinder.name} stopped answering: ${emails.stopped}`);
    }
    s.detail = `${s.detail ?? ""}${looked} looked up, ${reused} reused; ${withContact} of ${top.length} with a decision-maker`;
    if (deps.emailFinder && (emails.asked || emails.stopped)) {
      s.detail += `; ${deps.emailFinder.name} asked about ${emails.asked} people: ${emails.verified} verified emails, ${emails.found - emails.verified} unverified`;
      if (emails.stopped) s.detail += " (it stopped answering before the end)";
    }
    if (websites) s.detail += `; ${websites} hotel websites found in the search results`;
    if (ruleRead) s.detail += `; ${ruleRead} read with rules because Claude could not read them`;
    s.counts = { lookedUp: looked, reused, withContact, websites, emailsAsked: emails.asked, emailsVerified: emails.verified };
  });

  // 13. Score, radar, alerts, brief.
  let snapshot: Snapshot = { date, capturedAt, runId: run.id, inventoryMode: "demo", hotels, listings: allListings(), sources };
  await step("score", async (s) => {
    hotels = withOvernight(hotels, overnight);
    leads = buildLeads(hotels, contactsByHotel);
    radar = buildRadar(hotels, inventory, leads);
    snapshot = { ...snapshot, hotels, listings: allListings() };
    const earlier = (await store.list("snapshots/")).filter((k) => k < KEYS.snapshot(date)).at(-1);
    const prevSnapshot = earlier ? await store.get<Snapshot>(earlier) : null;
    alerts = diffSnapshots(prevSnapshot, snapshot);
    const recent = await recentAlerts(store, date, alerts);
    brief = buildBrief({ alerts: recent.filter((a) => a.date >= weekOf(date)), leads, radar, weekOf: weekOf(date) });
    const tierA = leads.filter((l) => l.score.tier === "A").length;
    // With no earlier snapshot there is nothing to compare, as Today says ("Changes appear after the next one").
    s.detail = prevSnapshot
      ? `${leads.length} leads (${tierA} tier A), ${alerts.length} alerts against ${prevSnapshot.date}`
      : `${leads.length} leads (${tierA} tier A); nothing to compare yet`;
    s.counts = { leads: leads.length, tierA, alerts: alerts.length, gaps: radar.gaps.length };
  }, false);
  coreFailed ||= run.steps.find((x) => x.id === "score")!.status === "error";

  // 13. Publish, unless the new dataset is clearly worse than the one the app shows now (holdReason). A held dataset
  // stays a run result: its run is saved and says why, and nothing the app serves or diffs against changes.
  let publish = !coreFailed;
  await step("publish", async (s) => {
    if (coreFailed) throw new Skip("Matching or scoring failed, so the previous dataset was kept.");
    const hold = publishHold(previous, { snapshot, leads, keyless: !string.hasKey }, date);
    if (hold?.held) {
      publish = false;
      throw new Skip(`Kept the previous dataset because ${hold.why}.`);
    }
    s.detail = previous
      ? `Replaced the dataset of ${shortDate(previous.snapshot.date)} (${previous.leads.length} leads) with this one (${leads.length} leads)`
      : `First dataset: ${leads.length} leads`;
    if (hold) s.detail = `Warning: ${s.detail}, although ${hold.why}: that dataset is ${hold.age} days old`;
  }, false);

  run.status = coreFailed ? "error" : "done";
  run.error = coreFailed ? "Matching or scoring failed; the previous dataset was kept." : undefined;
  run.endedAt = new Date().toISOString();
  await progress(run.steps.at(-1)!);

  const dataset: Dataset = {
    snapshot,
    inventory,
    leads,
    radar,
    alerts: coreFailed ? (previous?.alerts ?? []) : await recentAlerts(store, date, alerts),
    brief,
    runs: [run, ...(previous?.runs ?? []).filter((r) => r.id !== run.id)].slice(0, KEEP_RUNS),
  };
  if (publish) {
    await store.set(KEYS.snapshot(date), snapshot);
    await store.set(KEYS.alerts(date), alerts);
    await store.set(KEYS.dataset, dataset);
  }
  return dataset;
}

/** Alerts of the last 14 days, most recent first, with today's from this run. */
async function recentAlerts(store: PipelineDeps["store"], date: string, today: Alert[]): Promise<Alert[]> {
  const from = KEYS.alerts(addDays(date, -(KEEP_ALERT_DAYS - 1)));
  const keys = (await store.list(KEYS.alertsPrefix)).filter((k) => k >= from && k < KEYS.alerts(date)).reverse();
  const older = await Promise.all(keys.map(async (k) => (await store.get<Alert[]>(k)) ?? []));
  return [...today, ...older.flat()];
}
