/**
 * Outreach editor. Draft (streamed), edit with autosave, approve / skip / mark as sent with Undo.
 * Approving builds the email from the text on screen: a preview by default, sent by the server only when live sending
 * is configured (netlify/functions/lib/mail.ts). Gmail and mail-app buttons open a prefilled compose window instead.
 */
import { useCallback, useEffect, useImperativeHandle, useRef, useState, forwardRef, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, ChevronDown, CircleSlash, Copy, Mail, Pencil, RotateCcw, Send, TriangleAlert, Undo2 } from "lucide-react";
import type { LeadDetail } from "@shared/api";
import type { Contact, EmailDelivery, OutreachDraft, OutreachStatus } from "@shared/types";
import { ApiError, streamDraft } from "@/api/client";
import { errorMessage, keys, useDaySheet, useSaveOutreach, useSession } from "@/api/hooks";
import { cn, gmailComposeUrl, mailtoUrl, wordCount } from "@/lib/format";
import { canMove, firstName, greetingMismatch, isGreetingStale, sentByDaybook, undoPath, wordGuide } from "@/lib/outreach";
import { usePrefs } from "@/lib/prefs";
import { formatWhenNY } from "@/lib/time";
import { OutreachStatusBadge } from "./LeadRowItem";
import { SheetLinkAction } from "./sheet/SheetLinkAction";
import { Button, Block, BlockHeader } from "./ui";

