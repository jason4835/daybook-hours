/**
 * npx tsx scripts/markets.ts [--markets philadelphia,boston] [--sites dayuse,nappr] [--no-fetch-checks] [--no-fixtures]
 *
 * Reads every market's public city pages once and writes:
 * - engine/markets/snapshot.json: per market and site, the hotels each city page lists (no raw HTML), the count, the
 *   date read, or why it was not read. A run limited with --markets / --sites updates only those entries.
 * - fixtures/markets/: a few raw pages for the tests (Philadelphia for every site that covers it; Boston for BYHOURS,
 *   which has no Philadelphia page), cut to what the parsers read (`slimPage`) and scrubbed of commission fields
 *   like every String response.
 *
 * How it reads, politely:
 * - Public listing pages only; no sign-in; optional cookies declined where a banner asks.
 * - One page at a time per site, 2 to 4 seconds apart; at most 3 result pages per market and site (the count is then
 *   recorded as a floor).
 * - A block page or a challenge stops that site for the rest of the run; it is recorded as not read, never worked around.
 * - String Fetch (keyless) only for one check per site of whether Fetch can read its city page (the live scan
 *   depends on it). At most 40 credits a UTC day, counted in a ledger next to the cache, so reruns on
 *   the same day are served from the cache and cannot overspend. Everything else: the Chrome installed on this machine
 *   through playwright-core, as scripts/browser-check.ts does. No custom headers; nothing but the address is sent.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page } from "playwright-core";
import { dayuseListingUrl } from "../engine/adapters/dayuse";
import { daybreakListingUrl } from "../engine/adapters/daybreak";
import { scrubCommission, scrubCommissionDeep } from "../engine/string/scrub";
import { FileStore } from "../engine/store";
import { createStringClient } from "../engine/string/client";
import { MARKET_DEFS, MARKET_SITES, marketUrl, type MarketDef, type MarketSite } from "../engine/markets/catalog";
import {
  MAX_PAGES,
  looksBlocked,
  readByhoursPage,
  readDaybreakPage,
  readDayusePage,
  readHotelsByDayPage,
  readNapprPage,
  readResortPassHtmlPage,
  readResortPassPage,
  uniqueSaved,
  type PageRead,
} from "../engine/markets/read";
import type { MarketsSnapshot, SavedMarket, SavedSite } from "../engine/markets/snapshot";
import type { StringClient } from "../engine/types";

const SNAPSHOT = "engine/markets/snapshot.json";
const FIXTURES = "fixtures/markets";
const CACHE_DIR = join(tmpdir(), "daybook-markets-cache");
const LEDGER = join(CACHE_DIR, "ledger.json");
const DAILY_CREDITS = 40;
const FIXTURE_MARKET: Record<MarketSite, string> = {
  dayuse: "philadelphia",
  daybreak: "philadelphia",
  hotelsbyday: "philadelphia",
  byhours: "boston",
  resortpass: "philadelphia",
  nappr: "philadelphia",
};

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const utcDay = new Date().toISOString().slice(0, 10);
const at = new Date().toISOString();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const politePause = () => sleep(2_000 + Math.random() * 2_000);

function log(site: string, text: string): void {
  console.log(`${site.padEnd(11)} ${text}`);
}

// ---------------------------------------------------------------------------------------------
// String credits: a ledger per UTC day, so the 40-credit limit holds across reruns.
// ---------------------------------------------------------------------------------------------

function spentToday(): number {
  try {
    const ledger = JSON.parse(readFileSync(LEDGER, "utf8")) as Record<string, number>;
    return ledger[utcDay] ?? 0;
  } catch {
    return 0;
  }
}

function addSpent(credits: number): void {
  let ledger: Record<string, number> = {};
  try {
    ledger = JSON.parse(readFileSync(LEDGER, "utf8"));
  } catch {
    ledger = {};
  }
  ledger[utcDay] = (ledger[utcDay] ?? 0) + credits;
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(LEDGER, JSON.stringify(ledger));
}

function stringClient(): StringClient {
  // Keyless on purpose: no key is read from anywhere.
  const client = createStringClient({ store: new FileStore(CACHE_DIR), budgetCredits: Math.max(0, DAILY_CREDITS - spentToday()) });
  client.onCall((call) => {
    if (call.credits) addSpent(call.credits);
    log("string", `${call.ok ? "ok" : "failed"} ${call.cached ? "(cached) " : ""}${call.credits ?? 0} credits ${call.target}${call.error ? ` ${call.error}` : ""}`);
  });
  return client;
}

// ---------------------------------------------------------------------------------------------
// Local Chrome
// ---------------------------------------------------------------------------------------------

async function newPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(60_000);
  return page;
}

async function declineCookies(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: /reject optional|reject all|decline|only necessary|necessary only/i })
    .first()
    .click({ timeout: 4_000 })
    .catch(() => undefined);
}

interface Opened {
  status: number;
  finalUrl: string;
  html: string;
}

async function open(page: Page, url: string, waitFor?: string): Promise<Opened> {
  const res = await page.goto(url, { waitUntil: "domcontentloaded" });
  await declineCookies(page);
  if (waitFor) await page.waitForSelector(waitFor, { timeout: 20_000 }).catch(() => undefined);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  return { status: res?.status() ?? 0, finalUrl: page.url(), html: await page.content() };
}

/** The page we asked for, not a redirect to the home page or to another city. */
function samePage(requested: string, finalUrl: string): boolean {
  const a = new URL(requested);
  const b = new URL(finalUrl);
  const norm = (p: string) => decodeURIComponent(p).replace(/\/+$/, "").toLowerCase();
  return a.host === b.host && norm(b.pathname).startsWith(norm(a.pathname));
}

