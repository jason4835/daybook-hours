/**
 * The request field. Enter sends, Shift+Enter makes a new line, and nothing is sent while an input method is still
 * composing (Japanese, Chinese, Korean). The field grows from one line to four, then scrolls. While a turn is working
 * the Send button becomes Stop.
 *
 * Slash commands, as in a chat app: typing "/" at the start opens a menu above the field of what is available right now
 * ("/clear" starts a new conversation, "/stop" stops the work). Arrows move, Enter or Tab runs, Escape closes. The field
 * is a combobox with the menu as its listbox.
 *
 * Where it sits: sticky on the bottom edge of the screen, as wide as the thread above it, centred with it. It is not kept
 * clear of the hosting badge in the bottom-right corner (about 202 by 64 px): on a narrow window the badge can cover the
 * Send button's corner. On short screens (a phone held sideways) it is not sticky and sits at the end of the page.
 */
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, Plus, Square } from "lucide-react";
import { LUCY_LIMITS } from "@shared/lucy";
import { Spinner } from "@/components/ui";
import { cn } from "@/lib/format";
import { showCharCount } from "./text";

/** Line height and vertical padding of the field, in px: one line is 38 px tall, four are 98 px. */
const LINE = 20;
const PAD_Y = 18;
const MAX_LINES = 4;

export type LucyCommand = "clear" | "stop" | "jobs";

const COMMANDS: { name: LucyCommand; hint: string }[] = [
  { name: "clear", hint: "Start a new conversation" },
  { name: "stop", hint: "Stop the work in progress" },
  { name: "jobs", hint: "Show or hide the jobs Lucy runs each morning" },
];

export interface ComposerHandle {
  focus: () => void;
}

export const Composer = forwardRef<
  ComposerHandle,
  {
    value: string;
    onChange: (v: string) => void;
    onSend: (text: string) => void;
    onStop: () => void;
    /** The latest turn is working: the button stops it. */
    working: boolean;
    /** A request is being planned. */
    sending: boolean;
    stopping: boolean;
    /** A slash command was chosen. */
    onCommand?: (name: LucyCommand) => void;
    /** There is a conversation to clear. */
    canClear?: boolean;
    /** Lucy has standing jobs to show. */
    hasJobs?: boolean;
  }