export interface OutreachActions {
  approve: () => void;
  skip: () => void;
  edit: () => void;
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";
type Fields = { subject?: string; body?: string; linkedinNote?: string };

const STATUS_VERB: Record<OutreachStatus, string> = { approved: "Approved", skipped: "Skipped", sent: "Marked as sent", draft: "Moved back to draft" };
const STATUS_WORD: Record<OutreachStatus, string> = { approved: "approved", skipped: "skipped", sent: "sent", draft: "a draft" };
const STATUS_ATTEMPT: Record<OutreachStatus, string> = { approved: "approve", skipped: "skip", sent: "mark as sent", draft: "move back to draft" };
/** Server refusals that mean the draft on screen is out of date: the lead is reloaded so the person sees the real one. */
const STALE_CODES = new Set(["contact_changed", "draft_changed", "already_sent"]);

/** A small action in a field's label row (Open email in, Copy note): quiet text with an icon, the field's own tools. */
const FIELD_ACTION =
  "inline-flex items-center gap-1 rounded text-[12px] font-medium text-ink-2 transition-colors hover:text-ink hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:no-underline max-md:min-h-11";

/** One quiet "Open email in…" instead of two near-identical links: the draft, pre-filled, in Gmail or in the computer's mail app. Daybook sends nothing; you press send there. */
function OpenEmailMenu({ to, subject, body }: { to?: string; subject: string; body: string }) {
  const item = "flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-[13px] text-ink outline-none data-[highlighted]:bg-hover";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={FIELD_ACTION}>
        <Mail className="size-3.5" aria-hidden /> Open email in
        <ChevronDown className="size-3 text-muted" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-40 w-56 rounded-[10px] border border-line bg-surface p-1 shadow-[0_8px_28px_rgba(12,26,43,0.12)]"
        >
          <DropdownMenu.Item asChild className={item}>
            <a href={gmailComposeUrl(to, subject, body)} target="_blank" rel="noopener noreferrer">
              Gmail<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </DropdownMenu.Item>
          <DropdownMenu.Item asChild className={item}>
            <a href={mailtoUrl(to, subject, body)}>Your mail app</a>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Esc leaves the field, as the shortcut sheet promises, so e, a and s act on the draft again. Every draft field uses it. */
export function blurOnEscape(e: Pick<KeyboardEvent<HTMLElement>, "key" | "currentTarget">) {
  if (e.key === "Escape") e.currentTarget.blur();
}

export const OutreachEditor = forwardRef<OutreachActions, { detail: LeadDetail }>(function OutreachEditor({ detail }, ref) {
  const id = detail.lead.id;
  const qc = useQueryClient();
  const save = useSaveOutreach(id);
  const session = useSession();
  const shortcuts = usePrefs().shortcuts;
  // The lead's day sheet (shared with the Day sheet card through the query cache): only its live link is used here.
  const sheetUrl = useDaySheet(id).data?.share?.url;
  const outreach = detail.outreach;
  const contacts = detail.lead.contacts;

  const [subject, setSubject] = useState(outreach?.subject ?? "");
  const [body, setBody] = useState(outreach?.body ?? "");
  const [note, setNote] = useState(outreach?.linkedinNote ?? "");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [contactId, setContactId] = useState<string | undefined>(outreach?.contactId ?? detail.lead.primaryContactId ?? contacts[0]?.id);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const syncedKey = useRef<string>("");
  /** Contact id a rewrite is waiting on confirmation for ("" = no particular contact). null = nothing pending. */
  const [confirmRewrite, setConfirmRewrite] = useState<string | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirmRewrite != null) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      confirmRef.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    }
  }, [confirmRewrite]);

  // Sync local fields when the lead or the server draft identity changes (not on every optimistic patch).
  const serverKey = `${id}|${outreach?.createdAt ?? "none"}`;
  useEffect(() => {
    if (syncedKey.current === serverKey) return;
    syncedKey.current = serverKey;
    setSubject(outreach?.subject ?? "");
    setBody(outreach?.body ?? "");
    setNote(outreach?.linkedinNote ?? "");
    setSaveState("idle");
    setContactId(outreach?.contactId ?? detail.lead.primaryContactId ?? contacts[0]?.id);
  }, [serverKey, outreach, detail.lead.primaryContactId, contacts]);

  // Abort a stream when leaving the lead.
  useEffect(() => () => abortRef.current?.abort(), [id]);

  /** The latest edit waiting for the autosave timer; null once it has been sent. */
  const pendingRef = useRef<Fields | null>(null);
  /** The current mutation, for the unmount cleanup (which only sees the first render's closure). */
  const saveRef = useRef(save);
  saveRef.current = save;
  /** What a screen reader hears about writing: set when writing starts and when it ends, not on every token. */
  const [writeStatus, setWriteStatus] = useState("");

  const flush = useCallback(
    (fields?: Fields) => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = null;
      pendingRef.current = null;
      const f = fields ?? { subject, body, linkedinNote: note };
      setSaveState("saving");
      save.mutate(f, {
        onSuccess: () => setSaveState("saved"),
        onError: (e) => {
          setSaveState("error");
          toast.error("Your edit wasn’t saved", { description: errorMessage(e) });
        },
      });
    },
    [save, subject, body, note],
  );

  const schedule = (next: Fields) => {
    setSaveState("dirty");
    if (timer.current) window.clearTimeout(timer.current);
    const merged = { subject, body, linkedinNote: note, ...next };
    pendingRef.current = merged;
    timer.current = window.setTimeout(() => flush(merged), 900);
  };

  // Leaving the lead (j/k, a click on another row) inside the autosave delay sends the edit now instead of dropping it.
  // The mutation's own onMutate/onError still patch and roll back the lead's cache after unmount; the toast is chained
  // here because per-call callbacks passed to `mutate` do not run once the component is gone.
  useEffect(
    () => () => {
      if (!timer.current) return;
      window.clearTimeout(timer.current);
      timer.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending) {
        saveRef.current.mutateAsync(pending).catch((e) => toast.error("Your edit wasn’t saved", { description: errorMessage(e) }));
      }
    },
    [],
  );

  // Closing or reloading the tab while an edit is unsaved or still on its way asks first (the browser's own prompt).
  const unsaved = saveState === "dirty" || saveState === "saving" || saveState === "error" || save.isPending;
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsaved]);

  // Set when the server says this approval would send a real email: it holds the server's own description of the
  // send (who to, who from) until the person confirms or cancels. Nothing is approved or sent while it is open.
  const [sendConfirm, setSendConfirm] = useState<{ message: string } | null>(null);
  const emailSends = session.data?.emailSends === true;

  const setStatus = useCallback(
    (status: OutreachStatus, opts: { undo?: boolean; confirmSend?: boolean } = {}) => {
      if (!outreach) return;
      const prev = outreach.status;
      if (!canMove(prev, status) || sentByDaybook(outreach)) return;
      // The edit waiting for the autosave goes with this request instead; kept until the server accepts it.
      const pending = pendingRef.current;
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = null;
      pendingRef.current = null;
      // Approving a draft always carries the text on screen, so the email is built from exactly what was approved,
      // and the recipient on screen, so it is refused if the draft now goes to someone else.
      const approving = status === "approved" && prev === "draft";
      const fields = approving || saveState === "dirty" || saveState === "error" ? { subject, body, linkedinNote: note } : {};
      const name = detail.lead.hotel.name;
      let toastId: string | number | undefined;
      save.mutate(
        {
          status,
          ...fields,
          ...(approving ? { expectedContactId: contactId ?? null } : {}),
          ...(opts.confirmSend ? { confirmSend: true } : {}),
        },
        {
          onSuccess: (saved) => {
            if (Object.keys(fields).length) setSaveState("saved");
            const delivery = approving && saved && typeof saved === "object" && "delivery" in saved ? (saved as OutreachDraft).delivery : undefined;
            if (delivery && toastId == null) {
              // A confirmed send had no notice until now: say plainly what happened.
              if (delivery.status === "sent") toast.success(`Email sent: ${name}`, { description: deliverySummary(delivery), duration: 10_000 });
              else toast(`${STATUS_VERB[status]}: ${name}`, { description: deliverySummary(delivery) });
            } else if (delivery && toastId != null) {
              // A sent email cannot be unsent, so its notice has no Undo.
              toast(delivery.status === "sent" ? `Sent: ${name}` : `${STATUS_VERB[status]}: ${name}`, {
                id: toastId,
                description: deliverySummary(delivery),
                ...(delivery.status === "sent" ? { action: undefined } : {}),
              });
            }
          },
          onError: (e) => {
            if (toastId != null) toast.dismiss(toastId);
            // Nothing was saved, the edit included: save it on its own now (unless newer typing has taken over), so
            // cancelling the send dialog or leaving the lead does not lose it.
            if (pending && pendingRef.current === null && !timer.current) flush(pending);
            // The server will not send a real email on one click: it asks, and nothing has changed yet.
            if (e instanceof ApiError && e.code === "confirm_send") {
              setSendConfirm({ message: e.message });
              return;
            }
            if (e instanceof ApiError && STALE_CODES.has(e.code)) void qc.invalidateQueries({ queryKey: keys.lead(id) });
            toast.error(`Couldn’t ${STATUS_ATTEMPT[status]} ${name}`, { description: `It is still ${STATUS_WORD[prev]}. ${errorMessage(e)}` });
          },
        },
      );
      const back = undoPath(prev, status);
      // Where an approval can send, no "Approved" notice goes up before the server has answered.
      if (opts.undo !== false && !(approving && (emailSends || opts.confirmSend))) {
        toastId = toast(`${STATUS_VERB[status]}: ${name}`, {
          description: approving ? "Building the email…" : undefined,
          action: back.length
            ? {
                label: "Undo",
                onClick: async () => {
                  try {
                    for (const step of back) await save.mutateAsync({ status: step });
                  } catch (e) {
                    toast.error(`Couldn’t undo for ${name}`, { description: `It is still ${STATUS_WORD[status]}. ${errorMessage(e)}` });
                  }
                },
              }
            : undefined,
          duration: 6000,
        });
      }
    },
    [outreach, saveState, subject, body, note, save, detail.lead.hotel.name, emailSends, contactId, flush, qc, id],
  );

  /** After a send with no confirmed outcome: the person checked Resend and records what happened. */
  const recordOutcome = (outcome: "sent" | "not_sent") => {
    const name = detail.lead.hotel.name;
    save.mutate(
      { sendOutcome: outcome },
      {
        onSuccess: () =>
          outcome === "sent"
            ? toast.success(`Recorded as sent: ${name}`)
            : toast(`Recorded as not sent: ${name}`, { description: "Move it back to draft and approve it again to send it." }),
        onError: (e) => {
          if (e instanceof ApiError && STALE_CODES.has(e.code)) void qc.invalidateQueries({ queryKey: keys.lead(id) });
          toast.error("Couldn’t record what happened to the email", { description: errorMessage(e) });
        },
      },
    );
  };

  const write = useCallback(async (forContact?: string) => {
    const cid = forContact ?? contactId;
    if (forContact) setContactId(forContact);
    setConfirmRewrite(null);
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setStreaming(true);
    setStreamText("");
    setWriteStatus("Writing…");
    try {
      const draft = await streamDraft(id, { contactId: cid, signal: ac.signal, onDelta: (t) => setStreamText((s) => s + t) });
      qc.setQueryData<LeadDetail>(keys.lead(id), (d) => (d ? { ...d, outreach: draft } : d));
      qc.invalidateQueries({ queryKey: keys.leadsAll });
      qc.invalidateQueries({ queryKey: keys.summary });
      syncedKey.current = "";
      setSubject(draft.subject);
      setBody(draft.body);
      setNote(draft.linkedinNote);
      setSaveState("idle");
      if (abortRef.current === ac) setWriteStatus("Draft to review");
    } catch (e) {
      // A failure is announced by its toast; an abort (leaving, or a newer request) says nothing.
      if (abortRef.current === ac) setWriteStatus("");
      if ((e as Error)?.name !== "AbortError") {
        toast.error("The draft wasn’t written", { description: errorMessage(e) });
        // Refused because the outreach changed (an approval, a send, another tab): show what is there now.
        void qc.invalidateQueries({ queryKey: keys.lead(id) });
      }
    } finally {
      if (abortRef.current === ac) {
        setStreaming(false);
        abortRef.current = null;
      }
    }
  }, [id, contactId, qc]);

  const editable = outreach?.status === "draft" && !streaming;
  const hasEdits = !!outreach?.editedAt || saveState === "dirty" || saveState === "error";

  /** Rewrite asks first when it would throw away the user's own edits. */
  const rewrite = (forContact?: string) => {
    if (hasEdits && confirmRewrite == null) setConfirmRewrite(forContact ?? "");
    else void write(forContact);
  };

  useImperativeHandle(
    ref,
    () => ({
      // Shortcuts only fire moves the API accepts: a approves a draft; s skips a draft or an approved email.
      approve: () => (!streaming && outreach?.status === "draft" ? setStatus("approved") : undefined),
      skip: () => (!streaming && outreach && (outreach.status === "draft" || outreach.status === "approved") ? setStatus("skipped") : undefined),
      edit: () => {
        if (editable) bodyRef.current?.focus();
      },
    }),
    [outreach, setStatus, editable, streaming],
  );

  const contact: Contact | undefined = contacts.find((c) => c.id === contactId);
  const words = wordCount(streaming ? streamText : body);
  const { ok: wordsOk, hint: wordsHint } = wordGuide(words, outreach?.wordLimits);
  const signedNote = note.length;

  // The word-limit hint is spoken once, when an edit takes the count out of range (not on every keystroke, not on load
  // and not while a draft streams in). Back in range, the region empties quietly so the next crossing speaks again.
  const [limitNote, setLimitNote] = useState("");
  const wasOk = useRef<boolean | null>(null);
  useEffect(() => {
    if (streaming) {
      wasOk.current = null;
      setLimitNote("");
      return;
    }
    if (wasOk.current === true && !wordsOk) setLimitNote(`${words} words, ${wordsHint}`);
    else if (wordsOk) setLimitNote("");
    wasOk.current = wordsOk;
  }, [streaming, wordsOk, words, wordsHint]);
  const llm = session.data?.llm;
  const stale = !streaming && isGreetingStale(outreach, contacts, body);
  const target = contact ?? contacts.find((c) => c.id === detail.lead.primaryContactId) ?? contacts[0];
  // The person approving would email has no address. Only a signed-in session can tell: a guest is never sent
  // addresses (lib/data.ts maskStaff), so a missing one there says nothing.
  const noAddress = session.data?.signedIn === true && !streaming && target !== undefined && !target.email;
  // The To line changed after the draft was written: the greeting still names someone else.
  const misnamed = !streaming && outreach?.status === "draft" ? greetingMismatch(body, contact) : undefined;
  const final = sentByDaybook(outreach);
  const unconfirmed = outreach?.delivery?.status === "unknown" && outreach.status !== "sent";
  // When and by whom it got to this status, beside the status badge.
  const statusNote =
    outreach?.status === "approved" && outreach.approvedAt
      ? `${formatWhenNY(outreach.approvedAt)}${outreach.approvedBy ? ` by ${outreach.approvedBy}` : ""}`
      : outreach?.status === "sent" && outreach.sentAt
        ? `${outreach.delivery?.status === "sent" ? "sent by Daybook" : "marked as sent"} ${formatWhenNY(outreach.sentAt)}`
        : "";

  const copyNote = async () => {
    try {
      await navigator.clipboard.writeText(note);
      toast.success("LinkedIn note copied", { description: contact?.linkedinUrl ? "Paste it into the connection request." : undefined });
    } catch {
      toast.error("Couldn’t copy. Select the note and copy it by hand.");
    }
  };

  const changeContact = (cid: string) => {
    setContactId(cid);
    if (outreach)
      save.mutate(
        { contactId: cid },
        { onError: (e) => toast.error("Couldn’t change who this email is to", { description: errorMessage(e) }) },
      );
  };

  return (
    <Block aria-labelledby="outreach-h">
      <BlockHeader
        id="outreach-h"
        title="Outreach"
        meta={
          outreach ? (
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              <OutreachStatusBadge status={outreach.status} boxed={false} />
              <span title={outreach.model ? `Model: ${outreach.model}` : undefined}>
                {[statusNote, outreach.generatedBy === "claude" ? "written by Claude" : "written from a template"].filter(Boolean).join(", ")}
              </span>
            </span>
          ) : null
        }
        actions={<SaveIndicator state={saveState} at={outreach?.editedAt} onRetry={() => flush()} />}
      />
      {/* Always mounted, so the first "Writing…" is heard even when writing starts from the empty state. */}
      <p className="sr-only" role="status">
        {writeStatus}
      </p>

      {contacts.length > 1 ? (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-[13px]">
          <label htmlFor="to-contact" className="text-muted">
            To
          </label>
          <select
            id="to-contact"
            value={contactId ?? ""}
            onChange={(e) => changeContact(e.target.value)}
            className="h-8 rounded-md border border-field bg-surface px-2 text-[13px]"
          >
            {contacts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}, {c.title}
              </option>
            ))}
          </select>
          {contact?.email ? <span className="tnum text-muted">{contact.email}</span> : null}
        </div>
      ) : null}
      {misnamed && contact ? (
        <div role="note" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[#f6d9ad] bg-warn-wash px-3 py-2 text-[13px] text-warn">
          <span className="min-w-0 flex-1">
            The greeting is to {misnamed}, but this email goes to {contact.name}. Rewrite it for {firstName(contact.name)}, or edit the
            greeting.
          </span>
          <Button size="sm" variant="secondary" onClick={() => rewrite(contact.id)} disabled={streaming}>
            <RotateCcw className="size-3.5" aria-hidden /> Rewrite for {firstName(contact.name)}
          </Button>
        </div>
      ) : null}

      {!outreach && !streaming ? (
        <div>
          <p className="text-[13px] text-muted">No draft yet.</p>
          <Button className="mt-3" variant="primary" onClick={() => void write()}>
            Write draft
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {confirmRewrite != null ? (
            <div ref={confirmRef} role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[#f6d9ad] bg-warn-wash px-3 py-2 text-[13px] text-warn">
              <span className="min-w-0 flex-1">Your edits to this draft will be replaced by a new one.</span>
              <Button size="sm" variant="secondary" onClick={() => void write(confirmRewrite || undefined)}>
                Replace my edits
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmRewrite(null)}>
                Keep editing
              </Button>
            </div>
          ) : stale && target ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-paper px-3 py-2 text-[13px]">
              <span className="min-w-0 flex-1 text-ink-2">
                Decision-maker found after this draft was written. It still opens with a general greeting.
              </span>
              <Button size="sm" variant="secondary" onClick={() => rewrite(target.id)}>
                <RotateCcw className="size-3.5" aria-hidden /> Rewrite for {firstName(target.name)}
              </Button>
            </div>
          ) : null}
          {contacts.length <= 1 && contact ? (
            <div className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
              <span className="text-[12px] font-medium text-muted">To</span>
              <span className="text-ink">{contact.name}</span>
              {contact.email ? <span className="tnum text-muted">{contact.email}</span> : null}
            </div>
          ) : null}
          <div>
            <label htmlFor="o-subject" className="mb-1 block text-[12px] font-medium text-muted">
              Subject
            </label>
            <input
              id="o-subject"
              name="email-subject"
              autoComplete="off"
              value={streaming ? "" : subject}
              placeholder={streaming ? "Writing…" : ""}
              readOnly={!editable}
              onChange={(e) => {
                setSubject(e.target.value);
                schedule({ subject: e.target.value });
              }}
              onKeyDown={blurOnEscape}
              className={cn(
                "h-10 w-full rounded-lg border border-field bg-surface px-3 text-[14px] font-medium",
                !editable && "bg-paper text-ink-2",
              )}
            />
            <div className={cn("mt-1 text-right text-[12px] tnum", subject.length > 60 ? "text-warn" : "text-muted")}>{subject.length}/60</div>
          </div>

          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <label htmlFor="o-body" className="text-[12px] font-medium text-muted">
                Email
              </label>
              <span className="inline-flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
                <SheetLinkAction
                  body={body}
                  url={sheetUrl}
                  editable={editable && outreach?.status === "draft"}
                  onInsert={(next) => {
                    setBody(next);
                    schedule({ body: next });
                  }}
                />
                {outreach && !streaming ? (
                  <>
                    <OpenEmailMenu to={contact?.email} subject={subject} body={body} />
                  </>
                ) : null}
                <span className={cn("text-[12px] tnum", wordsOk ? "text-muted" : "text-warn")}>
                  {words} words{wordsOk ? "" : `, ${wordsHint}`}
                </span>
                <span className="sr-only" aria-live="polite">
                  {limitNote}
                </span>
              </span>
            </div>
            {streaming ? (
              <div
                aria-busy
                className="min-h-[260px] w-full rounded-lg border border-field bg-surface px-3 py-3 text-[14px] leading-relaxed whitespace-pre-wrap"
              >
                {streamText ? <span className="caret">{streamText}</span> : <span className="caret text-muted">Writing</span>}
              </div>
            ) : (
              <textarea
                id="o-body"
                name="email-body"
                autoComplete="off"
                ref={bodyRef}
                value={body}
                readOnly={!editable}
                onChange={(e) => {
                  setBody(e.target.value);
                  schedule({ body: e.target.value });
                }}
                onKeyDown={blurOnEscape}
                rows={12}
                className={cn(
                  "min-h-[260px] w-full resize-y rounded-lg border border-field bg-surface px-3 py-3 text-[14px] leading-relaxed",
                  !editable && "bg-paper text-ink-2",
                )}
              />
            )}
          </div>

          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <label htmlFor="o-note" className="text-[12px] font-medium text-muted">
                LinkedIn note
              </label>
              <span className="inline-flex items-center gap-x-4">
                <button type="button" className={FIELD_ACTION} onClick={copyNote} disabled={!note || streaming}>
                  <Copy className="size-3.5" aria-hidden /> Copy note
                </button>
                <span className={cn("text-[12px] tnum", signedNote > 300 ? "text-warn" : "text-muted")}>{signedNote}/300</span>
              </span>
            </div>
            <textarea
              id="o-note"
              name="linkedin-note"
              autoComplete="off"
              value={streaming ? "" : note}
              placeholder={streaming ? "Comes with the email…" : ""}
              readOnly={!editable}
              onChange={(e) => {
                setNote(e.target.value);
                schedule({ linkedinNote: e.target.value });
              }}
              onKeyDown={blurOnEscape}
              rows={3}
              className={cn("w-full resize-y rounded-lg border border-field bg-surface px-3 py-2 text-[13px] leading-relaxed", !editable && "bg-paper text-ink-2")}
            />
          </div>

          {outreach && !editable && !streaming && final ? (
            <p className="text-[12px] text-muted">An email that was sent cannot be unsent; send any follow-up from your own mail.</p>
          ) : null}
          {outreach?.delivery && !streaming && (outreach.status !== "draft" || outreach.delivery.status === "sent" || outreach.delivery.status === "unknown") ? (
            <DeliveryCard
              delivery={outreach.delivery}
              onRecord={unconfirmed && session.data?.signedIn ? recordOutcome : undefined}
              recording={save.isPending}
            />
          ) : null}
        </div>
      )}

      {outreach || streaming ? (
        // The actions sit under the fields on the page: no rule or strip, which only made sense as a card's footer.
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {outreach?.status === "draft" ? (
            <>
              <Button variant="good" onClick={() => setStatus("approved")} disabled={streaming} kbd={shortcuts ? "A" : undefined}>
                {emailSends ? <Send className="size-4" aria-hidden /> : <Check className="size-4" aria-hidden strokeWidth={2.75} />}
                {emailSends ? "Approve and send email…" : "Approve"}
              </Button>
              <Button onClick={() => setStatus("skipped")} disabled={streaming} kbd={shortcuts ? "S" : undefined}>
                <CircleSlash className="size-4" aria-hidden /> Skip
              </Button>
            </>
          ) : null}
          {outreach?.status === "approved" ? (
            <>
              {/* After an unconfirmed send, what happened is recorded on the card above instead. */}
              {unconfirmed ? null : (
                <Button variant="primary" onClick={() => setStatus("sent")}>
                  <Send className="size-4" aria-hidden /> Mark as sent
                </Button>
              )}
              <Button onClick={() => setStatus("skipped")} kbd={shortcuts ? "S" : undefined}>
                <CircleSlash className="size-4" aria-hidden /> Skip
              </Button>
            </>
          ) : null}
          {outreach?.status === "sent" && !final ? (
            <Button
              onClick={() => setStatus("approved")}
              data-tip="Undo “Mark as sent”: back to approved"
              aria-description="Undo “Mark as sent”: back to approved"
            >
              <Undo2 className="size-4" aria-hidden /> Mark as not sent
            </Button>
          ) : null}
          {outreach && outreach.status !== "draft" && !final ? (
            <Button variant="ghost" onClick={() => setStatus("draft")}>
              <Pencil className="size-4" aria-hidden /> Edit draft
            </Button>
          ) : null}

          {outreach?.status === "draft" || streaming ? (
            <Button className="ml-auto" variant="ghost" onClick={() => rewrite()} loading={streaming} disabled={streaming}>
              {streaming ? "Writing…" : (
                <>
                  <RotateCcw className="size-4" aria-hidden /> Regenerate
                </>
              )}
            </Button>
          ) : null}
        </div>
      ) : null}
      {outreach?.status === "draft" && emailSends ? (
        <p className="mt-3 flex items-start gap-2 text-[13px] font-medium text-ink" role="note">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
          <span>
            Live sending is on. Approving sends a real email from Daybook to the hotel, if it has an address the hotel
            publishes or one that was verified. You will be asked to confirm first.
          </span>
        </p>
      ) : null}
      {outreach?.status === "draft" && noAddress ? (
        <p className="mt-3 text-[12px] text-muted">No email address is known for this contact. Approving records the draft; it cannot be emailed.</p>
      ) : null}
      <SendConfirmDialog
        confirm={sendConfirm}
        hotel={detail.lead.hotel.name}
        subject={subject}
        body={body}
        misnamed={misnamed && contact ? `The greeting is to ${misnamed}, but the email goes to ${contact.name}.` : undefined}
        onCancel={() => setSendConfirm(null)}
        onSend={() => {
          setSendConfirm(null);
          setStatus("approved", { confirmSend: true });
        }}
      />
    </Block>
  );
});