// ---------------------------------------------------------------------------------------------
// Reading one market on one site
// ---------------------------------------------------------------------------------------------

class Blocked extends Error {}

export const GOOGLE_KEY = /AIza[0-9A-Za-z_-]{35}/g;

/** Sites whose parser reads only one JSON script, and the part of that JSON it reads (see the adapters). */
const DATA_SCRIPTS: Partial<Record<MarketSite, { id: string; keep: (data: any) => unknown }>> = {
  dayuse: { id: "__NEXT_DATA__", keep: (d) => ({ props: { pageProps: { prefetchedHotels: d.props.pageProps.prefetchedHotels } } }) },
  daybreak: { id: "dbh-app-state", keep: (d) => ({ hotels: d.hotels }) },
};

/**
 * A saved page cut to what the site's parser reads, so the fixtures stay small. JSON sites keep their one data
 * script, cut to the object the parser reads. The rest keep their markup without scripts, styles, SVG drawings
 * and inline styles. Comments stay: React's `<!-- -->` splits text the ResortPass parser reads as separate tokens.
 */
export function slimPage(site: MarketSite, html: string): string {
  const data = DATA_SCRIPTS[site];
  const m = data && html.match(new RegExp(`(<script[^>]*id="${data.id}"[^>]*>)([\\s\\S]*?)</script>`));
  if (data && m) {
    try {
      // "<" escaped, as Next.js does, so no string in the JSON can close the script early.
      return `${m[1]}${JSON.stringify(data.keep(JSON.parse(m[2]))).replace(/</g, "\\u003c")}</script>\n`;
    } catch {
      // Not the JSON the parser expects: keep the page as the markup cut below.
    }
  }
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "")
    .replace(/<(?:link|meta)\b[^>]*>/gi, "")
    .replace(/(<svg\b[^>]*>)[\s\S]*?<\/svg>/gi, "$1</svg>")
    .replace(/\sstyle="[^"]*"/gi, "");
}

function fixture(site: MarketSite, def: MarketDef, name: string, body: string): void {
  if (FIXTURE_MARKET[site] !== def.id || process.argv.includes("--no-fixtures")) return;
  mkdirSync(FIXTURES, { recursive: true });
  const file = join(FIXTURES, name);
  const saved = scrubCommission(name.endsWith(".html") ? slimPage(site, body) : body);
  // The sites' own Google API keys (map tiles): public, but they have no place in the repo.
  writeFileSync(`${file}.tmp`, saved.replace(GOOGLE_KEY, "REDACTED"));
  renameSync(`${file}.tmp`, file);
}

function result(url: string, pages: PageRead[], via: "fetch" | "chrome", more: boolean): SavedSite {
  const hotels = uniqueSaved(pages.flatMap((p) => p.hotels));
  const stated = pages[0]?.stated;
  return {
    status: "read",
    url,
    readOn: today,
    via,
    pages: pages.length,
    ...(stated !== undefined ? { stated } : {}),
    count: stated ?? hotels.length,
    floor: stated === undefined && more,
    hotels,
  };
}

