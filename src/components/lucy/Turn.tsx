/**
 * One request and what Lucy did with it: the request as typed, her reading of it and who planned it, the work log (the
 * plan's steps in order, each with its status, note, progress, cost and result), her closing note, what she could not
 * do, and follow-ups. A turn sits on the page under a rule, like every section of the app.
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import type { LucyStepRun, LucyStepStatus, LucyTurn } from "@shared/lucy";
import type { StepStatus } from "@shared/types";
import { errorMessage } from "@/api/hooks";
import { StepIcon } from "@/components/RunBits";
import { Badge, Button } from "@/components/ui";
import { cn } from "@/lib/format";
import { elapsedMs, formatDuration, formatWhenNY } from "@/lib/time";
import { StepResult } from "./Results";
import { costText, dropRepeatedSentences, plannedByText, stepStatusText, repeatsNote } from "./text";

/** Lucy's step statuses on the crawl's step icons (the same marks as Runs). */
const ICON_STATUS: Record<LucyStepStatus, StepStatus> = { pending: "pending", running: "running", done: "done", failed: "error", skipped: "skipped" };

export const TURN_STATUS_TEXT: Record<LucyTurn["status"], string> = {
  working: "Working",
  done: "Done",
  failed: "Could not finish",
  stopped: "Stopped",
};

export function turnDomId(id: string) {
  return `lucy-turn-${id}`;
}

/** What the person asked, as a chat bubble on the right with the time above it. */
/**
 * Text that arrives while the page is open reads in as if typed: word by word, each word sweeping in from its left
 * edge. Text already there when the page opened is shown as it is.
 */
function Reveal({ text, live }: { text: string; live: boolean }) {
  if (!live) return <>{text}</>;
  let i = 0;
  return (
    <>
      {text.split(/(\s+)/).map((part, k) =>
        !part.trim() ? (
          part
        ) : (
          <span key={k} className="word-in" style={{ "--i": i++ } as CSSProperties}>
            {part}
          </span>
        ),
      )}
    </>
  );
}

export function UserMessage({ id, text, when }: { id: string; text: string; when: string }) {
  return (
    <div className="flex flex-col items-end">
      <p className="flex gap-2 text-[12px] text-muted tnum">
        <span>You</span>
        <span>{when}</span>
      </p>
      <h2 id={id} className="mt-1 max-w-[85%] rounded-2xl rounded-br-md bg-sky-wash px-4 py-2.5 text-[14px] leading-snug break-words whitespace-pre-line text-ink">
        {text}
      </h2>
    </div>
  );
}