function SaveIndicator({ state, at, onRetry }: { state: SaveState; at?: string; onRetry: () => void }) {
  if (state === "saving") return <span className="text-[12px] text-muted">Saving…</span>;
  if (state === "dirty") return <span className="text-[12px] text-muted">Unsaved</span>;
  if (state === "error")
    return (
      <button type="button" onClick={onRetry} className="text-[12px] font-medium text-bad underline underline-offset-2">
        Not saved. Retry
      </button>
    );
  if (state === "saved") return <span className="text-[12px] text-good">Saved</span>;
  return at ? <span className="text-[12px] text-muted">Edited {formatWhenNY(at)}</span> : null;
}

/** One sentence on what approving did with the email, for the notice and the card. */
function deliverySummary(d: EmailDelivery): string {
  switch (d.status) {
    case "sent":
      return `Sent to ${d.to}.`;
    case "previewed":
      return d.reason ?? `Preview only: nothing was sent. It would go to ${d.to}.`;
    case "blocked":
    case "failed":
      return `Not sent. ${d.reason ?? ""}`.trim();
    case "unknown":
      return `It may have been sent${d.to ? ` to ${d.to}` : ""}. ${d.reason ?? ""}`.trim();
  }
}

const DELIVERY_TITLE: Record<EmailDelivery["status"], string> = {
  previewed: "Preview: the email approving would send",
  sent: "Sent by Daybook",
  blocked: "Not sent",
  failed: "Not sent",
  unknown: "Not confirmed: check before sending again",
};

