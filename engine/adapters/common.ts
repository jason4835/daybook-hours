/** Small parsing helpers shared by the source adapters. Pure functions, no I/O. */
import type { Listing, TimeSlot } from "../../shared/types";

/** What every `crawl…` function returns: listings plus a one-line summary for the run log. */
export interface CrawlOutput {
  listings: Listing[];
  detail: string;
  /** Sources read page by page: what came back from each page. */
  paged?: PagedRead;
}

/** A listing page that still had not loaded after its tries. */
export interface FailedPage {
  page: number;
  /** Tries made; 0 when the credit budget could not cover even the first. */
  tries: number;
  /** Trying stopped because the credit budget could not cover another try. */
  budget?: boolean;
  /** Not tried again: String could not reach the page, and its client had already retried. */
  unreachable?: boolean;
  /** Trying stopped because the time allowed for listing pages ran out. */
  late?: boolean;
}

/** The FailedPage for a page `readPage` could not read. */
export function failedPage(page: number, read: { tries: number; budget?: boolean; unreachable?: boolean; late?: boolean }): FailedPage {
  return {
    page,
    tries: read.tries,
    ...(read.budget ? { budget: true } : {}),
    ...(read.unreachable ? { unreachable: true } : {}),
    ...(read.late ? { late: true } : {}),
  };
}

export interface PagedRead {
  pages: number;
  failed: FailedPage[];
  /** Platform ids on each page, in page order; undefined for a page that did not load. */
  ids: (string[] | undefined)[];
  /** `listings` already holds every hotel of the failed pages (DayBreak's map lists every result on each page). */
  complete?: boolean;
  /** The pages follow a fixed sort (Dayuse sorts by distance), so a failed page's hotels sit between its neighbours'. */
  ordered?: boolean;
}

/** For the String Browser adapters. `onSession` receives the live view as soon as the session exists. */
export interface BrowserCrawlOptions {
  capturedAt: string;
  /** Local date to ask for, where the site takes one. */
  date?: string;
  onSession?: (info: { sessionId?: string; watchUrl?: string }) => void;
}

/**
 * Minutes after midnight for a clock time as the sources write it: "10AM", "10:30 AM", "1030AM" (HotelsByDay
 * drops the colon), "14:30", "7:0" (Dayuse's raw hours). Undefined when it is not a time.
 */
export function parseClock(text: string): number | undefined {
  const m = text
    .replace(/[\s .]/g, "")
    .toUpperCase()
    .match(/^(\d{1,2})(?::(\d{1,2})|(\d{2}))?(AM|PM)?$/);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? m[3] ?? 0);
  const meridiem = m[4];
  if (minute > 59) return undefined;
  if (meridiem) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (meridiem === "PM" ? 12 : 0);
  } else if (hour > 24) return undefined;
  return hour * 60 + minute;
}

export function formatClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * A daytime window from two clock times. An end at midnight becomes "24:00". A window that ends before it starts
 * is an overnight stay, not a day slot, and gives undefined.
 */
export function makeSlot(start: string, end: string): TimeSlot | undefined {
  const from = parseClock(start);
  let to = parseClock(end);
  if (from === undefined || to === undefined) return undefined;
  if (to === 0 && from > 0) to = 24 * 60;
  if (to <= from) return undefined;
  return { start: formatClock(from), end: formatClock(to), durationMin: to - from };
}

/** "11AM - 3PM", "9 AM – 5 PM", "11:30 → 14:30", "7:00 AM - 3:00 PM". */
export function parseSlotRange(text: string): TimeSlot | undefined {
  const parts = text.split(/\s*(?:-|–|—|→|\bto\b)\s*/);
  return parts.length === 2 ? makeSlot(parts[0], parts[1]) : undefined;
}

/** Every "start-end" window in a string where they run together, as in DayBreak's "10AM-4PM9AM-2:30PM". */
export function parseRunTogetherSlots(text: string): TimeSlot[] {
  const slots: TimeSlot[] = [];
  const re = /(\d{1,2}(?::\d{2})?\s*[AP]M)\s*[-–]\s*(\d{1,2}(?::\d{2})?\s*[AP]M)/gi;
  for (const m of text.matchAll(re)) {
    const slot = makeSlot(m[1], m[2]);
    if (slot) slots.push(slot);
  }
  return slots;
}

/** De-duplicated and ordered earliest first (then shortest first). */
export function normalizeSlots(slots: Iterable<TimeSlot>): TimeSlot[] {
  const unique = new Map<string, TimeSlot>();
  for (const s of slots) unique.set(`${s.start}-${s.end}`, s);
  return [...unique.values()].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

/** "$1,019", "229 USD", "$79.05" → number. */
export function parseMoney(text: string | undefined): number | undefined {
  const m = text?.replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : undefined;
}

export function parseCount(text: string | undefined): number | undefined {
  const m = text?.replace(/[,\s ]/g, "").match(/(\d+)/);
  return m ? Number(m[1]) : undefined;
}

/** Collapse whitespace (including non-breaking spaces) and trim. */
export function clean(text: string | undefined): string {
  return (text ?? "").replace(/[\s ]+/g, " ").trim();
}

const STATES: Record<string, string> = {
  "new york": "NY",
  "new jersey": "NJ",
  connecticut: "CT",
  pennsylvania: "PA",
};

/** Two-letter code for a US state written out or abbreviated. */
export function stateCode(text: string | undefined): string | undefined {
  const t = clean(text);
  if (/^[A-Z]{2}$/.test(t)) return t;
  return STATES[t.toLowerCase()];
}

/** Lowest number in a list, ignoring undefined. */
export function minOf(values: Array<number | undefined>): number | undefined {
  const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return nums.length ? Math.min(...nums) : undefined;
}

/** Listings keyed by platform id; the later one wins, so callers can merge pages. */
export function uniqueListings(listings: Listing[]): Listing[] {
  return [...new Map(listings.map((l) => [`${l.platform}:${l.platformHotelId}`, l])).values()];
}