export function Turn({
  turn,
  latest,
  busy,
  paused,
  onSend,
}: {
  turn: LucyTurn;
  /** The newest turn: only its follow-ups are offered. */
  latest: boolean;
  /** A request is being planned or a turn is running: follow-ups wait. */
  busy: boolean;
  /** The line under the work log when this turn is working but no loop is running (a failed call, or a reload). */
  paused?: ReactNode;
  onSend: (text: string) => void;
}) {
  const headingId = `${turnDomId(turn.id)}-h`;
  const done = turn.steps.filter((s) => s.status === "done").length;
  // A turn that was working when it first showed is happening now: its words and results come in as they arrive.
  const [live] = useState(turn.status === "working");
  // Her reading of the request is not shown: it only restates what was asked. A request she could not place has no
  // steps, so that reading (what she can do) is her answer until the closing note comes.
  // A sentence of the closing note that only repeats a step's note, already shown in the work log, is dropped.
  const replyText = turn.reply ? dropRepeatedSentences(turn.reply.text, turn.steps.map((s) => s.note)) : turn.steps.length ? "" : turn.understanding;
  const planner = plannedByText(turn.planner);
  const reply = replyText ? { text: replyText } : null;
  // A limit the closing note already states in full is not listed a second time under it.
  const limits = turn.limits.filter((l) => !repeatsNote(l, reply?.text));
  return (
    <section id={turnDomId(turn.id)} aria-labelledby={headingId} className="scroll-mt-4 max-lg:scroll-mt-28">
      <UserMessage id={headingId} text={turn.user} when={formatWhenNY(turn.at)} />

      <div className="mt-5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[13px] font-semibold text-ink">Lucy</span>
          {planner ? <span className="text-[12px] text-muted">{planner}</span> : null}
          {turn.status !== "working" && turn.status !== "done" ? (
            <Badge boxed tone={turn.status === "failed" ? "bad" : "neutral"}>{TURN_STATUS_TEXT[turn.status]}</Badge>
          ) : null}
        </div>
      </div>

      {turn.steps.length ? (
        <section aria-labelledby={`${headingId}-log`} className="mt-4">
          <h3 id={`${headingId}-log`} className="sr-only">
            Work log, {done} of {turn.steps.length} done
          </h3>
          <ol className="space-y-4">
            {turn.steps.map((s, i) => (
              <StepItem key={s.step.id} run={s} last={i === turn.steps.length - 1} live={live} />
            ))}
          </ol>
          {paused}
        </section>
      ) : (
        paused
      )}

      {reply ? (
        // The answer to the request: the one thing to take away, so it reads first.
        <p className="mt-5 max-w-[72ch] text-[15px] leading-relaxed font-semibold break-words whitespace-pre-line text-ink">
          <Reveal key={reply.text} text={reply.text} live={live} />
        </p>
      ) : null}

      {limits.length ? (
        <div className="mt-4">
          <h3 className="text-[12px] font-medium text-muted">What I can’t do here</h3>
          <ul className="mt-1 max-w-[72ch] list-disc space-y-0.5 pl-5 text-[13px] text-ink-2">
            {limits.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {latest && turn.status !== "working" && turn.followUps.length ? (
        <div className="mt-4">
          <h3 className="sr-only">Follow-ups</h3>
          <ul className="flex flex-wrap gap-2">
            {turn.followUps.slice(0, 3).map((f) => (
              <li key={f} className="min-w-0 max-w-full">
                {/* Not Button: a follow-up may run to two lines, which Button's fixed height and no-wrap do not allow. */}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSend(f)}
                  className="inline-flex min-h-8 max-w-full items-center rounded-lg border border-line-strong bg-surface px-2.5 py-1 text-left text-[13px] font-medium text-ink transition-colors duration-150 hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {f}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function StepItem({ run, last, live }: { run: LucyStepRun; last: boolean; live: boolean }) {
  const cost = costText(run.cost);
  const dur = run.status === "done" || run.status === "failed" ? elapsedMs(run.startedAt, run.endedAt) : undefined;
  return (
    <li className="relative grid grid-cols-[24px_minmax(0,1fr)] gap-x-3">
      {/* The thread between marks; below 640 px a result spans the full width, so the thread stops at its step. */}
      {!last ? <span aria-hidden className={cn("absolute top-6 -bottom-3 left-3 w-px bg-line", run.result && "max-sm:hidden")} /> : null}
      <StepIcon status={ICON_STATUS[run.status]} className="relative z-[1]" />
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h4 className="text-[14px] font-semibold text-ink">{run.step.title}</h4>
          <span
            className={cn(
              "text-[12px] font-medium tnum",
              run.status === "failed" ? "text-bad" : run.status === "running" ? "text-ink" : "text-muted",
            )}
          >
            {stepStatusText(run)}
            {dur != null && dur > 0 ? `, ${formatDuration(dur)}` : ""}
          </span>
        </div>
        {run.note ? (
          <p className={cn("mt-0.5 max-w-[72ch] text-[13px]", run.status === "failed" ? "text-bad" : "text-ink-2")}>
            <Reveal key={run.note} text={run.note} live={live} />
          </p>
        ) : null}
        {cost ? <p className="mt-0.5 text-[12px] text-muted tnum">{cost}</p> : null}
      </div>
      {run.result ? (
        // Below 640 px the result uses the full width (tables need it); from 640 px it lines up with the step's text.
        // A result arriving now shows whole, with a short fade.
        <div className={cn("col-span-2 mt-2.5 min-w-0 sm:col-span-1 sm:col-start-2", live && "fade-in")}>
          <StepResult result={run.result} title={run.step.title} note={run.note} />
        </div>
      ) : null}
    </li>
  );
}

/** The line under a work log whose turn is still working with no loop running: why, and Continue. */
export function PausedLine({ error, onContinue, onStop, stopping }: { error: unknown | null; onContinue: () => void; onStop: () => void; stopping: boolean }) {
  return (
    <div role={error ? "alert" : undefined} className={cn("mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md px-3 py-2 text-[13px]", error ? "bg-bad-wash text-bad" : "bg-hover text-ink-2")}>
      <span className="min-w-0 flex-1">
        {error ? `The last step didn’t come back: ${errorMessage(error)}` : "This request was still running when the page opened. Lucy waits for you to continue it."}
      </span>
      <span className="flex gap-2">
        <Button size="sm" variant="secondary" onClick={onContinue} disabled={stopping}>
          <RotateCw className="size-3.5" aria-hidden /> Continue
        </Button>
        <Button size="sm" variant="ghost" onClick={onStop} loading={stopping}>
          Stop here
        </Button>
      </span>
    </div>
  );
}
