/**
 * Dry run of the three browser-driven sources (HotelsByDay, BYHOURS, Nappr) against a local Chrome.
 *
 * The crawl reads these pages through String Browser, and each session costs credits. This script runs the very same
 * page-driving code (cookie wall, paging, scrolling, selectors, parsers) in the Chrome installed on this machine, so
 * a selector that has drifted is found before a stealth session is spent on it. It reads public pages once, declines
 * optional cookies where asked, solves nothing, and stores nothing: it only prints counts.
 *
 * It blocks images, video and fonts as String Browser sessions do, and prints how many bytes each source downloaded:
 * String Browser bills traffic per GiB, so that is the cost of the step. `--with-images` loads everything, to compare.
 *
 *   npx tsx scripts/browser-check.ts [hotelsbyday] [byhours] [nappr] [--with-images]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { crawlByhours } from "../engine/adapters/byhours";
import type { BrowserCrawlOptions, CrawlOutput } from "../engine/adapters/common";
import { crawlHotelsByDay } from "../engine/adapters/hotelsbyday";
import { crawlNappr } from "../engine/adapters/nappr";
import { blockHeavyResources } from "../engine/string/client";
import type { StringBrowserOptions, StringBrowserSession, StringClient } from "../engine/types";

/** Stands in for `StringClient.browser`: same contract, local Chrome, no String call. Counts bytes transferred. */
function localChrome(opts: { images: boolean }, traffic: { bytes: number }): Pick<StringClient, "browser"> {
  return {
    async browser<T>(_opts: StringBrowserOptions, fn: (session: StringBrowserSession) => Promise<T>): Promise<T> {
      const browser = await chromium.launch({ channel: "chrome", headless: true });
      try {
        const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "en-US" });
        if (!opts.images) await blockHeavyResources(context);
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send("Network.enable");
        cdp.on("Network.loadingFinished", (e: { encodedDataLength: number }) => {
          traffic.bytes += e.encodedDataLength;
        });
        page.setDefaultTimeout(30_000);
        page.setDefaultNavigationTimeout(60_000);
        return await fn({ page });
      } finally {
        await browser.close().catch(() => undefined);
      }
    },
  };
}

/** Tomorrow in New York: the crawl asks date-specific pages for a whole day, never the part of today that is left. */
function stayDate(now = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
  const next = new Date(`${today}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

const SOURCES: Record<string, (s: StringClient, o: BrowserCrawlOptions & { date: string }) => Promise<CrawlOutput>> = {
  hotelsbyday: crawlHotelsByDay,
  byhours: crawlByhours,
  nappr: crawlNappr,
};

async function main() {
  const wanted = process.argv.slice(2).filter((name) => name in SOURCES);
  const names = wanted.length ? wanted : Object.keys(SOURCES);
  const images = process.argv.includes("--with-images");
  const traffic = { bytes: 0 };
  const client = localChrome({ images }, traffic) as StringClient;
  const dateArg = process.argv.find((arg) => /^\d{4}-\d{2}-\d{2}$/.test(arg));
  // Dev only: `--dump <dir>` writes the BYHOURS responses the page loaded on its own (scrubbed) to <dir>.
  const dumpAt = process.argv.indexOf("--dump");
  const dumpDir = dumpAt > 0 ? process.argv[dumpAt + 1] : undefined;
  const opts = {
    capturedAt: new Date().toISOString(),
    date: dateArg ?? stayDate(),
    onPayloads: dumpDir
      ? (payloads: { url: string; body: unknown }[]) => {
          mkdirSync(dumpDir, { recursive: true });
          payloads.forEach((p, i) => writeFileSync(join(dumpDir, `byhours-${i}.json`), JSON.stringify(p, null, 2)));
          console.log(`dumped ${payloads.length} responses to ${dumpDir}`);
        }
      : undefined,
  };
  console.log(`stay date ${opts.date}; ${images ? "loading images, video and fonts" : "blocking images, video and fonts"}`);
  let failed = 0;
  for (const name of names) {
    const started = Date.now();
    traffic.bytes = 0;
    try {
      const out = await SOURCES[name](client, opts);
      const withHours = out.listings.filter((l) => l.slots.length > 0).length;
      const withPrice = out.listings.filter((l) => l.fromPrice !== undefined).length;
      const withCoords = out.listings.filter((l) => l.lat !== undefined).length;
      console.log(
        `${name}: ${out.detail} | ${out.listings.length} listings, ${withHours} with hours, ${withPrice} with a price, ${withCoords} with coordinates | ${Math.round((Date.now() - started) / 1000)}s, ${(traffic.bytes / 2 ** 20).toFixed(1)} MiB`,
      );
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      console.log(`${name}: FAILED after ${Math.round((Date.now() - started) / 1000)}s | ${message}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

void main();
