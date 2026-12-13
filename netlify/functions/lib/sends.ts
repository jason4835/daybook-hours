/**
 * "Only once per hotel", made durable. A real send is recorded under its own key per (workspace, hotel), apart from
 * the draft: Regenerate, Back to draft, a second tab or Lucy can rewrite a draft, but nothing rewrites this record.
 *
 * The record is created with setIfAbsent before the request to Resend goes out, so of two approvals racing (two tabs
 * confirming at once) exactly one sends; the other finds the record and sends nothing. After the request:
 * - accepted: the record becomes "sent" and is never deleted;
 * - refused, or Resend never reached: the record is deleted, nothing was sent, and the email can be approved again;
 * - no confirmed outcome (a timeout, an unreadable answer): the record becomes "unknown" and blocks every further send
 *   to the hotel until a signed-in person checks Resend and records what happened (lead-outreach.ts `sendOutcome`).
 * A record still "sending" after its function ended (the function died mid-send) is treated like "unknown".
 */
import { createHash } from "node:crypto";
import type { Deps } from "./deps";
import { API_KEYS } from "./keys";

export interface EmailSendRecord {
  state: "sending" | "sent" | "unknown";
  hotelId: string;
  to: string;
  from?: string;
  subject: string;
  body: string;
  /** Sent to Resend as the Idempotency-Key: the same for the same approved message (`sendIdempotencyKey`). */
  idempotencyKey: string;
  /** When the send was claimed, just before the request went out. */
  claimedAt: string;
  /** When it was accepted, found unknown, or recorded by a person. */
  at?: string;
  providerId?: string;
  /** The person who recorded the outcome of an unknown send after checking Resend. */
  resolvedBy?: string;
}

/** A send claimed this recently may still be under way in another request, so nobody may record it as not sent yet. */
export const SEND_IN_PROGRESS_MS = 2 * 60_000;

export const sendKeyOf = (workspace: string, hotelId: string) => API_KEYS.emailSend(workspace, hotelId);

export async function loadSendRecord(deps: Pick<Deps, "store">, workspace: string, hotelId: string): Promise<EmailSendRecord | null> {
  return deps.store.get<EmailSendRecord>(sendKeyOf(workspace, hotelId));
}

/**
 * Stable per approved message: the same workspace, hotel, recipient and text always give the same key, so a retried
 * request is one email at Resend (which keeps a key for 24 hours), and a changed message is a different one.
 */
export function sendIdempotencyKey(workspace: string, hotelId: string, to: string, subject: string, body: string): string {
  const hash = createHash("sha256").update([workspace, hotelId, to.toLowerCase(), subject, body].join("\u0000")).digest("hex");
  return `daybook-${hash.slice(0, 48)}`;
}

/** "Daybook already sent an email to this hotel (to jane@aliz.example)." */
export function alreadySentText(to?: string): string {
  return `Daybook already sent an email to this hotel${to ? ` (to ${to})` : ""}, and it sends only one per hotel.`;
}

/** Why a send is on hold, for a record that is not "sent". */
export function heldText(record: EmailSendRecord, now: Date): string {
  if (record.state === "sending" && now.getTime() - Date.parse(record.claimedAt) < SEND_IN_PROGRESS_MS) {
    return `An email to this hotel (to ${record.to}) is being sent from another tab or window right now. Nothing more was sent; reload in a minute to see what happened.`;
  }
  return (
    `An earlier email to this hotel (to ${record.to}) may have been sent: the email service did not confirm it. ` +
    "Check Resend for it before doing anything else. Daybook will not send to this hotel until someone records whether it went out."
  );
}