/**
 * The last step before a real email leaves. Opened only when the server answered that this approval would send; its
 * message names the recipient and the sending address. Cancel has the focus, so Enter or a stray key sends nothing.
 */
function SendConfirmDialog({
  confirm,
  hotel,
  subject,
  body,
  misnamed,
  onCancel,
  onSend,
}: {
  confirm: { message: string } | null;
  hotel: string;
  subject: string;
  body: string;
  /** Said when the greeting names someone other than the recipient. */
  misnamed?: string;
  onCancel: () => void;
  onSend: () => void;
}) {
  return (
    <Dialog.Root open={confirm !== null} onOpenChange={(open) => (open ? undefined : onCancel())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40 fade-in" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-32px)] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[12px] border-2 border-bad bg-surface p-5 shadow-[0_16px_48px_rgba(12,26,43,0.24)]"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.querySelector<HTMLButtonElement>("[data-cancel]")?.focus();
          }}
        >
          <Dialog.Title className="flex items-center gap-2 font-display text-[19px]">
            <TriangleAlert className="size-5 shrink-0 text-bad" aria-hidden />
            Send a real email to {hotel}?
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-[14px] text-ink">
            {confirm?.message} This is not a preview: the email goes out the moment you confirm, and it cannot be
            unsent or undone.
          </Dialog.Description>
          {misnamed ? <p className="mt-2 text-[14px] font-medium text-warn">{misnamed}</p> : null}
          <div className="mt-3 rounded-[8px] border border-line bg-paper p-3 text-[13px]">
            <div className="font-semibold">{subject}</div>
            <p className="mt-2 max-h-[32dvh] overflow-y-auto whitespace-pre-wrap text-muted">{body}</p>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button data-cancel onClick={onCancel}>
              Cancel, send nothing
            </Button>
            <Button variant="danger" onClick={onSend}>
              <Send className="size-4" aria-hidden /> Send the email now
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The exact email an approval produced (or would have), so what was approved and what goes out can be compared. After
 * a send with no confirmed outcome, `onRecord` lets a signed-in person record what Resend shows.
 */
function DeliveryCard({
  delivery: d,
  onRecord,
  recording,
}: {
  delivery: EmailDelivery;
  onRecord?: (outcome: "sent" | "not_sent") => void;
  recording?: boolean;
}) {
  const rows: [string, string | undefined][] = [
    ["To", d.to],
    ["From", d.from ?? (d.mode === "preview" ? "Set when live sending is switched on" : undefined)],
    ["Reply to", d.replyTo],
    ["Subject", d.subject],
  ];
  return (
    <section
      aria-label="Email on approval"
      className={cn("rounded-lg border px-3 py-3 text-[13px]", d.status === "sent" ? "border-line bg-surface" : "border-line bg-paper")}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className={cn("font-medium", d.status === "blocked" || d.status === "failed" || d.status === "unknown" ? "text-warn" : d.status === "sent" ? "text-good" : "text-ink")}>
          {d.mode === "preview" && (d.status === "blocked" || d.status === "failed") ? "Preview: this email would not be sent" : DELIVERY_TITLE[d.status]}
        </h3>
        <span className="text-[12px] text-muted">{formatWhenNY(d.at)}</span>
      </div>
      <p className="mt-1 text-ink-2">{deliverySummary(d)}</p>
      {onRecord ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-muted">What does Resend show?</span>
          <Button size="sm" variant="secondary" onClick={() => onRecord("sent")} disabled={recording}>
            It was sent
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onRecord("not_sent")} disabled={recording}>
            It was not sent
          </Button>
        </div>
      ) : null}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
        {rows
          .filter((r): r is [string, string] => Boolean(r[1]))
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd className="min-w-0 break-words text-ink-2">{value}</dd>
            </div>
          ))}
      </dl>
      <details className="mt-2">
        <summary className="cursor-pointer text-[12px] text-muted">Show the email as {d.status === "sent" ? "sent" : "built"}</summary>
        <pre className="mt-2 whitespace-pre-wrap rounded-md border border-line bg-surface px-3 py-2 font-sans text-[13px] leading-relaxed text-ink-2">{d.body}</pre>
      </details>
    </section>
  );
}

export type { OutreachDraft };