/** Checks a page that gave no listing data: a block, a redirect elsewhere, or nothing there. */
function noData(site: MarketSite, url: string, opened: Opened): SavedSite {
  if (looksBlocked(opened.status, opened.html)) throw new Blocked(`${site} showed a block page or a challenge at ${url}`);
  if (!samePage(url, opened.finalUrl) || opened.status === 404) {
    return { status: "not-covered", url, readOn: today, reason: "The site has no city page for this market." };
  }
  return { status: "failed", url, readOn: today, reason: `The page had no listing data (status ${opened.status}).` };
}

async function readPaged(
  site: MarketSite,
  page: Page,
  def: MarketDef,
  url: string,
  pageUrl: (n: number) => string,
  parse: (html: string) => PageRead | undefined,
  fixtureName: string,
  waitFor?: string,
): Promise<SavedSite> {
  const pages: PageRead[] = [];
  let more = false;
  for (let n = 1; n <= MAX_PAGES; n++) {
    if (n > 1) await politePause();
    const opened = await open(page, pageUrl(n), waitFor);
    const read = samePage(url, opened.finalUrl) ? parse(opened.html) : undefined;
    if (!read) {
      if (n === 1) return noData(site, url, opened);
      if (looksBlocked(opened.status, opened.html)) throw new Blocked(`${site} showed a block page or a challenge`);
      break;
    }
    if (n === 1) fixture(site, def, fixtureName, opened.html);
    pages.push(read);
    const last = read.lastPage ?? 1;
    if (n >= last) break;
    if (n === MAX_PAGES) more = true;
  }
  return result(url, pages, "chrome", more);
}

async function readHotelsByDay(page: Page, def: MarketDef, url: string): Promise<SavedSite> {
  const pages: PageRead[] = [];
  let next: string | undefined = url;
  let more = false;
  for (let n = 1; next; n++) {
    if (n > MAX_PAGES) {
      more = true;
      break;
    }
    if (n > 1) await politePause();
    const opened = await open(page, next, "[data-hotel-item]");
    const read = samePage(url, opened.finalUrl) ? readHotelsByDayPage(opened.html, at) : undefined;
    if (!read || (n === 1 && read.hotels.length === 0)) {
      if (n === 1) return noData("hotelsbyday", url, opened);
      break;
    }
    if (n === 1) fixture("hotelsbyday", def, "hotelsbyday-philadelphia.html", opened.html);
    pages.push(read);
    next = read.next ? new URL(read.next, url).href : undefined;
  }
  return result(url, pages, "chrome", more);
}

async function readByhours(page: Page, def: MarketDef, url: string): Promise<SavedSite> {
  // Passive only: the responses the page requests on its own are read, never requested, replayed or changed.
  const pending: Promise<{ url: string; body: unknown }>[] = [];
  const onResponse = (res: import("playwright-core").Response) => {
    if (res.ok() && /\/api\/(search|hotels-by-destination)\b/.test(new URL(res.url()).pathname)) {
      pending.push(
        res
          .json()
          .catch(() => undefined)
          .then((body) => ({ url: res.url(), body: body === undefined ? undefined : scrubCommissionDeep(body) })),
      );
    }
  };
  page.on("response", onResponse);
  try {
    const opened = await open(page, url, "a[data-row-link]");
    if (!samePage(url, opened.finalUrl)) return noData("byhours", url, opened);
    // The list renders about 8 rows; scrolling a little lets the page finish its own requests.
    for (let i = 0; i < 3; i++) {
      await page.mouse.wheel(0, 4_000);
      await page.waitForTimeout(1_200);
    }
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
    const captured = (await Promise.all(pending)).filter((p) => p.body !== undefined);
    const html = await page.content();
    const read = readByhoursPage(html, captured, at);
    if (!read) return noData("byhours", url, { ...opened, html });
    if (FIXTURE_MARKET.byhours === def.id && !process.argv.includes("--no-fixtures")) {
      fixture("byhours", def, "byhours-boston.html", html);
      const search = captured.find((c) => /\/api\/search\b/.test(c.url));
      if (search) fixture("byhours", def, "byhours-boston-search.json", JSON.stringify({ url: search.url, capturedOn: today, body: search.body }));
    }
    return result(url, [read], "chrome", false);
  } finally {
    page.off("response", onResponse);
  }
}

