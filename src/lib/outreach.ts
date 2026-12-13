/**
 * Outreach status rules on the client. Mirrors PUT /api/leads/:id/outreach so no button or shortcut offers a move the
 * API would reject: draft → approved | skipped; approved → sent | skipped; sent → approved (undo "Mark as sent");
 * any state → draft; staying put is a no-op. An email Daybook itself sent never leaves "sent" (`sentByDaybook`).
 */
import type { Contact, OutreachDraft, OutreachStatus } from "@shared/types";

const ALLOWED: Record<OutreachStatus, OutreachStatus[]> = {
  draft: ["approved", "skipped"],
  approved: ["sent", "skipped"],
  skipped: [],
  sent: ["approved"],
};

export function canMove(from: OutreachStatus, to: OutreachStatus): boolean {
  return from !== to && (to === "draft" || ALLOWED[from].includes(to));
}

/** Daybook sent this email itself: it cannot be unsent, so it is not undone, moved back to draft or edited. */
export function sentByDaybook(outreach: Pick<OutreachDraft, "status" | "delivery"> | null | undefined): boolean {
  return outreach?.status === "sent" && outreach.delivery?.status === "sent";
}

/** The name the greeting opens with ("Hi Jane," gives "Jane"); undefined for "Hello," or no greeting. */
export function greetingName(body: string): string | undefined {
  const m = /^\s*(?:Hi|Hello|Dear|Good (?:morning|afternoon))\s+([^,\n]{1,60}?)\s*,/i.exec(body);
  return m?.[1].trim() || undefined;
}

/**
 * The name in the greeting when it is not the person the email goes to (the To line changed after the draft was
 * written), so the editor can say so before anyone approves. Undefined when it names them, or names no one.
 */
export function greetingMismatch(body: string, to: Pick<Contact, "name"> | undefined): string | undefined {
  const named = greetingName(body);
  if (!named || !to) return undefined;
  const parts = new Set(to.name.toLowerCase().split(/[^\p{L}'-]+/u).filter(Boolean));
  return named.toLowerCase().split(/\s+/).some((word) => parts.has(word)) ? undefined : named;
}

/**
 * The moves that put `to` back to `from` (for Undo). One step when the API allows it directly, otherwise through
 * draft (e.g. skipped → draft → approved). Empty when nothing needs doing.
 */
export function undoPath(from: OutreachStatus, to: OutreachStatus): OutreachStatus[] {
  if (from === to) return [];
  if (canMove(to, from)) return [from];
  if (canMove(to, "draft") && canMove("draft", from)) return ["draft", from];
  return [];
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/**
 * A draft written before anyone was found opens with a general greeting. Stale when the lead now has contacts, the
 * draft is still a draft, and its opening does not name any of them.
 */
export function isGreetingStale(outreach: OutreachDraft | null, contacts: Contact[], body = outreach?.body ?? ""): boolean {
  if (!outreach || outreach.status !== "draft" || contacts.length === 0) return false;
  const opening = body.slice(0, 160).toLowerCase();
  const words = new Set(opening.split(/[^\p{L}'-]+/u).filter(Boolean));
  return !contacts.some((c) =>
    c.name
      .toLowerCase()
      .split(/[^\p{L}'-]+/u)
      .some((part) => part.length > 2 && words.has(part)),
  );
}

/** Body word range for drafts stored before the server recorded one (the range without a day sheet). */
export const FALLBACK_WORD_LIMITS = { min: 90, max: 130 } as const;

/**
 * The editor's word-count state: within the range the server checked this draft against, and the hint shown when not.
 * Older drafts carry no range and fall back to 90 to 130.
 */
export function wordGuide(words: number, limits: OutreachDraft["wordLimits"]): { ok: boolean; hint: string } {
  const { min, max } = limits ?? FALLBACK_WORD_LIMITS;
  return { ok: words >= min && words <= max, hint: `aim for ${min} to ${max}` };
}
