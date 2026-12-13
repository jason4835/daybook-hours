/**
 * Share controls for a day sheet: make a public link (passcode only), copy it, replace it, revoke it.
 * Daybook never sends the link: a person copies it into their own email (the page does not say so).
 */
import { useEffect, useId, useRef, useState } from "react";
import { Copy, Link2, X } from "lucide-react";
import { Link } from "react-router-dom";
import type { DaySheetLink } from "@shared/api";
import { errorMessage, useRevokeSheet, useShareSheet } from "@/api/hooks";
import { cn } from "@/lib/format";
import { Button, IconButton } from "../ui";
import { formatMadeOn } from "./sheetText";

export const NOTE_MAX = 600;
/** One line under the controls when the user cannot share. */
export const NEEDS_PASSCODE = "Sign in under Settings to create a link.";
/** NEEDS_PASSCODE with "Sign in under Settings" as a link there, as the demo notice words it. */
function NeedsPasscode({ id }: { id?: string }) {
  return (
    <p id={id} className="text-[12px] text-muted">
      <Link to="/settings#account" className="link">
        Sign in under Settings
      </Link>{" "}
      to create a link.
    </p>
  );
}
/** After this long a pending "Create share link" offers a way out instead of spinning. */
export const SLOW_MS = 12_000;

export interface ShareControlsViewProps {
  canShare: boolean;
  share: DaySheetLink | null;
  onCreate: (note?: string) => void;
  creating?: boolean;
  createError?: unknown;
  onRevoke: () => void;
  revoking?: boolean;
  revokeError?: unknown;
  className?: string;
}

function NoteField({ value, onChange, id, onClose }: { value: string; onChange: (v: string) => void; id: string; onClose?: () => void }) {
  return (
    <div className="open-in">
      <div className="mb-1 flex items-baseline justify-between">
        <label htmlFor={id} className="text-[12px] font-medium text-muted">
          Note shown on the page (optional)
        </label>
        <span className="inline-flex items-center gap-1">
          <span className={cn("text-[12px] tnum", value.length > NOTE_MAX - 40 ? "text-warn" : "text-muted")}>
            {value.length}/{NOTE_MAX}
          </span>
          {onClose ? (
            <IconButton label="Remove the note" size="sm" onClick={onClose}>
              <X className="size-3.5" aria-hidden />
            </IconButton>
          ) : null}
        </span>
      </div>
      <textarea
        id={id}
        value={value}
        maxLength={NOTE_MAX}
        rows={3}
        onChange={(e) => onChange(e.target.value.slice(0, NOTE_MAX))}
        className="w-full resize-y rounded-lg border border-field bg-surface px-3 py-2 text-[13px] leading-relaxed"
      />
    </div>
  );
}

function InlineError({ error, prefix }: { error: unknown; prefix: string }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-[12px] text-bad">
      {prefix} {errorMessage(error)}
    </p>
  );
}

