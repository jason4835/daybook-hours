/**
 * Words for the day sheet. Pure: no DOM, no network. Every hour count and range comes from
 * shared/hours.ts so the sheet, the clock and the lists agree.
 */
import { DAY_END_HOUR, DAY_START_HOUR } from "@shared/constants";
import { DAY_MASK, formatHourRange, maskRanges, rangeMask, slotsMask } from "@shared/hours";
import type { DaySheetReplyRequest } from "@shared/api";
import type { DaySheet, DaySheetChecked, DaySheetReply, DaySheetRow, HourMask, PlatformId, SenderProfile } from "@shared/types";
import { ApiError } from "@/api/client";
import { platformLabel } from "@/lib/platform";
import { formatTimeNY, formatWindow } from "@/lib/time";

export type SheetSender = Pick<SenderProfile, "name" | "title" | "company" | "email">;

/** The hotel reads its own website as "Your own website", never "Hotel direct". */
export function sheetPlatformLabel(p: PlatformId): string {
  return p === "direct" ? "Your own website" : platformLabel(p);
}

/** A site that lists a day room with a price but no hours (ResortPass always; others sometimes). */
export const NO_HOURS_TEXT = "Day room, hours not listed";

/** Rows that list at least one window. */
export function roomRowsWithHours(sheet: Pick<DaySheet, "rows">): DaySheetRow[] {
  return sheet.rows.filter((r) => r.slots.length > 0);
}

/** The legend for hatched hours, and the fixed line about nights. Never "unsold". */
export const NO_SITE_BY_DAY = "No site sells these hours by the day";
export const NIGHTS_LINE = "This page is about day stays. After check-in time, rooms are usually sold by the night.";
export const NEIGHBOURS_HEADING = "Hotels within 800 m that sell hours no site sells for you";

/** A hotel name short enough for a lane label: drops a leading "The", then cuts at a word. */
export function shortHotelName(name: string, max = 16): string {
  const n = name.trim().replace(/^the\s+/i, "");
  if (n.length <= max) return n;
  const words = n.split(/\s+/);
  let out = "";
  for (const w of words) {
    if ((out ? out.length + 1 : 0) + w.length > max) break;
    out = out ? `${out} ${w}` : w;
  }
  // A cut that lands after a comma ("Staypineapple,") would leave the comma hanging.
  return out.replace(/[,;:&-]+$/, "").trim() || `${n.slice(0, max - 1)}…`;
}

export type CheckedStatus = "listed" | "listed_no_hours" | "not_listed" | "not_read";

/** Older frozen shares carry only `listed`. */
export function checkedStatus(c: Pick<DaySheetChecked, "listed" | "status">): CheckedStatus {
  return c.status ?? (c.listed ? "listed" : "not_listed");
}

/** "Dayuse" or "BYHOURS (read December 9)" when that site was read on another day than the sheet. */
export function checkedName(c: DaySheetChecked, capturedOn: string): string {
  const name = sheetPlatformLabel(c.platform);
  return c.readOn && c.readOn !== capturedOn ? `${name} (read ${formatSheetDate(c.readOn, { weekday: false })})` : name;
}

/** The footer's account of what was read: listed, read without the hotel, and not read in this crawl. */
export function checkedGroups(sheet: Pick<DaySheet, "checked" | "capturedOn">): { listed: DaySheetChecked[]; notListed: DaySheetChecked[]; notRead: DaySheetChecked[] } {
  const by = (want: CheckedStatus[]) => sheet.checked.filter((c) => want.includes(checkedStatus(c)));
  return { listed: by(["listed", "listed_no_hours"]), notListed: by(["not_listed"]), notRead: by(["not_read"]) };
}

/** True when no site shows a single room window: the strip is then one hatched band. */
export function hasNoWindows(sheet: Pick<DaySheet, "rows">): boolean {
  return roomRowsWithHours(sheet).length === 0;
}

/** "2026-12-11" -> "Friday, December 11". The date is a local calendar date, so it is formatted as UTC noon. */
export function formatSheetDate(date: string, opts: { weekday?: boolean } = {}): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: opts.weekday === false ? undefined : "long",
    month: "long",
    day: "numeric",
  }).format(d);
}

/** ISO timestamp -> "December 11" (New York). */
export function formatMadeOn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "long", day: "numeric" }).format(d);
}

/** 320 -> "320 m away", 1240 -> "1.2 km away". */
export function distanceText(m: number): string {
  if (!Number.isFinite(m)) return "";
  return m < 1000 ? `${Math.round(m / 10) * 10}\u00A0m away` : `${(m / 1000).toFixed(1)}\u00A0km away`;
}

/** ["a"] -> "a", ["a","b"] -> "a and b", ["a","b","c"] -> "a, b and c". */
export function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Shown-day hours in a mask as words: "7am to 10am and 6pm to 9pm". Empty string for none. */
export function hoursText(mask: HourMask): string {
  return joinAnd(maskRanges(mask & DAY_MASK).map(formatHourRange));
}

/** "10am–5pm, 6pm–9pm" for a row's windows. */
export function windowsText(slots: { start: string; end: string }[]): string {
  return slots.map((s) => formatWindow(s.start, s.end)).join(", ");
}

/** What one row says in words, for the text alternative. */
export function rowText(row: DaySheetRow): string {
  if (row.slots.length) return windowsText(row.slots);
  return NO_HOURS_TEXT;
}

