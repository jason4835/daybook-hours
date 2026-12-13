/**
 * "Which hours would you open?" A blank strip the reader taps or drags across (arrow keys and space from the keyboard),
 * the marked hours in words, and one primary action: Send, which posts only the marked hours (and a name or note
 * if the reader adds them) when the reader presses it. Reply by email and Copy as text stay as alternatives.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, Mail, Send } from "lucide-react";
import type { DaySheetReplyRequest } from "@shared/api";
import type { DaySheetReply } from "@shared/types";
import { useReplyToSheet } from "@/api/hooks";
import { DAY_HOURS, formatHour, formatHourRange, hasHour } from "@shared/hours";
import type { HourMask } from "@shared/types";
import { cn } from "@/lib/format";
import { axisTicks } from "@/lib/time";
import { buttonClass } from "../ui";
import { RepliesList } from "./DaySheetCard";
import {
  buildReplyRequest,
  firstNameOf,
  hoursText,
  paintHours,
  PICK_HOURS,
  replyAction,
  REPLY_NAME_MAX,
  REPLY_NOTE_MAX,
  sendErrorText,
  toggleHour,
  type SheetSender,
} from "./sheetText";

export function HourPicker({ value, onChange, label }: { value: HourMask; onChange: (m: HourMask) => void; label: string }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const cellRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const drag = useRef<{ base: HourMask; from: number; on: boolean; pointerId: number } | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);

  /**
   * The hour under the pointer. Below 640 px the day is two rows of nine, so the cell is found by hit-testing; the
   * one-row geometry is the fallback (and what a pointer captured outside any cell falls back to).
   */
  const hourAt = (clientX: number, clientY: number): number => {
    const el = typeof document !== "undefined" && document.elementFromPoint ? document.elementFromPoint(clientX, clientY) : null;
    const cell = el instanceof Element ? el.closest<HTMLElement>("[data-hour]") : null;
    if (cell && trackRef.current?.contains(cell)) return Number(cell.dataset.hour);
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return DAY_HOURS[0]!;
    const i = Math.min(PICK_HOURS - 1, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * PICK_HOURS)));
    return DAY_HOURS[i]!;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const h = hourAt(e.clientX, e.clientY);
    const on = !hasHour(value, h);
    drag.current = { base: value, from: h, on, pointerId: e.pointerId };
    trackRef.current?.setPointerCapture?.(e.pointerId);
    setFocusIdx(h - DAY_HOURS[0]!);
    onChange(paintHours(value, h, h, on));
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    onChange(paintHours(d.base, d.from, hourAt(e.clientX, e.clientY), d.on));
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === e.pointerId) drag.current = null;
  };

  const move = (i: number) => {
    const next = Math.min(PICK_HOURS - 1, Math.max(0, i));
    setFocusIdx(next);
    cellRefs.current[next]?.focus();
  };

  const ticks = axisTicks(3);

  return (
    <div>
      {/* One-row axis (640 px and up). Below that each row labels every third cell itself. */}
      <div aria-hidden className="relative h-5 text-[11px] text-muted tnum max-sm:hidden">
        {ticks.map((t, i) => (
          <span
            key={t.min}
            className="absolute top-0 whitespace-nowrap"
            style={{ left: `${t.pct}%`, transform: i === 0 ? "none" : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)" }}
          >
            {t.label}
          </span>
        ))}
      </div>
      <div
        ref={trackRef}
        role="group"
        aria-label={label}
        className="ds-pick select-none overflow-hidden rounded-lg"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
      >
        {DAY_HOURS.map((h, i) => {
          const on = hasHour(value, h);
          return (
            <button
              key={h}
              ref={(el) => {
                cellRefs.current[i] = el;
              }}
              type="button"
              aria-pressed={on}
              aria-label={formatHourRange({ fromHour: h, toHour: h + 1 })}
              tabIndex={i === focusIdx ? 0 : -1}
              data-hour={h}
              className={cn("ds-pick-cell relative focus-visible:z-10", i % 3 === 0 && i > 0 && "ds-pick-major")}
              onFocus={() => setFocusIdx(i)}
              // Pointer input is handled on the track (it supports dragging); this handles Enter and Space only.
              onClick={(e) => {
                if (e.detail === 0) onChange(toggleHour(value, h));
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                  e.preventDefault();
                  move(i + 1);
                } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                  e.preventDefault();
                  move(i - 1);
                } else if (e.key === "Home") {
                  e.preventDefault();
                  move(0);
                } else if (e.key === "End") {
                  e.preventDefault();
                  move(PICK_HOURS - 1);
                }
              }}
            >
              {i % 3 === 0 ? (
                <span aria-hidden data-cell-label className="ds-pick-label">
                  {formatHour(h)}
                </span>
              ) : null}
              {on ? <Check aria-hidden data-mark className="ds-pick-mark" strokeWidth={3} /> : null}
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-[12px] text-muted">
        Tap or drag across the hours. From the keyboard: arrow keys to move, space to mark. {formatHour(DAY_HOURS[0]!)} to midnight, New York time.
      </p>
    </div>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where the Send action stands. "preview" = shown but disabled (the in-app preview has no link to send through).
 * "demo" = the in-app preview for a guest: the button shows, on this page, the reply the sales team would receive,
 * and nothing is sent or saved.
 */
export type SendState =
  | { kind: "preview" }
  | { kind: "demo" }
  | {
      kind: "live";
      status: "idle" | "sending" | "sent" | "error";
      error?: unknown;
      /** The hours that went out, for the confirmation. */
      sentMask?: HourMask;
      /** Sends the reply; calls `settled` once it has succeeded or failed. */
      onSend: (req: DaySheetReplyRequest, settled?: () => void) => void;
      onReset: () => void;
    };

export const PREVIEW_SEND_NOTE = "Preview: sending works on the shared link.";
export const RECORDS_NOTHING = "Opening this page records nothing. Your hours are sent only when you press Send.";
export const DEMO_BUTTON = "Show what the sales team would receive";
export const DEMO_HINT = "Preview only: nothing is sent or saved, and no hotel is contacted.";
export const DEMO_SHOWN = "Preview only. Nothing was sent or saved, and no hotel was contacted. On a shared link, this reply would appear on the lead for the sales team:";
export const DEMO_RESET = "Reset the preview";
export const DEMO_RECORDS_NOTHING = "This preview records nothing. Only a hotel using a shared link can send hours.";

/** The demo reply, shaped as the lead shows a real one. */
export function demoReply(hotel: string, req: DaySheetReplyRequest, createdAt: string): DaySheetReply {
  return { id: "preview", hotelId: "", hotelName: hotel, hours: req.hours, name: req.name, message: req.message, createdAt };
}

export function ReplyBuilder({
  hotel,
  sender,
  send,
  initialMask = 0,
  initialDetails = false,
}: {
  hotel: string;
  sender?: SheetSender | null;
  send: SendState;
  initialMask?: HourMask;
  initialDetails?: boolean;
}) {
  const ids = useId();
  const [mask, setMask] = useState<HourMask>(initialMask);
  const [details, setDetails] = useState(initialDetails);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const [showText, setShowText] = useState(false);
  const [demoShown, setDemoShown] = useState<DaySheetReply | null>(null);
  const demo = send.kind === "demo";
  const alt = replyAction(hotel, mask, sender);
  const copyAlt = alt.kind === "none" ? null : { label: "Copy as text", text: alt.text };
  const marked = hoursText(mask);
  const first = firstNameOf(sender?.name);
  const live = send.kind === "live" ? send : null;
  const sent = live?.status === "sent" || (demo && !!demoShown);
  const err = live?.status === "error" ? sendErrorText(live.error) : null;
  const sending = live?.status === "sending";
  // The focused control unmounts on send, reset and "Add your name or a note"; these move focus to what replaces it.
  const sentRef = useRef<HTMLDivElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const openedByUser = useRef(false);
  // Set the moment a send starts: `sending` reaches React only on a later render, so two quick presses would both pass it.
  const inFlight = useRef(false);

  useEffect(() => {
    if (sent) sentRef.current?.focus();
  }, [sent]);
  // Backstop for a sender that never calls `settled`: a send that has ended frees the guard.
  useEffect(() => {
    if (live?.status === "sent" || live?.status === "error") inFlight.current = false;
  }, [live?.status]);
  useEffect(() => {
    if (details && openedByUser.current) nameRef.current?.focus();
  }, [details]);

  const set = (m: HourMask) => {
    setMask(m);
    setCopied("idle");
  };
  const doSend = () => {
    if (demo) {
      if (mask) setDemoShown(demoReply(hotel, buildReplyRequest(mask, name, note), new Date().toISOString()));
      return;
    }
    if (sending || inFlight.current) return;
    if (live && mask) {
      inFlight.current = true;
      live.onSend(buildReplyRequest(mask, name, note), () => {
        inFlight.current = false;
      });
    }
  };
  const reset = () => {
    inFlight.current = false;
    if (demo) {
      setDemoShown(null);
      setMask(0);
      setName("");
      setNote("");
      setShowText(false);
      setCopied("idle");
    }
    live?.onReset();
    // The demo reset clears the marks, which disables the button, so focus returns to the strip instead.
    requestAnimationFrame(() => (demo ? rootRef.current?.querySelector<HTMLElement>('[data-hour][tabindex="0"]') : sendRef.current)?.focus());
  };

  return (
    <div ref={rootRef}>
      <HourPicker value={mask} onChange={set} label="Hours you would open, 6am to midnight" />

      <p className="mt-4 text-[15px] text-ink" aria-live="polite">
        {marked ? (
          <>
            <span className="text-muted">You marked </span>
            <span data-marked className="font-semibold tnum">{marked}</span>
          </>
        ) : (
          <span className="text-muted">No hours marked yet.</span>
        )}
        {mask && !sent ? (
          <button type="button" className="relative after:absolute after:-inset-2.5 after:content-[''] ml-3 text-[13px] text-sky-ink hover:underline" onClick={() => set(0)}>
            Clear
          </button>
        ) : null}
      </p>

      {!sent ? (
        details ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" data-details>
            <div>
              <label htmlFor={`${ids}-name`} className="mb-1 block text-[12px] font-medium text-muted">
                Your name (optional)
              </label>
              <input
                ref={nameRef}
                id={`${ids}-name`}
                value={name}
                maxLength={REPLY_NAME_MAX}
                autoComplete="name"
                onChange={(e) => setName(e.target.value.slice(0, REPLY_NAME_MAX))}
                className="h-10 w-full rounded-lg border border-field bg-surface px-3 text-[14px]"
              />
            </div>
            <div>
              <div className="mb-1 flex items-baseline justify-between">
                <label htmlFor={`${ids}-note`} className="text-[12px] font-medium text-muted">
                  Note (optional)
                </label>
                <span className="text-[11px] text-muted tnum">
                  {note.length}/{REPLY_NOTE_MAX}
                </span>
              </div>
              <textarea
                id={`${ids}-note`}
                value={note}
                rows={2}
                maxLength={REPLY_NOTE_MAX}
                onChange={(e) => setNote(e.target.value.slice(0, REPLY_NOTE_MAX))}
                className="w-full resize-y rounded-lg border border-field bg-surface px-3 py-2 text-[14px] leading-relaxed"
              />
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="relative after:absolute after:-inset-2.5 after:content-[''] mt-3 text-[13px] text-sky-ink hover:underline"
            onClick={() => {
              openedByUser.current = true;
              setDetails(true);
            }}
          >
            Add your name or a note
          </button>
        )
      ) : null}

      <div className="mt-5 rounded-lg border border-line bg-paper p-4">
        {demo && demoShown ? (
          <div ref={sentRef} tabIndex={-1} role="status" data-send-state="demo-shown" className="outline-none">
            <p className="text-[13px] text-ink-2">{DEMO_SHOWN}</p>
            <div className="mt-3">
              <RepliesList replies={[demoShown]} />
            </div>
            <button type="button" className="relative after:absolute after:-inset-2.5 after:content-[''] mt-3 text-[13px] text-sky-ink hover:underline" onClick={reset}>
              {DEMO_RESET}
            </button>
          </div>
        ) : sent && live ? (
          <div ref={sentRef} tabIndex={-1} role="status" data-send-state="sent" className="outline-none">
            <p className="text-[15px] text-ink">
              <Check className="mr-1 inline size-4 align-[-2px] text-good" aria-hidden strokeWidth={3} />
              Sent. {first || "They"} now {first ? "has" : "have"}: <span className="font-semibold tnum">{hoursText(live.sentMask ?? mask)}</span>.
            </p>
            <button type="button" className="relative after:absolute after:-inset-2.5 after:content-[''] mt-2 text-[13px] text-sky-ink hover:underline" onClick={reset}>
              Change and send again
            </button>
          </div>
        ) : (
          <div data-send-state={send.kind === "live" ? live?.status : send.kind}>
            {sender?.name ? (
              <p className="text-[13px] text-ink-2">
                This sends the hours you marked to {sender.name}
                {sender.company ? ` at ${sender.company}` : ""}. Nothing else is collected.
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                ref={sendRef}
                type="button"
                data-action="send"
                className={buttonClass("primary", "md", "aria-disabled:cursor-progress aria-disabled:opacity-50")}
                disabled={send.kind === "preview" || !mask}
                aria-disabled={sending || undefined}
                aria-busy={sending || undefined}
                aria-describedby={`${ids}-send-hint`}
                onClick={doSend}
              >
                {demo ? (
                  DEMO_BUTTON
                ) : (
                  <>
                    <Send className="size-4" aria-hidden /> {first ? `Send these hours to ${first}` : "Send these hours"}
                  </>
                )}
              </button>
              {alt.kind === "mailto" ? (
                <a className={buttonClass("ghost", "md")} href={alt.href} data-action="mailto">
                  <Mail className="size-4" aria-hidden /> {alt.label}
                </a>
              ) : null}
              {copyAlt ? (
                <button
                  type="button"
                  data-action="copy"
                  className={buttonClass("ghost", "md")}
                  onClick={async () => {
                    setShowText(true);
                    setCopied((await copyText(copyAlt.text)) ? "done" : "failed");
                  }}
                >
                  <Copy className="size-4" aria-hidden /> {copyAlt.label}
                </button>
              ) : null}
            </div>
            <p id={`${ids}-send-hint`} className="mt-2 text-[12px] text-muted" aria-live="polite">
              {send.kind === "preview"
                ? PREVIEW_SEND_NOTE
                : demo
                  ? mask
                    ? DEMO_HINT
                    : `Mark at least one hour first. ${DEMO_HINT}`
                  : sending
                    ? "Sending…"
                    : !mask
                      ? "Mark at least one hour to send."
                      : null}
            </p>
            {err ? (
              <p role="alert" className="mt-2 flex flex-wrap items-center gap-x-3 text-[13px] text-bad">
                <span>{err.text}</span>
                {err.retry ? (
                  <button type="button" className="relative after:absolute after:-inset-2.5 after:content-[''] font-medium underline underline-offset-2" onClick={doSend}>
                    Try again
                  </button>
                ) : null}
              </p>
            ) : null}
          </div>
        )}
      </div>

      {copyAlt && showText ? (
        <div className="mt-3">
          <pre className="rounded-lg border border-line bg-paper px-3 py-2 font-sans text-[13px] whitespace-pre-wrap text-ink-2">{copyAlt.text}</pre>
          <p className="mt-1 text-[12px] text-muted" aria-live="polite">
            {copied === "done" ? "Copied." : copied === "failed" ? "Your browser did not allow copying. Select the text above and copy it." : null}
          </p>
        </div>
      ) : null}
      <p className="mt-4 text-[12px] text-muted">{demo ? DEMO_RECORDS_NOTHING : RECORDS_NOTHING}</p>
    </div>
  );
}

/** Wired to POST /api/d/:token/reply for the public page. */
export function LiveReplyBuilder({ token, hotel, sender }: { token: string; hotel: string; sender?: SheetSender | null }) {
  const m = useReplyToSheet(token);
  const send: SendState = {
    kind: "live",
    status: m.isPending ? "sending" : m.isSuccess ? "sent" : m.isError ? "error" : "idle",
    error: m.error,
    sentMask: m.variables?.hours,
    onSend: (req, settled) => m.mutate(req, { onSettled: settled }),
    onReset: () => m.reset(),
  };
  return <ReplyBuilder hotel={hotel} sender={sender} send={send} />;
}
