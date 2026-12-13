/**
 * Markets beyond the daily crawl: which United States metros Lucy can read, a ranking of them, and a scan of one
 * market's public city pages. The signatures below are the contract `engine/lucy` is written against.
 *
 * Where the figures come from:
 * - `snapshot.json`, written by `scripts/markets.ts`: every market's city pages on six sites, read once (see
 *   catalog.ts for the addresses). The ranking reads this file for every market but New York.
 * - New York, when the caller passes the daily crawl's counts (`crawlCounts`): the hotels each site lists there in
 *   the current dataset, as Today, Leads and Radar count them, so Lucy never shows a second, older New York count.
 * - A scan reads live through String Fetch the sites Fetch can read (Dayuse, DayBreakHotels, ResortPass), at most two
 *   result pages each, within the deadline and the credits the client has left; every other site, and any of those
 *   that cannot be read in time, comes from the snapshot, labelled "saved".
 */
import type { LucySource, MarketRef, MarketRow, ProspectRow } from "../../shared/lucy";
import { PLATFORMS } from "../../shared/constants";
import type { PlatformId, Snapshot } from "../../shared/types";
import { dayuseListingUrl } from "../adapters/dayuse";
import { daybreakListingUrl } from "../adapters/daybreak";
import { CREDITS } from "../string/client";
import { StringBudgetError, type Store, type StringClient, type StringFetchRequest, type StringFetchResult } from "../types";
import {
  COMPETITOR_SITES,
  MARKET_DEFS,
  MARKET_SITES,
  marketDef,
  marketRef,
  marketUrl,
  type CompetitorSite,
  type MarketDef,
  type MarketSite,
} from "./catalog";
import { count, mergeSiteHotels, napprNameKeys, prospectRow, rankProspects, type SiteHotel } from "./prospects";
import { readDaybreakPage, readDayusePage, readResortPassPage, uniqueSaved, type PageRead } from "./read";
import type { MarketsSnapshot, SavedHotel, SavedMarket, SavedSite } from "./snapshot";
import snapshotJson from "./snapshot.json";

const SNAPSHOT = snapshotJson as unknown as MarketsSnapshot;
const NBSP = "\u00a0";

/** The one market the daily crawl covers in full. `find_prospects` reads the dataset for it, never a scan. */
export const NEW_YORK: MarketRef = { id: "new-york", name: "New York", state: "NY", crawled: true };

/** Sites String Fetch reads (checked on Dec 12, 2026); the others need a browser and come from the snapshot. */
export const LIVE_SITES: CompetitorSite[] = ["dayuse", "daybreak", "resortpass"];
/** Result pages a scan reads live per site. */
export const LIVE_PAGES_MAX = 2;
/** Store key prefix for today's scans. */
export const SCAN_CACHE_PREFIX = "lucy/markets/";

function savedMarket(id: string, snapshot: MarketsSnapshot = SNAPSHOT): SavedMarket | undefined {
  return snapshot.markets.find((m) => m.id === id);
}

function wasRead(site: SavedSite | undefined): site is SavedSite & { status: "read" } {
  return site?.status === "read";
}

/** Every market Lucy accepts, New York first, then by name. */
export function listMarkets(): MarketRef[] {
  const known = MARKET_DEFS.filter((d) => {
    const saved = savedMarket(d.id);
    return d.id === NEW_YORK.id || (saved && COMPETITOR_SITES.some((s) => wasRead(saved.sites[s])));
  });
  const others = known.filter((d) => d.id !== NEW_YORK.id).sort((a, b) => a.name.localeCompare(b.name));
  return [NEW_YORK, ...others.map(marketRef)];
}