async function readNappr(page: Page, def: MarketDef, url: string): Promise<SavedSite> {
  const opened = await open(page, `${url}?date=${today}`, 'a[href^="/hotel/"]');
  // The list may grow as it scrolls: scroll until the number of cards stops changing (bounded).
  let count = -1;
  for (let i = 0; i < 10; i++) {
    const now = await page.locator('a[href^="/hotel/"]').count();
    if (now === count) break;
    count = now;
    await page.mouse.wheel(0, 20_000);
    await page.waitForTimeout(900);
  }
  const html = await page.content();
  const read = samePage(url, page.url()) ? readNapprPage(html, at) : undefined;
  if (!read) return noData("nappr", url, { ...opened, html });
  fixture("nappr", def, "nappr-philadelphia.html", html);
  return {
    status: "read",
    url,
    readOn: today,
    via: "chrome",
    pages: 1,
    ...(read.stated !== undefined ? { stated: read.stated } : {}),
    count: read.stated ?? read.names.length,
    floor: false,
    names: read.names,
  };
}

/** ResortPass shows at most 20 cards on its city page (more load on request), so 20 is recorded as a floor. */
const RESORTPASS_PAGE_SIZE = 20;

async function readResortPass(page: Page, def: MarketDef, url: string): Promise<SavedSite> {
  const saved = await readPaged("resortpass", page, def, url, () => url, (html) => readResortPassHtmlPage(html, at), "resortpass-philadelphia.html", '[data-testid="hotel-card-name-link"]');
  if (saved.status === "read" && (saved.hotels?.length ?? 0) >= RESORTPASS_PAGE_SIZE) saved.floor = true;
  return saved;
}

