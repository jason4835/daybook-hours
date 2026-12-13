/**
 * The follow-ups under a shared day sheet: when the next note is written, the note itself once it is, and how the
 * sequence ended. Daybook writes the notes and never sends them; a person approves one, sends it from their own mail
 * and marks it sent.
 */
import { useState } from "react";
import { Check, Copy, Mail, Send } from "lucide-react";
import { toast } from "sonner";
import type { FollowUpKind, FollowUpsSummary, FollowUpStep, FollowUpUpdate, FollowUpView } from "@shared/api";
import { PIPELINE_STAGE_LABEL } from "@shared/constants";
import { errorMessage, useUpdateFollowUp } from "@/api/hooks";
import { gmailComposeUrl } from "@/lib/format";
import { formatLocalDate, formatTimeNY, nyParts } from "@/lib/time";
import { Button, buttonClass } from "../ui";

export const NOTE_NAME: Record<FollowUpKind, string> = { nudge: "reminder", final: "last note" };

/** Day-scale waits read as a day ("on Dec 16", "today", "tomorrow"); demo waits, which are minutes, as a time. */
export function followUpWhen(iso: string | undefined, demo: boolean, now = new Date()): string {
  if (!iso) return "";
  if (demo) return `at ${formatTimeNY(iso)}`;
  const day = nyParts(new Date(iso)).date;
  const days = Math.round((Date.parse(day) - Date.parse(nyParts(now).date)) / 86_400_000);
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `on ${formatLocalDate(day)}`;
}

/** One line on where the sequence stands. Null while a note waits on the person (the note itself is shown then). */
export function followUpLine(view: FollowUpView, now = new Date()): string | null {
  const when = (iso?: string) => followUpWhen(iso, view.demo, now);
  if (view.status !== "active") {
    switch (view.endedBy) {
      case "reply":
        return `Follow-ups stopped because the hotel replied ${when(view.endedAt)}.`;
      case "link_withdrawn":
        return "Follow-ups stopped because the link was withdrawn.";
      case "link_replaced":
        return "Follow-ups stopped because a new link replaced this one.";
      case "stage":
        return `Follow-ups stopped because the lead moved to ${view.endedStage ? PIPELINE_STAGE_LABEL[view.endedStage] : "a later stage"}.`;
      case "skipped":
        return "Follow-ups ended when a note was skipped.";
      case "last_sent":
        return `Follow-ups finished. The last note was marked sent ${when(view.endedAt)}.`;
      default:
        return "Follow-ups ended.";
    }
  }
  if (view.steps.some((s) => s.state === "draft" || s.state === "approved")) return null;
  const next = view.steps.find((s) => s.state === "waiting" && s.dueAt);
  if (!next) return null;
  const sent = view.steps.find((s) => s.state === "sent");
  const lead = sent ? `Reminder marked sent ${when(sent.sentAt)}. ` : "";
  return `${lead}Next: a ${NOTE_NAME[next.kind]} goes into your approval queue ${when(next.dueAt)}, unless the hotel replies first.`;
}

export interface FollowUpsViewProps {
  view: FollowUpView;
  onUpdate: (update: FollowUpUpdate) => void;
  pending?: boolean;
  now?: Date;
}

function NoteActions({ step, onUpdate, pending }: { step: FollowUpStep; onUpdate: FollowUpsViewProps["onUpdate"]; pending?: boolean }) {
  const [copied, setCopied] = useState(false);
  const text = `${step.subject ?? ""}\n\n${step.body ?? ""}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      toast.error("Copying didn’t work in this browser. Select the text instead.");
    }
  };
  if (step.state === "draft") {
    return (
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" loading={pending} onClick={() => onUpdate({ kind: step.kind, status: "approved" })}>
          <Check className="size-3.5" aria-hidden /> Approve
        </Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => onUpdate({ kind: step.kind, status: "skipped" })}>
          Skip, and stop follow-ups
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      <a className={buttonClass("secondary", "sm")} href={gmailComposeUrl(undefined, step.subject ?? "", step.body ?? "")} target="_blank" rel="noreferrer">
        <Mail className="size-3.5" aria-hidden /> Open in Gmail
      </a>
      <Button size="sm" variant="ghost" onClick={copy}>
        <Copy className="size-3.5" aria-hidden /> {copied ? "Copied" : "Copy text"}
      </Button>
      <Button size="sm" variant="primary" loading={pending} onClick={() => onUpdate({ kind: step.kind, status: "sent" })}>
        <Send className="size-3.5" aria-hidden /> Mark as sent
      </Button>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => onUpdate({ kind: step.kind, status: "draft" })}>
        Withdraw approval
      </Button>
    </div>
  );
}

export function FollowUpsView({ view, onUpdate, pending, now = new Date() }: FollowUpsViewProps) {
  const line = followUpLine(view, now);
  const open = view.status === "active" ? view.steps.find((s) => s.state === "draft" || s.state === "approved") : undefined;
  return (
    <section aria-labelledby="follow-ups-h" className="space-y-2.5">
      <h3 id="follow-ups-h" className="text-[12px] font-semibold text-muted">
        Follow-ups{view.demo ? " (demo timing: minutes instead of days)" : ""}
      </h3>
      {line ? <p className="max-w-[70ch] text-[13px] text-ink-2">{line}</p> : null}
      {open ? (
        <div className="space-y-2.5 rounded-lg border border-line bg-surface px-3 py-2.5">
          <p className="text-[13px] text-ink-2">
            {open.state === "draft"
              ? `No reply since the sheet was shared, so Daybook wrote this ${NOTE_NAME[open.kind]} ${followUpWhen(open.draftedAt, view.demo, now)}. Daybook does not send it.`
              : `Approved. Send it from your own mail, then mark it sent.`}
          </p>
          <div>
            <p className="text-[13px] font-semibold text-ink">{open.subject}</p>
            <p className="mt-1 whitespace-pre-line text-[13px] text-ink">{open.body}</p>
          </div>
          <NoteActions step={open} onUpdate={onUpdate} pending={pending} />
        </div>
      ) : null}
    </section>
  );
}

export function FollowUps({ hotelId, view }: { hotelId: string; view: FollowUpView }) {
  const update = useUpdateFollowUp(hotelId);
  return (
    <FollowUpsView
      view={view}
      pending={update.isPending}
      onUpdate={(u) => update.mutate(u, { onError: (e) => toast.error("The follow-up didn’t change", { description: errorMessage(e) }) })}
    />
  );
}

/** Runs' one line about follow-ups: "2 running, 1 note waiting for approval. Next: a reminder for Aliz on Dec 16." */
export function followUpsSummaryText(s: FollowUpsSummary, now = new Date()): string {
  const running = `${s.active} running`;
  const waiting = s.drafts ? `, ${s.drafts} ${s.drafts === 1 ? "note" : "notes"} waiting for approval` : "";
  const ended = s.stopped ? `, ${s.stopped} stopped by a reply or a change` : "";
  const next = s.next ? ` Next: a ${NOTE_NAME[s.next.kind]} for ${s.next.hotelName} ${followUpWhen(s.next.at, s.demo, now)}.` : "";
  return `${running}${waiting}${ended}.${next}`;
}