>(function Composer({ value, onChange, onSend, onStop, working, sending, stopping, onCommand, canClear = false, hasJobs = false }, ref) {
  const area = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => area.current?.focus() }), []);

  // The page keeps 96 px of scroll padding at the bottom so focused things stop above the hosting badge. This bar is
  // already placed clear of the badge and sticks at the bottom, so that padding made the browser try to scroll the
  // caret out of the bar's own spot on every keypress, moving the page ~40 px each time. Off while this page is open;
  // typing scrolls to the bottom itself (see onChange).
  useEffect(() => {
    const root = document.documentElement;
    root.style.scrollPaddingBottom = "0px";
    return () => {
      root.style.removeProperty("scroll-padding-bottom");
    };
  }, []);

  // Grow with the text, one to four lines.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    const max = LINE * MAX_LINES + PAD_Y;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
  }, [value]);

  // Slash menu: "/" then letters, nothing else, and only the commands that can run right now.
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const typed = /^\/([a-z]*)$/.exec(value)?.[1];
  const matches =
    typed === undefined || !onCommand
      ? []
      : COMMANDS.filter((c) => c.name.startsWith(typed) && (c.name === "clear" ? canClear && !sending : c.name === "jobs" ? hasJobs : working));
  const menuOpen = matches.length > 0 && dismissed !== value;
  const at = Math.min(active, matches.length - 1);
  const runCommand = (name: LucyCommand) => {
    onChange("");
    setActive(0);
    onCommand?.(name);
  };

  const text = value.trim();
  const canSend = !!text && !working && !sending;

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (working) {
      if (!stopping) onStop();
      return;
    }
    if (!canSend) return;
    onSend(text);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((at + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        runCommand(matches[at].name);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(value);
        return;
      }
    }
    if (e.key !== "Enter" || e.shiftKey) return;
    // An input method is composing: Enter picks the candidate, it does not send. (Safari reports keyCode 229.)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!working) submit();
  };

  const near = showCharCount(value.length, LUCY_LIMITS.messageMax);

  return (
    <div
      className={cn(
        "sticky bottom-0 z-20 mt-6 bg-paper pt-3 pb-[max(16px,env(safe-area-inset-bottom))]",
        "[@media(max-height:480px)]:static",
      )}
    >
      <div className="relative">
        {menuOpen ? (
          <ul
            id="lucy-commands"
            role="listbox"
            aria-label="Commands"
            className="fade-in absolute bottom-full left-0 mb-2 w-full max-w-[360px] rounded-[14px] border border-line-strong bg-surface p-1 shadow-[0_6px_20px_rgba(12,26,43,0.12)]"
          >
            {matches.map((c, i) => (
              <li
                key={c.name}
                id={`lucy-command-${c.name}`}
                role="option"
                aria-selected={i === at}
                // mousedown, not click: the field keeps focus, so the menu does not close before the choice lands.
                onMouseDown={(e) => {
                  e.preventDefault();
                  runCommand(c.name);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn("flex cursor-pointer items-baseline gap-3 rounded-lg px-2.5 py-1.5 text-[13px]", i === at ? "bg-hover" : "")}
              >
                <span className="font-mono font-medium text-ink">/{c.name}</span>
                <span className="text-muted">{c.hint}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          onSubmit={submit}
          className="flex items-end gap-2 rounded-[28px] border border-line-strong bg-surface p-2 shadow-[0_2px_10px_rgba(12,26,43,0.06)] focus-within:border-field focus-within:shadow-[0_0_0_1px_var(--color-field)]"
        >
          {onCommand ? (
            <button
              type="button"
              aria-label="Commands"
              onClick={() => {
                if (!value) onChange("/");
                setDismissed(null);
                area.current?.focus();
              }}
              className="grid size-[38px] shrink-0 place-items-center rounded-full text-ink-2 transition-colors duration-150 hover:bg-hover"
            >
              <Plus className="size-5" aria-hidden />
            </button>
          ) : null}
          <label htmlFor="lucy-request" className="sr-only">
            Request for Lucy
          </label>
          <textarea
            id="lucy-request"
            ref={area}
            rows={1}
            value={value}
            maxLength={LUCY_LIMITS.messageMax}
            onChange={(e) => {
              setActive(0);
              onChange(e.target.value);
              // Typing or deleting takes you to the bottom, where the conversation continues, as in any chat.
              window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "auto" });
            }}
            onKeyDown={onKeyDown}
            role={onCommand ? "combobox" : undefined}
            aria-expanded={onCommand ? menuOpen : undefined}
            aria-controls={menuOpen ? "lucy-commands" : undefined}
            aria-activedescendant={menuOpen ? `lucy-command-${matches[at].name}` : undefined}
            aria-autocomplete={onCommand ? "list" : undefined}
            placeholder="Ask Lucy to find, rank or prepare…"
            aria-describedby={near ? "lucy-count" : undefined}
            enterKeyHint="send"
            className="block min-h-[38px] min-w-0 flex-1 resize-none bg-transparent px-1 py-[9px] text-[14px] leading-5 text-ink placeholder:text-muted outline-none focus-visible:outline-none"
          />
          {working ? (
            <button
              type="submit"
              aria-label="Stop"
              disabled={stopping}
              className="grid size-[38px] shrink-0 place-items-center rounded-full bg-ink text-white transition-colors duration-150 hover:bg-ink-2 disabled:opacity-60"
            >
              {stopping ? <Spinner label="Stopping" className="text-white" /> : <Square className="size-3.5 fill-current" aria-hidden />}
            </button>
          ) : (
            <button
              type="submit"
              aria-label="Send"
              disabled={!canSend}
              className="grid size-[38px] shrink-0 place-items-center rounded-full bg-sky text-white transition-colors duration-150 hover:bg-[#0b6a9e] disabled:bg-line disabled:text-muted"
            >
              {sending ? <Spinner label="Sending" /> : <ArrowUp className="size-4" aria-hidden />}
            </button>
          )}
        </form>
        <div className="mt-1 flex min-h-4 flex-wrap gap-x-3 px-3 text-[11px] text-muted">
          <span className="hidden sm:inline">Enter sends, Shift+Enter for a new line{onCommand ? ", / for commands" : ""}</span>
          {near ? (
            <span id="lucy-count" className={cn("ml-auto tnum", value.length >= LUCY_LIMITS.messageMax && "text-bad")}>
              {value.length} of {LUCY_LIMITS.messageMax} characters
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
});
