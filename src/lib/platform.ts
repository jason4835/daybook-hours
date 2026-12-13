import { PLATFORM_ORDER, PLATFORMS } from "@shared/constants";
import type { Freshness } from "@shared/api";
import type { CaptureMethod, NapprStatus, PlatformId, SlotFlag } from "@shared/types";
import { formatLocalDate, formatWhenNY } from "./time";

export function platformLabel(p: PlatformId | string | undefined): string {
  if (!p) return "";
  return PLATFORMS[p as PlatformId]?.label ?? p;
}

/**
 * ResortPass sells day rooms at these hotels, but its listing page shows a "from" price and no hours.
 * It counts as presence; it is left off the clock and out of price comparisons because there is nothing to compare.
 */
export const NO_HOURS_NOTE = "day rooms; its page shows no hours";
export const NO_HOURS_TITLE = "ResortPass sells day rooms here, but its page shows no hours, so it is not on the clock or in price comparisons.";

/** A short note for a platform whose listings show no hours, otherwise undefined. */
export function hoursNote(p: PlatformId): string | undefined {
  return p === "resortpass" ? NO_HOURS_NOTE : undefined;
}

export function sortPlatforms<T extends { platform: PlatformId }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform));
}

/** Fill colour for day-strip bars. Nappr is a deeper sky; each competitor has its own hue, kept apart from the others (styles.css). */
export function barColor(p: PlatformId): string {
  return `var(--color-p-${p})`;
}

/**
 * Whether text on this platform's bar should be ink or white. Only ResortPass's warm grey needs ink (5.2:1; white is
 * 3.4:1); every other bar, Nappr included (white 4.8:1), takes white. Each pairing is at least 4.5:1.
 */
export function barTextDark(p: PlatformId): boolean {
  return p === "resortpass";
}

/**
 * Which aggregator supplies a Nappr hotel is partner information: the API sends `napprVia` only when the session may
 * see it (`showSuppliers`). Without it the text stays generic and never guesses a platform.
 */
export function napprStatusText(status: NapprStatus, via?: PlatformId): string {
  if (status === "direct") return "On Nappr direct";
  if (status === "via_aggregator") return via ? `On Nappr via ${platformLabel(via)}` : "On Nappr via an aggregator";
  return "Not on Nappr";
}

export const SLOT_FLAG_LABEL: Record<SlotFlag, string> = {
  competitor_earlier: "Competitor opens earlier",
  competitor_later: "Competitor stays open later",
  competitor_longer: "Competitor offers a longer stay",
};

/**
 * While the daily crawl is paused (DAYBOOK_DAILY_CRAWL=0) no next-crawl time is true: say what the data on screen is
 * instead, with its date. "the bundled reading of Dec 11" or "from the last crawl, Fri 6:02am".
 */
export function pausedDataText(freshness: Pick<Freshness, "source" | "snapshotDate" | "capturedAt"> | undefined): string {
  if (!freshness) return "data stays as last read";
  return freshness.source === "seed"
    ? `data is the bundled reading of ${formatLocalDate(freshness.snapshotDate)}`
    : `data is from the last crawl, ${formatWhenNY(freshness.capturedAt)}`;
}

// ---------------------------------------------------------------------------------------------
// Where the data comes from (About). Says how the data on screen was read, from `freshness.sources`, never from a
// constant: a saved page is never reported as a browser run.
// ---------------------------------------------------------------------------------------------

export type SourceReads = Freshness["sources"];
type SourceRead = NonNullable<SourceReads>[PlatformId];

export interface SourceLine {
  name: string;
  how: string;
  yields: string;
  url?: string;
  /** How the rows on screen were read: a CaptureMethod, "missing" (not read in the latest crawl), "needs_key" or "unknown". */
  status: CaptureMethod | "missing" | "needs_key" | "unknown";
}

interface SourceDef {
  name: string;
  platform?: PlatformId;
  /** How a live read works for this source, e.g. "String Fetch of the public New York search pages". */
  live: string;
  /** Neutral description for datasets without `sources`. */
  what: string;
  yields: string;
  url?: string;
}