/** Lowercase, no accents, no apostrophes or dots ("D.C." is "dc"), other punctuation as spaces. */
function foldPhrase(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    // "Boston’s" names Boston.
    .replace(/['’]s\b/g, "")
    .replace(/['’.]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The market named in a piece of free text ("top 20 prospects in philadelphia", "Philly", "philadelphia") or by id,
 * or null when none is. Case-insensitive; whole words only, so "Newark" is not read as "New York".
 */
export function resolveMarket(text: string): MarketRef | null {
  const hay = ` ${foldPhrase(text)} `;
  if (hay.trim() === "") return null;
  const markets = listMarkets();
  let best: { ref: MarketRef; tier: number; length: number; at: number } | undefined;
  for (const ref of markets) {
    const def = marketDef(ref.id);
    // A market's own name or id outranks a nickname: "Seattle, Washington" is Seattle, not Washington DC.
    const phrases: [string, number][] = [
      [ref.id, 0],
      [ref.name, 0],
      ...(def?.aliases ?? []).map((a): [string, number] => [a, 1]),
    ];
    for (const [phrase, tier] of phrases) {
      const p = foldPhrase(phrase);
      if (!p) continue;
      const at = hay.indexOf(` ${p} `);
      if (at < 0) continue;
      const better =
        !best || tier < best.tier || (tier === best.tier && (p.length > best.length || (p.length === best.length && at < best.at)));
      if (better) best = { ref, tier, length: p.length, at };
    }
  }
  return best?.ref ?? null;
}

// ---------------------------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------------------------

/** One market's row from saved city-page counts. Exported for tests. */
export function marketRow(def: MarketDef, saved: SavedMarket | undefined): MarketRow {
  const counts: MarketRow["counts"] = {};
  let competitorHotels = 0;
  let leader: { site: CompetitorSite; n: number; floor: boolean } | undefined;
  const dates: string[] = [];
  for (const site of COMPETITOR_SITES) {
    const s = saved?.sites[site];
    // A site with no page for the market is left out; one that could not be read is null.
    if (!s || s.status === "not-covered") continue;
    if (s.readOn) dates.push(s.readOn);
    if (!wasRead(s) || s.count === undefined) {
      counts[site] = null;
      continue;
    }
    counts[site] = s.count;
    if (s.count > competitorHotels || (s.count === competitorHotels && !leader)) {
      competitorHotels = s.count;
      leader = { site, n: s.count, floor: Boolean(s.floor) };
    }
  }
  const nappr = saved?.sites.nappr;
  if (nappr?.readOn) dates.push(nappr.readOn);
  const napprPublic = wasRead(nappr) && nappr.count !== undefined ? nappr.count : null;
  const gap = napprPublic === null ? null : Math.max(0, competitorHotels - napprPublic);
  const market = marketRef(def);
  return {
    market,
    counts,
    competitorHotels,
    napprPublic,
    gap,
    text: marketSentence(market.name, leader, napprPublic),
    source: "saved",
    readOn: dates.sort().at(-1) ?? SNAPSHOT.readOn,
  };
}

function hotelsText(n: number): string {
  return `${count(n)}${NBSP}hotel${n === 1 ? "" : "s"}`;
}

function marketSentence(name: string, leader: { site: CompetitorSite; n: number; floor: boolean } | undefined, napprPublic: number | null): string {
  const first =
    leader && leader.n > 0
      ? `${PLATFORMS[leader.site].label} lists ${leader.floor ? "at least " : ""}${hotelsText(leader.n)} by the day in ${name}.`
      : `None of the sites read lists hotels by the day in ${name}.`;
  const second =
    napprPublic === null ? `Nappr’s public page for ${name} was not read.` : `Nappr’s public page shows ${count(napprPublic)}.`;
  return `${first} ${second}`;
}

/** Largest gap first; markets whose Nappr count is unknown go last, by competitor count. Exported for tests. */
export function orderMarketRows(rows: MarketRow[]): MarketRow[] {
  return [...rows].sort((a, b) => {
    if ((a.gap === null) !== (b.gap === null)) return a.gap === null ? 1 : -1;
    return (b.gap ?? 0) - (a.gap ?? 0) || b.competitorHotels - a.competitorHotels || a.market.name.localeCompare(b.market.name);
  });
}

/** Hotels each site lists in the daily crawl's dataset (null: the crawl could not read that site), and its date. */
export interface CrawlCounts {
  sites: Partial<Record<MarketSite, number | null>>;
  readOn: string;
}

/** Hotels per site in a crawl snapshot, counted as Radar counts them: hotels with a listing on that site. */
export function crawlCounts(snapshot: Pick<Snapshot, "date" | "hotels" | "sources">): CrawlCounts {
  const sites: CrawlCounts["sites"] = {};
  for (const site of MARKET_SITES) {
    const read = snapshot.sources?.[site];
    sites[site] = read && !read.ok ? null : snapshot.hotels.filter((h) => h.presence.some((p) => p.platform === site)).length;
  }
  return { sites, readOn: snapshot.date };
}

/** New York's row from the daily crawl's counts: same sentence and gap as a city-page row, labelled "dataset". */
export function crawlMarketRow(def: MarketDef, crawl: CrawlCounts): MarketRow {
  const sites: SavedMarket["sites"] = {};
  for (const site of MARKET_SITES) {
    const n = crawl.sites[site];
    if (n === undefined) continue;
    sites[site] = n === null ? { status: "failed", readOn: crawl.readOn } : { status: "read", count: n, readOn: crawl.readOn };
  }
  return { ...marketRow(def, { id: def.id, sites }), source: "dataset", readOn: crawl.readOn };
}

/**
 * United States markets, largest gap first (markets whose Nappr count is unknown go last, by competitor count).
 * `newYork`: the daily crawl's counts, used for New York in place of its saved city pages.
 */
export async function rankMarkets(limit: number, newYork?: CrawlCounts | null): Promise<{ rows: MarketRow[]; readOn: string }> {
  const rows = listMarkets().map((ref) =>
    ref.id === NEW_YORK.id && newYork ? crawlMarketRow(marketDef(ref.id)!, newYork) : marketRow(marketDef(ref.id)!, savedMarket(ref.id)),
  );
  const n = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : rows.length;
  return { rows: orderMarketRows(rows).slice(0, n), readOn: SNAPSHOT.readOn };
}

// ---------------------------------------------------------------------------------------------
// Scan
// ---------------------------------------------------------------------------------------------

/** One market's public city pages, read and merged into ranked prospects. */
export interface MarketScan {
  market: MarketRef;
  /** Every hotel found, best first (see `ProspectRow.score`). */
  rows: ProspectRow[];
  sites: { platform: PlatformId; source: LucySource; hotels: number }[];
  unread: { platform: PlatformId; reason: string }[];
  /** ISO date the pages were read (the saved pages' date when nothing was read live). */
  readOn: string;
  /** What this call spent through String. Zero when served from today's cache or from saved pages. */
  cost: { stringCalls: number; stringCredits: number };
  /**
   * Present when String's allowance or this scan's credits stopped live reading: one plain sentence saying so and
   * which date's saved pages were read instead.
   */
  savedBecause?: string;
}

export interface ScanDeps {
  string: StringClient;
  /** Today's scan of a market is cached here so a repeated request spends nothing. */
  store: Store;
  now: () => Date;
}

type LiveOutcome = { hotels: SavedHotel[] } | { failed: string };

const LATE = Symbol("late");
const HALTED = Symbol("halted");

/**
 * Why live reading stopped for the whole scan. "allowance": String answered that its allowance is used up (HTTP 429
 * from String itself, or an error naming the allowance or quota). "credits": no credits left in the client's budget.
 * "guests": the caller said not to read live (today's live scans for guests are used up).
 */
type LiveStop = "allowance" | "credits" | "guests";

/**
 * Shared by every site of one scan: the first site to learn that String has nothing left stops the others at once,
 * including calls already in flight, so a used-up allowance never waits out the deadline.
 */
interface LiveGate {
  stopped: LiveStop | null;
  stop(why: LiveStop): void;
  /** Resolves when `stop` is first called. */
  halted: Promise<typeof HALTED>;
  /** Settles when the scan's first String call has answered; the other sites wait for it. */
  first?: Promise<void>;
}

function liveGate(): LiveGate {
  let wake: (v: typeof HALTED) => void = () => {};
  const gate: LiveGate = {
    stopped: null,
    halted: new Promise((resolve) => {
      wake = resolve;
    }),
    stop(why) {
      if (gate.stopped) return;
      gate.stopped = why;
      wake(HALTED);
    },
  };
  return gate;
}

/**
 * A used-up keyless allowance, remembered for a short while so the next scans skip live reading without a call (the
 * String client may spend seconds retrying a 429 before it reports one). Short, because String's reset time is not
 * known here.
 */
export const ALLOWANCE_MARK_KEY = `${SCAN_CACHE_PREFIX}string-allowance-used-up`;
export const ALLOWANCE_MARK_MS = 30 * 60_000;

/** A call String itself refused for its allowance (not a destination's own 429, which String reports with HTTP 200). */
function allowanceRefused(call: { cached: boolean; httpStatus?: number; error?: string }): boolean {
  return !call.cached && (call.httpStatus === 429 || /allowance|quota/i.test(call.error ?? ""));
}

function withDeadline<T>(promise: Promise<T>, deadline: number, halted?: Promise<typeof HALTED>): Promise<T | typeof LATE | typeof HALTED> {
  const left = deadline - Date.now();
  if (left <= 0) return Promise.resolve(LATE);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<typeof LATE>((resolve) => {
      timer = setTimeout(() => resolve(LATE), left);
    }),
    ...(halted ? [halted] : []),
  ]).finally(() => clearTimeout(timer));
}

function livePageUrl(site: CompetitorSite, cityUrl: string, page: number): StringFetchRequest {
  if (site === "dayuse") return { url: dayuseListingUrl(page, cityUrl) };
  if (site === "daybreak") return { url: daybreakListingUrl(page, cityUrl) };
  return { url: cityUrl, format: "markdown" };
}

function parseLive(site: CompetitorSite, res: StringFetchResult, cityUrl: string, at: string): PageRead | undefined {
  if (site === "dayuse") return readDayusePage(res.body, at);
  if (site === "daybreak") return readDaybreakPage(res.body, at, cityUrl);
  const read = readResortPassPage(res.body, at);
  return read && read.hotels.length ? read : undefined;
}

/** Up to LIVE_PAGES_MAX pages of one site through String Fetch. Never throws. */
async function readLive(
  site: CompetitorSite,
  cityUrl: string,
  string: StringClient,
  deadline: number,
  at: string,
  gate: LiveGate,
): Promise<LiveOutcome> {
  const pages: PageRead[] = [];
  const label = PLATFORMS[site].label;
  const gateReason = () =>
    gate.stopped === "allowance"
      ? `String’s allowance for today was used up before ${label}’s page could be read live.`
      : "No String credits were left to read it live.";
  for (let page = 1; page <= LIVE_PAGES_MAX; page++) {
    if (page > 1) {
      const last = pages[0].lastPage ?? 1;
      if (page > last) break;
    }
    const stop = (why: string): LiveOutcome => (pages.length ? { hotels: uniqueSaved(pages.flatMap((p) => p.hotels)) } : { failed: why });
    // The scan's first call goes alone: if String answers that it has nothing left, no other call is made.
    if (gate.first) await withDeadline(gate.first, deadline, gate.halted);
    if (gate.stopped) return stop(gateReason());
    if (Date.now() >= deadline) return stop(`The time allowed ran out before ${label}’s page could be read live.`);
    if (string.budgetRemaining() < CREDITS.fetch) {
      gate.stop(string.hasKey ? "credits" : "allowance");
      return stop(gateReason());
    }
    let res: StringFetchResult | typeof LATE | typeof HALTED;
    try {
      const pending = string.fetch(livePageUrl(site, cityUrl, page));
      gate.first ??= pending.then(
        () => undefined,
        () => undefined,
      );
      res = await withDeadline(pending, deadline, gate.halted);
    } catch (err) {
      if (err instanceof StringBudgetError) {
        gate.stop(string.hasKey ? "credits" : "allowance");
        return stop(gateReason());
      }
      return stop(`String Fetch could not read ${label}’s page.`);
    }
    // Another site learned that String has nothing left while this call was in flight.
    if (res === HALTED) return stop(gateReason());
    if (res === LATE) return stop(`The time allowed ran out before ${label}’s page could be read live.`);
    const read = res.ok ? parseLive(site, res, cityUrl, at) : undefined;
    if (!read) {
      // This call itself was refused for String's allowance (seen through `onCall`).
      if (!res.ok && gate.stopped) return stop(gateReason());
      const why = res.ok ? `${label}’s page had no listing data.` : `${label}’s page answered with an error (${res.status || "no answer"}).`;
      return stop(why);
    }
    pages.push(read);
  }
  return { hotels: uniqueSaved(pages.flatMap((p) => p.hotels)) };
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function newYorkDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
}

/** "2026-12-10" -> "Dec 10, 2026". */
function longDate(date: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })
    : date;
}

/** One plain sentence on why saved pages stand in for live ones. Exported for tests. */
export function savedBecauseText(why: LiveStop, savedOn: string, anyLive: boolean): string {
  if (why === "guests") {
    return `Today’s live reads for guests are used up, so I read the pages saved on ${longDate(savedOn)}; signing in lifts that limit.`;
  }
  const cause =
    why === "allowance" ? "String’s allowance for today was used up" : "I had no String credits left for this scan";
  return anyLive
    ? `${cause} part-way, so the pages I couldn’t read live are the ones saved on ${longDate(savedOn)}.`
    : `${cause}, so I read the pages saved on ${longDate(savedOn)}.`;
}

async function allowanceMarked(deps: ScanDeps): Promise<boolean> {
  if (deps.string.hasKey) return false;
  try {
    const mark = await deps.store.get<{ at: string }>(ALLOWANCE_MARK_KEY);
    const at = mark ? Date.parse(mark.at) : Number.NaN;
    const age = deps.now().getTime() - at;
    return Number.isFinite(age) && age >= 0 && age < ALLOWANCE_MARK_MS;
  } catch {
    return false;
  }
}

function savedReason(label: string, s: SavedSite | undefined): string {
  if (s?.status === "blocked") return `${label} showed a block page when its city page was last read, and String Fetch cannot read it here.`;
  return `${label}’s city page could not be read when it was last saved, and String Fetch cannot read it here.`;
}

/**
 * Reads a market's city pages. Live through String where the site can be fetched and credits remain; from pages
 * saved in the bundle otherwise, labelled as such. Never throws for an unreadable site: it goes in `unread`.
 * Must return within `deadlineMs`, with what it has by then. Gives up on live reading for the whole scan, at once, when
 * String says its allowance or the budget is used up (and for a while after a used-up allowance), and says so in
 * `savedBecause`.
 */
export async function scanMarket(market: MarketRef, deps: ScanDeps, opts: ScanOptions): Promise<MarketScan> {
  return scanWith(market, deps, opts, SNAPSHOT);
}

export interface ScanOptions {
  deadlineMs: number;
  /** False: read saved pages only (today's cached scan is still served). Default true. */
  live?: boolean;
}

/** `scanMarket` against a given snapshot. Exported for tests. */
export async function scanWith(
  market: MarketRef,
  deps: ScanDeps,
  opts: ScanOptions,
  snapshot: MarketsSnapshot,
): Promise<MarketScan> {
  const deadline = Date.now() + Math.max(0, opts.deadlineMs);
  const now = deps.now();
  const def = marketDef(market.id);
  const saved = savedMarket(market.id, snapshot);
  const cacheKey = `${SCAN_CACHE_PREFIX}${utcDay(now)}/${market.id}`;
  const zero = { stringCalls: 0, stringCredits: 0 };

  if (!def) return { market, rows: [], sites: [], unread: [], readOn: snapshot.readOn, cost: zero };

  try {
    const cached = await deps.store.get<MarketScan>(cacheKey);
    if (cached) return { ...cached, cost: zero };
  } catch {
    // A store that cannot be read only costs the cache.
  }

  const cost = { stringCalls: 0, stringCredits: 0 };
  const gate = liveGate();
  // Nothing is spent, and nothing waited for, when String has nothing left before the scan starts.
  if (opts.live === false) gate.stop("guests");
  else if (deps.string.budgetRemaining() < CREDITS.fetch) gate.stop(deps.string.hasKey ? "credits" : "allowance");
  else if (await allowanceMarked(deps)) gate.stop("allowance");
  const stoppedBefore = gate.stopped !== null;
  const unsubscribe = deps.string.onCall((call) => {
    if (allowanceRefused(call)) gate.stop("allowance");
    if (call.cached) return;
    cost.stringCalls++;
    cost.stringCredits += call.credits ?? 0;
  });

  const at = now.toISOString();
  const items: SiteHotel[] = [];
  const sites: MarketScan["sites"] = [];
  const unread: MarketScan["unread"] = [];
  const dates: string[] = [];
  const savedDates: string[] = [];
  let anyLive = false;

  try {
    const outcomes = await Promise.all(
      COMPETITOR_SITES.map(async (site) => {
        const url = marketUrl(def, site);
        // A page the snapshot found missing is not paid for again.
        const covered = saved?.sites[site]?.status !== "not-covered";
        const live = url && covered && LIVE_SITES.includes(site) ? await readLive(site, url, deps.string, deadline, at, gate) : undefined;
        return { site, url, live };
      }),
    );
    for (const { site, url, live } of outcomes) {
      const label = PLATFORMS[site].label;
      const s = saved?.sites[site];
      if (live && "hotels" in live) {
        anyLive = true;
        dates.push(newYorkDay(now));
        sites.push({ platform: site, source: "live", hotels: live.hotels.length });
        for (const hotel of live.hotels) items.push({ site, hotel });
        continue;
      }
      // A site with no page for this market is neither read nor unreadable.
      if (!url || s?.status === "not-covered") continue;
      if (wasRead(s) && s.hotels) {
        if (s.readOn) {
          dates.push(s.readOn);
          savedDates.push(s.readOn);
        }
        sites.push({ platform: site, source: "saved", hotels: s.hotels.length });
        for (const hotel of s.hotels) items.push({ site, hotel });
        continue;
      }
      unread.push({
        platform: site,
        reason: live && "failed" in live ? `${live.failed} No saved page was available either.` : savedReason(label, s),
      });
    }
  } finally {
    unsubscribe();
  }

  const nappr = saved?.sites.nappr;
  const napprNames = wasRead(nappr) ? (nappr.names ?? []) : undefined;
  if (napprNames) {
    if (nappr?.readOn) dates.push(nappr.readOn);
    sites.push({ platform: "nappr", source: "saved", hotels: nappr?.count ?? napprNames.length });
  } else if (nappr?.status !== "not-covered") {
    unread.push({
      platform: "nappr",
      reason: `Nappr’s public page for ${def.name} was not read, so whether a hotel is on Nappr is unknown.`,
    });
  }

  const napprKeys = napprNameKeys(napprNames, def.cityWords);
  const rows = rankProspects(
    mergeSiteHotels(items, def.cityWords).map((group) => prospectRow(group, { marketName: def.name, napprNames }, napprKeys)),
  );
  const scan: MarketScan = {
    market,
    rows,
    sites,
    unread,
    readOn: dates.sort().at(-1) ?? snapshot.readOn,
    cost,
    ...(gate.stopped ? { savedBecause: savedBecauseText(gate.stopped, savedDates.sort().at(-1) ?? snapshot.readOn, anyLive) } : {}),
  };
  // Learned during this scan, not from the mark: remembered so the next scans skip live reading without a call.
  if (gate.stopped === "allowance" && !stoppedBefore && !deps.string.hasKey) {
    try {
      await deps.store.set(ALLOWANCE_MARK_KEY, { at: now.toISOString() });
    } catch {
      // Best effort, like the cache.
    }
  }
  // Cached whenever it spent anything, even if no live read succeeded, so repeating the request spends nothing again.
  if (anyLive || cost.stringCredits > 0) {
    try {
      await deps.store.set(cacheKey, { ...scan, cost: zero });
    } catch {
      // Caching is best effort.
    }
  }
  return scan;
}

export type { MarketSite };