async function readSite(site: MarketSite, browser: Browser, defs: MarketDef[], into: Map<string, SavedMarket>): Promise<void> {
  const page = await newPage(browser);
  let blocked: string | undefined;
  let first = true;
  for (const def of defs) {
    const url = marketUrl(def, site);
    const entry = into.get(def.id)!;
    if (!url) {
      entry.sites[site] = { status: "not-covered", reason: "The site has no city page for this market." };
      continue;
    }
    if (blocked) {
      entry.sites[site] = { status: "blocked", url, readOn: today, reason: blocked };
      continue;
    }
    if (!first) await politePause();
    first = false;
    try {
      let saved: SavedSite;
      switch (site) {
        case "dayuse":
          saved = await readPaged(site, page!, def, url, (n) => dayuseListingUrl(n, url), (html) => readDayusePage(html, at), "dayuse-philadelphia.html");
          break;
        case "daybreak":
          saved = await readPaged(site, page!, def, url, (n) => daybreakListingUrl(n, url), (html) => readDaybreakPage(html, at, url), "daybreak-philadelphia.html");
          break;
        case "hotelsbyday":
          saved = await readHotelsByDay(page!, def, url);
          break;
        case "byhours":
          saved = await readByhours(page!, def, url);
          break;
        case "nappr":
          saved = await readNappr(page!, def, url);
          break;
        case "resortpass":
          saved = await readResortPass(page, def, url);
          break;
      }
      entry.sites[site] = saved;
      log(site, `${def.id}: ${saved.status}${saved.count !== undefined ? ` ${saved.count}${saved.floor ? "+" : ""} (${saved.hotels?.length ?? saved.names?.length ?? 0} read, ${saved.pages} pages)` : ""}${saved.reason ? ` ${saved.reason}` : ""}`);
    } catch (err) {
      if (err instanceof Blocked) {
        blocked = "The site showed a block page or a challenge, so reading it stopped.";
        entry.sites[site] = { status: "blocked", url, readOn: today, reason: blocked };
        log(site, `${def.id}: BLOCKED, stopping this site (${err.message})`);
      } else {
        const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
        entry.sites[site] = { status: "failed", url, readOn: today, reason: "The page could not be read." };
        log(site, `${def.id}: failed (${message})`);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Can String Fetch read a site's city page? One credit each, checked once.
// ---------------------------------------------------------------------------------------------

async function fetchChecks(string: StringClient, sites: MarketSite[]): Promise<NonNullable<MarketsSnapshot["fetchChecks"]>> {
  const checks: NonNullable<MarketsSnapshot["fetchChecks"]> = {};
  let quotaOut = false;
  for (const site of sites) {
    const def = MARKET_DEFS.find((d) => d.id === FIXTURE_MARKET[site])!;
    const base = marketUrl(def, site)!;
    const url = site === "dayuse" ? dayuseListingUrl(1, base) : site === "nappr" ? `${base}?date=${today}` : base;
    if (string.budgetRemaining() < 1 || quotaOut) {
      log("fetch-check", `${site}: not checked, no String credits left today`);
      continue;
    }
    let credits = 0;
    const off = string.onCall((c) => {
      credits += c.credits ?? 0;
      if (/keyless/i.test(c.error ?? "")) quotaOut = true;
    });
    const res = await string.fetch(site === "resortpass" ? { url, format: "markdown" } : { url });
    off();
    let hotels = 0;
    if (res.ok) {
      const read =
        site === "dayuse"
          ? readDayusePage(res.body, at)
          : site === "daybreak"
            ? readDaybreakPage(res.body, at, base)
            : site === "hotelsbyday"
              ? readHotelsByDayPage(res.body, at)
              : site === "byhours"
                ? readByhoursPage(res.body, [], at)
                : site === "resortpass"
                  ? readResortPassPage(res.body, at)
                  : undefined;
      hotels = site === "nappr" ? (readNapprPage(res.body, at)?.names.length ?? 0) : (read?.hotels.length ?? 0);
    }
    // A failure that leaves no credits is String's own daily allowance, not the site: nothing was learned.
    if (!res.ok && (quotaOut || string.budgetRemaining() < 1)) {
      log("fetch-check", `${site}: not checked, String's keyless allowance for today is used up`);
      continue;
    }
    checks[site] = { url, ok: res.ok, status: res.status, hotels, credits };
    log("fetch-check", `${site}: ${res.ok ? "ok" : "failed"} status ${res.status}, ${hotels} hotels parsed`);
  }
  return checks;
}

// ---------------------------------------------------------------------------------------------

function loadSnapshot(): MarketsSnapshot {
  if (!existsSync(SNAPSHOT)) return { readOn: today, markets: [] };
  return JSON.parse(readFileSync(SNAPSHOT, "utf8")) as MarketsSnapshot;
}

function latest(snapshot: MarketsSnapshot): string {
  const dates = snapshot.markets.flatMap((m) => Object.values(m.sites).map((s) => s?.readOn ?? "")).filter(Boolean).sort();
  return dates.at(-1) ?? today;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      markets: { type: "string" },
      sites: { type: "string" },
      "no-fetch-checks": { type: "boolean", default: false },
      "no-fixtures": { type: "boolean", default: false },
    },
  });
  const marketIds = values.markets?.split(",").map((s) => s.trim());
  const defs = MARKET_DEFS.filter((d) => !marketIds || marketIds.includes(d.id));
  const sites = MARKET_SITES.filter((s) => !values.sites || values.sites.split(",").includes(s));
  console.log(`Reading ${defs.length} markets on ${sites.join(", ")} for ${today}. String credits already spent today: ${spentToday()} of ${DAILY_CREDITS}.`);

  const snapshot = loadSnapshot();
  const byId = new Map(snapshot.markets.map((m) => [m.id, m]));
  for (const def of MARKET_DEFS) if (!byId.has(def.id)) byId.set(def.id, { id: def.id, sites: {} });

  const string = stringClient();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    // Different sites in parallel; one page at a time within a site.
    await Promise.all(sites.map((site) => readSite(site, browser, defs, byId)));
    if (!values["no-fetch-checks"]) snapshot.fetchChecks = { ...snapshot.fetchChecks, ...(await fetchChecks(string, sites)) };
  } finally {
    await browser.close().catch(() => undefined);
  }

  snapshot.markets = MARKET_DEFS.map((d) => byId.get(d.id)!);
  snapshot.readOn = latest(snapshot);
  const text = JSON.stringify(snapshot);
  // Atomically: the server functions import this file, so it must never be missing or half-written.
  const tmp = `${SNAPSHOT}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, SNAPSHOT);
  const hotels = snapshot.markets.reduce((n, m) => n + Object.values(m.sites).reduce((k, s) => k + (s?.hotels?.length ?? 0), 0), 0);
  console.log(`Wrote ${SNAPSHOT}: ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB, ${hotels} hotels. String credits spent today: ${spentToday()}.`);
}

// Run only as a script, so tests can import slimPage without opening Chrome.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