const SOURCE_DEFS: SourceDef[] = [
  { name: "Dayuse", platform: "dayuse", live: "String Fetch of the public New York search pages", what: "Public New York search pages", yields: "Hotels, stars, ratings, windows, prices", url: PLATFORMS.dayuse.url },
  { name: "HotelsByDay", platform: "hotelsbyday", live: "String Browser (stealth)", what: "Public New York listing", yields: "Hotels, ratings, windows, day-room prices", url: PLATFORMS.hotelsbyday.url },
  { name: "BYHOURS", platform: "byhours", live: "String Browser (stealth)", what: "Public New York listing, behind a bot firewall", yields: "Hotels, stars, 3-hour windows, prices", url: PLATFORMS.byhours.url },
  { name: "DayBreakHotels", platform: "daybreak", live: "String Fetch, read as markdown", what: "Public New York listing", yields: "Hotels, windows, prices", url: PLATFORMS.daybreak.url },
  { name: "ResortPass", platform: "resortpass", live: "String Fetch of the New York day-room listing", what: "Public New York day-room listing", yields: `Hotels and a “from” price: ${NO_HOURS_NOTE}`, url: PLATFORMS.resortpass.url },
  { name: "Nappr (public)", platform: "nappr", live: "String Browser (stealth)", what: "Nappr’s own public New York page", yields: "Which New York hotels Nappr shows, their windows and prices", url: PLATFORMS.nappr.url },
  { name: "Hotel websites and search", platform: "direct", live: "String Search, then Fetch of the hits", what: "Hotels’ own websites, found by search", yields: "Day rooms sold on a hotel’s own site, and decision-makers, each with its source" },
];

/**
 * Google Hotels, from whether the dataset actually holds Google rows (`freshness.google`), never a fixed sentence:
 * Runs shows the Google step ran whenever it did.
 */
export function googleHotelsLine(google: Freshness["google"]): SourceLine {
  const base = { name: "Google Hotels", yields: "Stars, rating, website, phone, and hotels on no day-use site" };
  if (!google || google.hotels === 0) return { ...base, how: "String site integration: not in this dataset", status: "missing" };
  const on = google.readOn ? `, read ${dateText(google.readOn)}` : "";
  return { ...base, how: `String site integration${on}; ${google.hotels === 1 ? "1 hotel" : `${google.hotels} hotels`} in this dataset`, status: "integration" };
}

const dateText = (iso: string) => formatLocalDate(iso);

/** One row's "how" from what the latest crawl recorded for that source. */
export function readText(def: Pick<SourceDef, "live" | "what">, read: SourceRead | undefined, haveSources: boolean): { how: string; status: SourceLine["status"] } {
  if (!haveSources) return { how: `${def.what}, read through String`, status: "unknown" };
  if (!read || !read.ok) return { how: "Not read in the latest crawl", status: "missing" };
  const on = dateText(read.readOn);
  if (read.via === "saved") return { how: `Saved page of ${on} (String Browser when a key is set)`, status: "saved" };
  if (read.via === "browser") return { how: `String Browser (stealth), read ${on}`, status: "browser" };
  if (!read.via) return { how: `${def.what}, read ${on}`, status: "unknown" };
  return { how: `${def.live}, read ${on}`, status: read.via };
}

/**
 * The sources table. `sources` absent (older datasets): neutral wording, no dates, no method claims. `google` is
 * `freshness.google`: without it Google Hotels is reported as not in this dataset.
 */
export function sourceLines(sources: SourceReads | undefined, google?: Freshness["google"]): SourceLine[] {
  const have = !!sources;
  const rows: SourceLine[] = SOURCE_DEFS.map((d) => {
    const { how, status } = readText(d, d.platform ? sources?.[d.platform] : undefined, have);
    return { name: d.name, how, yields: d.yields, url: d.url, status };
  });
  rows.splice(rows.length - 1, 0, googleHotelsLine(google));
  return rows;
}

/** The sentence above the table, from the same data. */
export function sourcesIntro(sources: SourceReads | undefined): string {
  if (!sources) return "Every source below is read through String.";
  // The crawled sites only; Google Hotels has its own line and is not one of them.
  const lines = sourceLines(sources).filter((l) => l.name !== "Google Hotels");
  const saved = lines.filter((l) => l.status === "saved").length;
  const missing = lines.filter((l) => l.status === "missing").length;
  const live = lines.length - saved - missing;
  const parts: string[] = [];
  if (saved) parts.push(`${saved} of the ${lines.length} sources below ${saved === 1 ? "was" : "were"} read from a saved public page, because String Browser runs only when a key is set`);
  parts.push(saved || missing ? `${live} ${live === 1 ? "was" : "were"} read live through String` : `All ${lines.length} sources below were read live through String`);
  if (missing) parts.push(`${missing} ${missing === 1 ? "was" : "were"} not read in the latest crawl`);
  return `${parts.join("; ")}.`;
}