export function ShareControlsView({ canShare, share, onCreate, creating, createError, onRevoke, revoking, revokeError, className }: ShareControlsViewProps) {
  const noteId = useId();
  const [composing, setComposing] = useState(false);
  const [withNote, setWithNote] = useState(false);
  const [note, setNote] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const urlRef = useRef<HTMLInputElement>(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!creating) return;
    const t = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(t);
  }, [creating]);

  const create = () => {
    setSlow(false);
    onCreate(note.trim() || undefined);
    setComposing(false);
    setConfirmRevoke(false);
    setCopied("idle");
  };

  const copy = async () => {
    if (!share) return;
    try {
      await navigator.clipboard.writeText(share.url);
      setCopied("done");
    } catch {
      urlRef.current?.select();
      setCopied("failed");
    }
  };

  /** "Creating the link…", then a way out when it is slow, and a retry when it failed. */
  const pending =
    creating || createError ? (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]" aria-live="polite" data-create-state={creating ? (slow ? "slow" : "pending") : "error"}>
        {creating && !slow ? <span className="text-muted">Creating the link…</span> : null}
        {creating && slow ? <span className="text-ink-2">This is taking longer than usual. The server may be busy.</span> : null}
        {!creating && createError ? (
          <span role="alert" className="text-bad">
            {share ? "The new link was not made." : "The link was not made."} {errorMessage(createError)}
          </span>
        ) : null}
        {(creating && slow) || (!creating && createError) ? (
          <Button size="sm" variant="secondary" onClick={create}>
            Try again
          </Button>
        ) : null}
      </div>
    ) : null;
  const busy = creating && !slow;

  // No link yet.
  if (!share) {
    return (
      <div className={cn("space-y-3", className)} data-share-state={canShare ? "none" : "locked"}>
        {canShare && withNote ? (
          <NoteField
            id={noteId}
            value={note}
            onChange={setNote}
            onClose={() => {
              setWithNote(false);
              setNote("");
            }}
          />
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={create} disabled={!canShare || creating} loading={busy} aria-describedby={canShare ? undefined : `${noteId}-locked`}>
            <Link2 className="size-4" aria-hidden /> Create share link
          </Button>
          {canShare && !withNote ? (
            <Button variant="ghost" size="sm" onClick={() => setWithNote(true)}>
              Add a note
            </Button>
          ) : null}
        </div>
        {canShare ? null : <NeedsPasscode id={`${noteId}-locked`} />}
        {pending}
      </div>
    );
  }

  // A live link.
  return (
    <div className={cn("space-y-3", className)} data-share-state="link">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${noteId}-url`} className="sr-only">
          Public link to the day sheet
        </label>
        <input
          id={`${noteId}-url`}
          ref={urlRef}
          readOnly
          value={share.url}
          onFocus={(e) => e.currentTarget.select()}
          className="h-9 min-w-0 flex-1 basis-[240px] rounded-lg border border-field bg-paper px-3 font-mono text-[12px] text-ink"
        />
        <Button variant="primary" onClick={copy}>
          <Copy className="size-4" aria-hidden /> {copied === "done" ? "Copied" : "Copy"}
        </Button>
      </div>
      <p className="text-[12px] text-muted" aria-live="polite">
        Made {formatMadeOn(share.createdAt)}.{copied === "failed" ? " Your browser did not allow copying; the link is selected, copy it by hand." : null}
      </p>

      {composing ? (
        <div className="open-in space-y-2 rounded-lg border border-line bg-paper p-3">
          <NoteField id={noteId} value={note} onChange={setNote} />
          <p className="text-[12px] text-muted">The current link stops working when the new one is made.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={create} loading={busy} disabled={creating}>
              Make new link
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setComposing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : confirmRevoke ? (
        <div role="alert" className="open-in flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[#f6d9ad] bg-warn-wash px-3 py-2 text-[13px] text-warn">
          <span className="min-w-0 flex-1">Revoke this link? Anyone who opens it will be told it is no longer active.</span>
          <Button size="sm" variant="danger" onClick={() => { onRevoke(); setConfirmRevoke(false); }} loading={revoking}>
            Revoke link
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmRevoke(false)}>
            Keep it
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setComposing(true)} disabled={!canShare || creating} loading={busy}>
            Replace link
          </Button>
          <Button size="sm" variant="ghost" className="text-bad hover:text-bad" onClick={() => setConfirmRevoke(true)} disabled={!canShare} loading={revoking}>
            Revoke
          </Button>
        </div>
      )}
      {canShare ? null : <NeedsPasscode />}
      {pending}
      <InlineError error={revokeError} prefix="The link was not revoked." />
    </div>
  );
}

/** Wired to the API. */
export function ShareControls({ hotelId, canShare, share, className }: { hotelId: string; canShare: boolean; share: DaySheetLink | null; className?: string }) {
  const create = useShareSheet(hotelId);
  const revoke = useRevokeSheet(hotelId);
  return (
    <ShareControlsView
      className={className}
      canShare={canShare}
      share={share}
      onCreate={(note) => {
        revoke.reset();
        create.mutate(note);
      }}
      creating={create.isPending}
      createError={create.error}
      onRevoke={() => {
        create.reset();
        revoke.mutate();
      }}
      revoking={revoke.isPending}
      revokeError={revoke.error}
    />
  );
}
