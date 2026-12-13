import type { Config } from "@netlify/functions";
import { z } from "zod";
import { KEYS } from "../../engine";
import type { OutreachUpdate } from "../../shared/api";
import type { EmailDelivery, OutreachDraft, OutreachStatus, SenderProfile } from "../../shared/types";
import { netlify, type ApiHandler } from "./lib/app";
import { findLead, loadSender, loadView, outreachFor } from "./lib/data";
import type { Deps } from "./lib/deps";
import { MailError } from "./lib/mail";
import { markContactedSafely, unmarkContactedSafely } from "./lib/pipeline";
import { allowMethods, badRequest, conflict, json, notFound, readJson, unauthorized } from "./lib/http";
import { primaryContact } from "./lib/rows";
import {
  alreadySentText,
  heldText,
  loadSendRecord,
  SEND_IN_PROGRESS_MS,
  sendIdempotencyKey,
  sendKeyOf,
  type EmailSendRecord,
} from "./lib/sends";
import type { Session } from "./lib/session";
import { conditional } from "./lib/whop";

const UpdateSchema: z.ZodType<OutreachUpdate> = z.strictObject({
  subject: z.string().trim().min(1).max(200).optional(),
  body: z.string().trim().min(1).max(5000).optional(),
  linkedinNote: z.string().trim().max(300).optional(),
  status: z.enum(["draft", "approved", "skipped", "sent"]).optional(),
  contactId: z.string().min(1).max(200).optional(),
  confirmSend: z.boolean().optional(),
  expectedContactId: z.string().min(1).max(200).nullable().optional(),
  sendOutcome: z.enum(["sent", "not_sent"]).optional(),
});

/**
 * Statuses: draft → approved | skipped; approved → sent (a human marking it sent after sending it themselves);
 * any state → draft. Also, for the interface: approved → skipped (decide against an approved email), and
 * sent → approved (undo "Mark as sent", keeping the original approval). Staying in the same state is allowed.
 * An email Daybook itself sent never leaves "sent" (see `handle`).
 */
const ALLOWED: Record<OutreachStatus, OutreachStatus[]> = {
  draft: ["approved", "skipped"],
  approved: ["sent", "skipped"],
  skipped: [],
  sent: ["approved"],
};

const EDITABLE = ["subject", "body", "linkedinNote", "contactId"] as const;

function canMove(from: OutreachStatus, to: OutreachStatus): boolean {
  return from === to || to === "draft" || ALLOWED[from].includes(to);
}

