import { randomUUID } from "node:crypto";
import type { LeadRow } from "../../../shared/api";
import type { DaySheetReply, DaySheetShare } from "../../../shared/types";
import type { Deps } from "./deps";
import { HttpError } from "./http";
import { API_KEYS } from "./keys";
import type { Session } from "./session";

/**
 * Replies a hotel's sheet takes in any 24 hours; past this, new ones are refused (429), not old ones evicted, so spam on a
 * public link cannot push out the hotel's real reply. The window slides, so the hotel can always reply again a day later.
 */
export const MAX_REPLIES = 20;
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** Bounds the stored list. The earliest MAX_REPLIES are never dropped; past this, the oldest of the later ones go. */
export const MAX_STORED_REPLIES = 200;

/** Stores a reply with the hotel of the frozen share it came from. Read-modify-write: a rare race may drop one. */
export async function addReply(
  deps: Deps,
  share: Pick<DaySheetShare, "hotelId" | "sheet">,
  reply: Pick<DaySheetReply, "hours" | "name" | "message">,
): Promise<DaySheetReply> {
  const key = API_KEYS.sheetReplies(share.hotelId);
  const earlier = (await deps.store.get<DaySheetReply[]>(key)) ?? [];
  const since = deps.now().getTime() - WINDOW_MS;
  if (earlier.filter((r) => Date.parse(r.createdAt) > since).length >= MAX_REPLIES) {
    throw new HttpError(429, "reply_limit", "This day sheet has had too many replies today. Try again tomorrow.");
  }
  const stored: DaySheetReply = {
    id: randomUUID(),
    hotelId: share.hotelId,
    hotelName: share.sheet.name,
    hours: reply.hours,
    ...(reply.name ? { name: reply.name } : {}),
    ...(reply.message ? { message: reply.message } : {}),
    createdAt: deps.now().toISOString(),
  };
  // The list is newest first (only this function writes it), so the earliest replies sit at the end.
  const all = [stored, ...earlier];
  const kept = all.length > MAX_STORED_REPLIES ? [...all.slice(0, MAX_STORED_REPLIES - MAX_REPLIES), ...all.slice(-MAX_REPLIES)] : all;
  await deps.store.set(key, kept);
  return stored;
}

const newestFirst = (a: DaySheetReply, b: DaySheetReply) => b.createdAt.localeCompare(a.createdAt);

/** One hotel's replies, newest first. Partner conversations: callers must check the session is signed in. */
export async function loadHotelReplies(deps: Deps, hotelId: string): Promise<DaySheetReply[]> {
  return ((await deps.store.get<DaySheetReply[]>(API_KEYS.sheetReplies(hotelId))) ?? []).sort(newestFirst);
}

/** Every reply across hotels, newest first. Signed-in sessions only. */
export async function loadAllReplies(deps: Deps): Promise<DaySheetReply[]> {
  const keys = await deps.store.list(API_KEYS.sheetRepliesPrefix);
  const lists = await Promise.all(keys.map((key) => deps.store.get<DaySheetReply[]>(key)));
  return lists.flatMap((list) => list ?? []).sort(newestFirst);
}

/** Adds `repliedHours` (the latest reply's hours) to rows, for signed-in sessions only; guests get rows unchanged. */
export async function withRepliedHours(deps: Deps, session: Session, rows: LeadRow[]): Promise<LeadRow[]> {
  if (!session.signedIn) return rows;
  const latest = new Map<string, number>();
  for (const reply of await loadAllReplies(deps)) if (!latest.has(reply.hotelId)) latest.set(reply.hotelId, reply.hours);
  return rows.map((row) => (latest.has(row.id) ? { ...row, repliedHours: latest.get(row.id) } : row));
}