/** The hours a neighbour sells, as a mask. */
export function neighbourMask(rows: { slots: { start: string; end: string }[] }[]): HourMask {
  return slotsMask(rows.flatMap((r) => r.slots)) & DAY_MASK;
}

// ---------------------------------------------------------------------------------------------
// Hour marking (the "Which hours would you open?" strip)
// ---------------------------------------------------------------------------------------------

export const PICK_HOURS = DAY_END_HOUR - DAY_START_HOUR;

/** Set (on) or clear (off) the hours between two hours, inclusive of both, starting from `base`. */
export function paintHours(base: HourMask, a: number, b: number, on: boolean): HourMask {
  const span = rangeMask(Math.min(a, b), Math.max(a, b) + 1) & DAY_MASK;
  return on ? base | span : base & ~span;
}

export function toggleHour(mask: HourMask, hour: number): HourMask {
  return (mask ^ (1 << hour)) & DAY_MASK;
}

// ---------------------------------------------------------------------------------------------
// The reply. Built in the page; nothing is sent or recorded by Daybook.
// ---------------------------------------------------------------------------------------------

export function firstNameOf(name: string | undefined): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

export function replySubject(hotel: string): string {
  return `Daytime hours at ${hotel}`;
}

/** Two lines: a greeting and the hours. */
export function replyBody(hotel: string, mask: HourMask, sender?: Partial<SheetSender> | null): string {
  const first = firstNameOf(sender?.name);
  const hours = hoursText(mask);
  return `${first ? `Hi ${first},` : "Hello,"}\nWe would open rooms at ${hotel} by day from ${hours}.`;
}

export type ReplyAction =
  | { kind: "none" }
  | { kind: "mailto"; label: string; href: string; text: string }
  | { kind: "copy"; label: string; text: string };

/**
 * The one action under the strip. With a sender email it is a mailto: link (the reader's own mail app sends it);
 * otherwise the same text to copy. Nothing until at least one hour is marked.
 */
export function replyAction(hotel: string, mask: HourMask, sender?: Partial<SheetSender> | null): ReplyAction {
  if ((mask & DAY_MASK) === 0) return { kind: "none" };
  const text = replyBody(hotel, mask, sender);
  const email = sender?.email?.trim();
  if (email) {
    const href = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(replySubject(hotel))}&body=${encodeURIComponent(text)}`;
    return { kind: "mailto", label: "Reply by email", href, text };
  }
  return { kind: "copy", label: "Copy as text", text };
}

export const REPLY_NAME_MAX = 80;
export const REPLY_NOTE_MAX = 500;

/** The body of POST /api/d/:token/reply: the marked hours, plus name and note only when given. */
export function buildReplyRequest(mask: HourMask, name?: string, note?: string): DaySheetReplyRequest {
  const req: DaySheetReplyRequest = { hours: mask & DAY_MASK };
  const n = name?.trim().slice(0, REPLY_NAME_MAX);
  const m = note?.trim().slice(0, REPLY_NOTE_MAX);
  if (n) req.name = n;
  if (m) req.message = m;
  return req;
}

/** What to tell the reader when sending failed, and whether a plain retry makes sense. */
export function sendErrorText(e: unknown): { text: string; retry: boolean } {
  if (e instanceof ApiError && e.status === 404 && !e.unreachable) return { text: "This link is no longer active.", retry: false };
  if (e instanceof ApiError && e.status === 429) return { text: "Too many tries just now. Wait a minute and send again.", retry: false };
  if (e instanceof ApiError && e.code === "bad_hours") return { text: "Mark at least one whole hour between 6am and midnight, then send again.", retry: false };
  return { text: "Your hours were not sent. Check your connection and try again.", retry: true };
}

const replyFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });

/** "Replied Dec 12, 3:40pm, Maria Lopez: would open 7am to 10am and 6pm to 9pm" */
export function replyLine(r: Pick<DaySheetReply, "createdAt" | "name" | "hours">): string {
  const d = new Date(r.createdAt);
  const when = Number.isNaN(d.getTime()) ? "" : ` ${replyFmt.format(d)}, ${formatTimeNY(r.createdAt)}`;
  return `Replied${when}${r.name?.trim() ? `, ${r.name.trim()}` : ""}: would open ${hoursText(r.hours) || "no whole hours"}`;
}

// ---------------------------------------------------------------------------------------------
// The share link in an outreach draft
// ---------------------------------------------------------------------------------------------

const SIGN_OFF = /^(best|best wishes|best regards|kind regards|warm regards|regards|thanks|thank you|many thanks|cheers|sincerely|all the best|talk soon)[,.!]?\s*$/i;

/**
 * Put the sheet link on its own line before the sign-off ("Best," and what follows). When there is no sign-off it
 * goes at the end. Idempotent: a body that already holds the link comes back unchanged.
 */
export function insertSheetLink(body: string, url: string): string {
  if (!url || body.includes(url)) return body;
  const lines = body.replace(/\s+$/, "").split("\n");
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (SIGN_OFF.test(lines[i]!.trim())) {
      at = i;
      break;
    }
  }
  if (at === -1) return `${lines.join("\n")}\n\n${url}`;
  const before = lines.slice(0, at);
  while (before.length && before[before.length - 1]!.trim() === "") before.pop();
  const after = lines.slice(at);
  return [...before, "", url, "", ...after].join("\n").replace(/^\n+/, "");
}