/** "Jane Doe <jane@nappr.example>" from the sender's name and DAYBOOK_MAIL_FROM (kept as is if it already has a name). */
function fromHeader(sender: SenderProfile, address?: string): string | undefined {
  if (!address) return undefined;
  if (address.includes("<")) return address;
  const name = sender.name.replace(/[<>"\r\n]/g, "").trim();
  return name ? `${name} <${address}>` : address;
}

const UNKNOWN_REASON =
  "The email service did not confirm this email, so it may have been sent. Check Resend before doing anything else: " +
  "Daybook will not send to this hotel until someone records whether it went out.";

/** Errors from storage can carry URLs and keys: their class only. */
const errorName = (error: unknown) => (error instanceof Error ? error.name : "unknown error");

/**
 * What approving does with the email (draft -> approved). The message is the approved text exactly, edits included.
 * It goes only to an address published on the hotel's own site (or verified), never to a guessed one; only once per
 * hotel (lib/sends.ts); and only when live sending is configured and the session is signed in. Otherwise it is a
 * preview.
 *
 * A real send needs `confirmed`: without it this throws 409 `confirm_send` before anything is sent or saved, so one
 * click or keypress can never send an email. The message names the recipient for the confirmation dialog.
 * `expectedContactId` is the contact the person saw; if the draft now goes to someone else this throws 409
 * `contact_changed`, also before anything is sent or saved. `attempt.made` is set once this request has claimed the
 * hotel's send, so the caller knows the outcome is its own to record.
 */
async function deliverOnApproval(
  deps: Deps,
  session: Session,
  hotelId: string,
  draft: OutreachDraft,
  now: string,
  confirmed: boolean,
  expectedContactId: string | null | undefined,
  attempt: { made: boolean },
): Promise<EmailDelivery> {
  const [view, sender, record] = await Promise.all([
    loadView(deps, session),
    loadSender(deps, session.workspace),
    // Only a signed-in session ever sends, so only its record can exist.
    session.signedIn ? loadSendRecord(deps, session.workspace, hotelId) : null,
  ]);
  const lead = findLead(view, hotelId);
  // The person the draft was written for can drop off the lead's list (a later lookup keeps only the top few). The
  // editor then shows the primary contact, so the reason below is about that person; nothing is sent to them unchosen.
  const named = draft.contactId ? lead.contacts.find((c) => c.id === draft.contactId) : undefined;
  const contact = named ?? primaryContact(lead);
  const stale = draft.contactId !== undefined && !named;
  if (expectedContactId !== undefined && (draft.contactId ?? primaryContact(lead)?.id ?? null) !== expectedContactId) {
    throw conflict(
      "This email is now addressed to someone other than the person on your screen (it was changed in another tab or window). Nothing has been sent or approved. Reload, check the To line, then approve again.",
      "contact_changed",
    );
  }
  const { mailer } = deps;
  const base: EmailDelivery = {
    mode: mailer.mode,
    status: "previewed",
    at: now,
    from: fromHeader(sender, mailer.from),
    ...(sender.email ? { replyTo: sender.email } : {}),
    subject: draft.subject,
    body: draft.body,
  };
  const blocked = (reason: string): EmailDelivery => ({ ...base, status: "blocked", reason });
  const held = (r: EmailSendRecord): EmailDelivery => ({ ...base, status: "unknown", to: r.to, reason: heldText(r, deps.now()) });

  // Checked before anything else, so no dialog ever offers to send a second email to this hotel.
  if (record?.state === "sent") return blocked(`${alreadySentText(record.to)} Send any follow-up from your own mail.`);
  if (record) return held(record);
  if (draft.delivery?.status === "sent") return blocked(`${alreadySentText(draft.delivery.to)} Send any follow-up from your own mail.`);
  if (!contact) return blocked("This draft has no contact, so there is no one to send it to.");
  // Guests never see hotel staff addresses (lib/data.ts maskStaff), so their preview names no recipient.
  if (!session.signedIn) return { ...base, reason: "A preview: only a signed-in session sees the recipient and sends email." };
  if (!contact.email || (contact.emailStatus !== "published" && contact.emailStatus !== "verified")) {
    return blocked(
      contact.email
        ? `${contact.email} is a guess from the usual pattern, not an address the hotel publishes, so it is not used.`
        : `No email address is known for ${contact.name}.`,
    );
  }
  if (stale) {
    return blocked(
      `The person this draft was written for is no longer listed for this hotel. Choose who it goes to in the To line, then approve again.`,
    );
  }
  const ready: EmailDelivery = { ...base, to: contact.email };
  if (mailer.mode !== "live") return ready;
  if (!ready.from) return blocked("No sending address is configured (DAYBOOK_MAIL_FROM).");
  if (!confirmed) {
    throw conflict(
      `Approving this sends a real email to ${contact.name} <${contact.email}> from ${ready.from}. Nothing has been sent or approved yet.`,
      "confirm_send",
    );
  }

  // Claim the hotel's one send before the request goes out: of two approvals racing, only one gets here.
  const key = sendKeyOf(session.workspace, hotelId);
  const claim: EmailSendRecord = {
    state: "sending",
    hotelId,
    to: contact.email,
    from: ready.from,
    subject: draft.subject,
    body: draft.body,
    idempotencyKey: sendIdempotencyKey(session.workspace, hotelId, contact.email, draft.subject, draft.body),
    claimedAt: now,
  };
  if (!(await conditional(deps.store).setIfAbsent(key, claim))) {
    const other = await loadSendRecord(deps, session.workspace, hotelId);
    if (!other || other.state === "sent") return blocked(`${alreadySentText(other?.to)} Send any follow-up from your own mail.`);
    return held(other);
  }
  attempt.made = true;
  try {
    const { id } = await mailer.send({
      from: ready.from,
      to: contact.email,
      replyTo: ready.replyTo,
      subject: draft.subject,
      text: draft.body,
      idempotencyKey: claim.idempotencyKey,
    });
    try {
      await deps.store.set(key, { ...claim, state: "sent", at: now, providerId: id } satisfies EmailSendRecord);
    } catch (error) {
      // The claim stays "sending", which blocks any further send just the same.
      console.error(`Send record for ${hotelId} not updated after sending: ${errorName(error)}`);
    }
    return { ...ready, status: "sent", providerId: id };
  } catch (error) {
    // Anything but a clear refusal may have gone out.
    const outcome = error instanceof MailError ? error.outcome : "unknown";
    console.error(`Email for ${hotelId} ${outcome === "not_sent" ? "was not sent" : "has no confirmed outcome"}:`, error instanceof Error ? error.message : String(error));
    if (outcome === "not_sent") {
      try {
        await deps.store.delete(key);
      } catch (deleteError) {
        // Left as "sending", it holds further sends until a person records that nothing went out.
        console.error(`Send claim for ${hotelId} not released: ${errorName(deleteError)}`);
      }
      return { ...ready, status: "failed", reason: "The email service refused it. Nothing was sent; send it from your own mail or try again later." };
    }
    try {
      await deps.store.set(key, { ...claim, state: "unknown", at: now } satisfies EmailSendRecord);
    } catch (setError) {
      console.error(`Send record for ${hotelId} not marked unknown: ${errorName(setError)}`);
    }
    return { ...ready, status: "unknown", reason: UNKNOWN_REASON };
  }
}

/**
 * A person checked Resend after a send with no confirmed outcome and records what happened. "sent": the record and
 * the draft say sent, and the lead is contacted. "not_sent": the hold is released, so the email can be approved again.
 */
async function recordSendOutcome(
  deps: Deps,
  session: Session,
  hotelId: string,
  current: OutreachDraft,
  version: string,
  outcome: "sent" | "not_sent",
): Promise<Response> {
  if (!session.signedIn) throw unauthorized("Sign in with the passcode to record what happened to an email.");
  const store = conditional(deps.store);
  const key = sendKeyOf(session.workspace, hotelId);
  const found = await store.getVersioned<EmailSendRecord>(key);
  if (!found || found.value.state === "sent") {
    throw conflict(found ? alreadySentText(found.value.to) : "There is no unconfirmed email to this hotel to record.", "no_unknown_send");
  }
  const record = found.value;
  const now = deps.now();
  if (record.state === "sending" && now.getTime() - Date.parse(record.claimedAt) < SEND_IN_PROGRESS_MS) {
    throw conflict(heldText(record, now), "send_in_progress");
  }
  const at = now.toISOString();
  const name = (await loadSender(deps, session.workspace)).name || "A team member";
  // The message is the one in the record, the one that may have gone out: the draft may have been rewritten since.
  const delivery: EmailDelivery = {
    ...(current.delivery?.status === "unknown" ? current.delivery : { mode: "live" as const }),
    at: record.at ?? record.claimedAt,
    to: record.to,
    ...(record.from ? { from: record.from } : {}),
    subject: record.subject,
    body: record.body,
    status: outcome === "sent" ? "sent" : "failed",
    reason:
      outcome === "sent"
        ? `${name} checked the email service: it was sent.`
        : `${name} checked the email service: it was not sent. Move it back to draft and approve it again to send it.`,
  };

  if (outcome === "sent") {
    if (!(await store.setIfVersion(key, { ...record, state: "sent", at, resolvedBy: name } satisfies EmailSendRecord, found.version))) {
      throw conflict("Someone else just recorded this email. Reload to see it.", "draft_changed");
    }
    const next: OutreachDraft = {
      ...current,
      subject: record.subject,
      body: record.body,
      status: "sent",
      sentAt: at,
      delivery,
      approvedAt: current.approvedAt ?? at,
    };
    // The email went out: the draft must say so whatever else changed it meanwhile.
    if (!(await store.setIfVersion(KEYS.outreach(session.workspace, hotelId), next, version))) {
      await deps.store.set(KEYS.outreach(session.workspace, hotelId), next);
    }
    if (current.status !== "sent") await markContactedSafely(deps, hotelId);
    return json(next);
  }

  // Not sent: the draft first (a conflict changes nothing), then the hold is released.
  const next: OutreachDraft = current.delivery?.status === "unknown" ? { ...current, delivery } : current;
  if (next !== current && !(await store.setIfVersion(KEYS.outreach(session.workspace, hotelId), next, version))) {
    throw conflict("This draft was changed in another tab or window. Reload to see it, then try again.", "draft_changed");
  }
  const again = await store.getVersioned<EmailSendRecord>(key);
  if (again?.version === found.version) await deps.store.delete(key);
  return json(next);
}

export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "PUT");
  const update = await readJson(req, UpdateSchema);
  const key = KEYS.outreach(session.workspace, params.id);
  const store = conditional(deps.store);
  const found = await store.getVersioned<OutreachDraft>(key);
  // A guest's record holds opaque contact ids only (lib/data.ts opaqueContactId), so it is read, edited and stored so.
  const current = await outreachFor(deps, session, found?.value ?? null);
  if (!found || !current) {
    findLead(await loadView(deps, session), params.id);
    throw notFound("This lead has no draft yet. Generate one first.");
  }
  if (update.sendOutcome) {
    const others = Object.entries(update).filter(([field, value]) => field !== "sendOutcome" && value !== undefined);
    if (others.length) throw badRequest("Record what happened to an email on its own, with no other change.");
    return recordSendOutcome(deps, session, params.id, current, found.version, update.sendOutcome);
  }
  // A guest names a contact by the opaque id it was shown, resolved in its own masked view: a raw id (which spells a
  // name) matches nothing there, so a guessed name is refused exactly like any other unknown id.
  if (!session.signedIn && update.contactId !== undefined && update.contactId !== current.contactId) {
    const lead = findLead(await loadView(deps, session), params.id);
    if (!lead.contacts.some((c) => c.id === update.contactId)) {
      throw badRequest(`Lead “${lead.id}” has no contact with that id.`, "unknown_contact");
    }
  }

  const edits: Partial<Pick<OutreachDraft, (typeof EDITABLE)[number]>> = {};
  for (const field of EDITABLE) {
    const value = update[field];
    if (value !== undefined && value !== current[field]) edits[field] = value;
  }
  const edited = Object.keys(edits).length > 0;
  // Editing approved text withdraws the approval: it was given to different words.
  const target = update.status ?? (edited && current.status === "approved" ? "draft" : current.status);
  // An email Daybook sent cannot be unsent: it stays "sent" with its delivery, so no undo, Back to draft or edit can
  // make the hotel look unwritten to (and the send record in lib/sends.ts holds any second send regardless).
  if (current.status === "sent" && current.delivery?.status === "sent" && (target !== "sent" || edited)) {
    throw conflict(`${alreadySentText(current.delivery.to)} It cannot be unsent, so it stays sent; send any follow-up from your own mail.`, "already_sent");
  }
  if (!canMove(current.status, target)) {
    throw conflict(`An outreach email cannot go from ${current.status} to ${target}.`, "invalid_transition");
  }
  if (edited && target === "sent") throw conflict("A sent email cannot be edited.", "invalid_transition");

  const now = deps.now().toISOString();
  const attempt = { made: false };
  const next: OutreachDraft = { ...current, ...edits, status: target };
  if (edited) next.editedAt = now;
  if (target !== current.status) {
    if (target === "approved") {
      delete next.sentAt;
      // Undoing "Mark as sent" keeps the approval that was given; anything else is a fresh approval.
      if (current.status !== "sent" || edited || !current.approvedAt) {
        next.approvedAt = now;
        next.approvedBy = session.signedIn ? (await loadSender(deps, session.workspace)).name : "Guest workspace";
      }
      // Only a fresh approval of a draft produces an email, built from the text as approved (edits above included).
      if (current.status === "draft") {
        next.delivery = await deliverOnApproval(deps, session, params.id, next, now, update.confirmSend === true, update.expectedContactId, attempt);
        if (next.delivery.status === "sent") {
          next.status = "sent";
          next.sentAt = now;
        }
      }
    } else if (target === "sent") {
      next.sentAt = now;
    } else {
      // draft or skipped: no approval stands.
      delete next.approvedAt;
      delete next.approvedBy;
      delete next.sentAt;
    }
  }
  // Only over the version read above: a change from another tab, a regenerated draft or Lucy is never silently lost.
  if (!(await store.setIfVersion(key, next, found.version))) {
    // An email this request sent (or may have sent) must be on the record whatever changed meanwhile. Anything else
    // was decided on a draft that is no longer there: the person reloads and decides again.
    if (attempt.made && (next.delivery?.status === "sent" || next.delivery?.status === "unknown")) await deps.store.set(key, next);
    else throw conflict("This draft was changed in another tab or window. Reload to see it, then try again.", "draft_changed");
  }
  // The email went out (sent on approval, or a member marking it sent): the lead is contacted. After the draft is
  // saved, through the same idempotent path as a manual stage change, and it never throws: whatever happens to the
  // pipeline, the approval (and an email that may already be sent) stands.
  if (session.signedIn && next.status === "sent" && current.status !== "sent") {
    await markContactedSafely(deps, params.id);
  }
  // "Not sent yet" or Back to draft after "Mark as sent": the automatic "contacted" is taken back, with its Whop event
  // if that is still queued (lib/pipeline.ts).
  if (session.signedIn && current.status === "sent" && next.status !== "sent") {
    await unmarkContactedSafely(deps, params.id);
  }
  return json(next);
};

export default netlify(handle);

export const config: Config = {
  path: "/api/leads/:id/outreach",
  // Writes a record per call (and may send an approved email): 60 per minute per visitor IP.
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
