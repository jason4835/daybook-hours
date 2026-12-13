/**
 * Lucy: an experimental sales development agent. A person asks for something broad ("find the top 20 prospects in
 * Philadelphia"); Lucy plans it as a short list of steps from Daybook's own tools, runs them one at a time while the
 * screen shows each, and stops at the person's approval: drafts land in the same queue as hand-written ones, and
 * she never sends anything herself. The contract is shared/lucy.ts; the run loop is src/components/lucy/useLucyRun.ts.
 *
 * Layout: one column aligned to the page's left edge (like Runs), at most 880 px wide; turns in order, oldest first,
 * each under a rule; the request field sticky at the bottom (see Composer for how it stays clear of the hosting badge).
 */
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import { SquarePen } from "lucide-react";
import type { LucyState, LucyTurn } from "@shared/lucy";
import { useQueryClient } from "@tanstack/react-query";
import { errorMessage, isCurrentSession, useAskLucy, useLucy, useResetLucy } from "@/api/hooks";
import { Composer, type ComposerHandle } from "@/components/lucy/Composer";
import { Routines } from "@/components/lucy/Routines";
import { stepChanges } from "@/components/lucy/text";
import { PausedLine, Turn, turnDomId, UserMessage } from "@/components/lucy/Turn";
import { useLucyRun } from "@/components/lucy/useLucyRun";
import { Block, BlockHeader, Button, ErrorState, PageHeader, Skeleton, Spinner } from "@/components/ui";
import { cn } from "@/lib/format";

const PENDING_ID = "lucy-pending";

function reduceMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export default function Lucy() {
  const lucy = useLucy();
  const ask = useAskLucy();
  const reset = useResetLucy();
  const runner = useLucyRun();
  const qc = useQueryClient();
  /** Set the moment a request is posted, cleared when it settles: `ask.isPending` flips a render later, too late for a double click. */
  const sending = useRef(false);
  const location = useLocation();
  const composer = useRef<ComposerHandle>(null);
  const [draft, setDraft] = useState<string>(() => (location.state as { lucyDraft?: string } | null)?.lucyDraft ?? "");
  /** The request being planned (POST /api/lucy has not answered yet). */
  const [pending, setPending] = useState<string | null>(null);
  /** The jobs Lucy runs each morning, shown at the end of the thread on request (/jobs). */
  const [showJobs, setShowJobs] = useState(false);

  const state = lucy.data;
  const turns = state?.conversation?.turns ?? [];
  const latest = turns.at(-1);
  const working = latest?.status === "working";
  const busy = ask.isPending || working;

  const send = (text: string) => {
    const message = text.trim();
    if (!message || busy || sending.current) return;
    sending.current = true;
    setPending(message);
    setDraft("");
    ask.mutate(message, {
      onSuccess: (res, _m, session) => {
        // Signed in or out while Lucy was planning: the answer belongs to the old session.
        if (!isCurrentSession(qc, session)) return;
        const turn = res.conversation?.turns.at(-1);
        if (turn?.status === "working") runner.run(turn.id);
      },
      onError: (e) => {
        // The request is put back so nothing typed is lost.
        setDraft((d) => d || message);
        toast.error("Lucy didn’t take that request", { description: errorMessage(e) });
      },
      onSettled: () => {
        sending.current = false;
        setPending(null);
      },
    });
    composer.current?.focus();
  };

  // Once the stopped turn has settled, focus goes back to the request field, as it does after a finished request (the
  // Stop button the person pressed is gone by then).
  const stop = () => {
    if (!latest) return;
    void runner.stop(latest.id).then(() => composer.current?.focus());
  };

  const newConversation = () => {
    runner.cancel();
    reset.mutate(undefined, {
      onSuccess: () => composer.current?.focus(),
      onError: (e) => toast.error("The conversation wasn’t cleared", { description: errorMessage(e) }),
    });
  };

  // From the command palette: "Ask Lucy" brings typed text here to review before sending, and focuses the field. The
  // shell moves focus to the page after this screen's effects run, so focusing waits a tick.
  useEffect(() => {
    const s = location.state as { lucyDraft?: string } | null;
    if (!s || s.lucyDraft === undefined) return;
    if (s.lucyDraft) setDraft(s.lucyDraft);
    const t = window.setTimeout(() => composer.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [location.key, location.state]);

  const announcement = useStepAnnouncements(latest);
  useScrollToNewTurn(latest?.id, pending, runner.looping);

  return (
    // No bottom padding: the request field is the last thing on the page and sits on the bottom edge.
    <div className="mx-auto max-w-[1400px] px-4 pt-6 md:px-8 md:pt-8">
      <div className="mx-auto max-w-[880px]">
        <PageHeader
          title="Lucy"
          actions={
            state?.conversation ? (
              <Button onClick={newConversation} loading={reset.isPending} disabled={ask.isPending}>
                {reset.isPending ? null : <SquarePen className="size-4" aria-hidden />} New conversation
              </Button>
            ) : null
          }
        />

        {lucy.isLoading ? (
          <LucySkeleton />
        ) : lucy.isError || !state ? (
          <div className="border-t border-line-strong pt-5">
            <ErrorState error={lucy.error} onRetry={() => lucy.refetch()} />
          </div>
        ) : (
          <>
            <LucyBody
              state={state}
              pending={pending}
              busy={busy}
              onSend={send}
              showJobs={showJobs}
              paused={
                latest && working && !runner.looping && !runner.stopping ? (
                  <PausedLine
                    error={runner.failure?.turnId === latest.id ? runner.failure.error : null}
                    onContinue={() => runner.run(latest.id)}
                    onStop={stop}
                    stopping={runner.stopping}
                  />
                ) : null
              }
            />
            <Composer
              ref={composer}
              value={draft}
              onChange={setDraft}
              onSend={send}
              onStop={stop}
              working={working}
              sending={ask.isPending}
              stopping={runner.stopping}
              canClear={!!state.conversation}
              hasJobs={state.routines.length > 0}
              onCommand={(name) => (name === "clear" ? newConversation() : name === "jobs" ? setShowJobs((v) => !v) : stop())}
            />
          </>
        )}

        {/* Step changes, briefly: "Step 2, Rank the top 20 hotels in Philadelphia: done." Never the whole log. */}
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {announcement}
        </p>
      </div>
    </div>
  );
}

/** The page's content between the header and the request field. Exported for tests. */
export function LucyBody({
  state,
  pending,
  busy,
  paused,
  showJobs = false,
  onSend,
}: {
  state: LucyState;
  pending: string | null;
  busy: boolean;
  paused?: React.ReactNode;
  showJobs?: boolean;
  onSend: (text: string) => void;
}) {
  const turns = state.conversation?.turns ?? [];
  return (
    <div className="space-y-8">
      {turns.length === 0 && !pending ? <Suggestions state={state} busy={busy} onSend={onSend} /> : null}
      {turns.map((t, i) => (
        <Turn key={t.id} turn={t} latest={i === turns.length - 1} busy={busy} paused={i === turns.length - 1 ? paused : null} onSend={onSend} />
      ))}
      {pending ? <PendingTurn text={pending} /> : null}
      {showJobs ? <Routines routines={state.routines} /> : null}
    </div>
  );
}

function Suggestions({ state, busy, onSend }: { state: LucyState; busy: boolean; onSend: (text: string) => void }) {
  return (
    <Block aria-labelledby="lucy-try-h">
      <BlockHeader id="lucy-try-h" title="Try one of these" />
      {state.suggestions.length ? (
        <ul className="divide-y divide-line">
          {state.suggestions.map((s) => (
            <li key={s.prompt}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onSend(s.prompt)}
                className="-mx-2 block w-[calc(100%+16px)] rounded-md px-2 py-2.5 text-left transition-colors duration-150 outline-offset-[-2px] hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="block text-[14px] text-ink">{s.prompt}</span>
                <span className="mt-0.5 block text-[12px] text-muted">{s.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted">Ask for prospects in a city, the markets worth a look, or drafts for the leads that have none.</p>
      )}
      {!state.capabilities.claude ? (
        <p className="mt-3 text-[12px] text-muted">Plans come from Lucy’s built-in rules here, because Claude is not configured.</p>
      ) : null}
    </Block>
  );
}

function PendingTurn({ text }: { text: string }) {
  return (
    <section id={PENDING_ID} aria-labelledby={`${PENDING_ID}-h`} className="scroll-mt-4 max-lg:scroll-mt-28">
      <UserMessage id={`${PENDING_ID}-h`} text={text} when="now" />
      <p className="mt-5 flex items-center gap-2 text-[13px] text-muted">
        <Spinner label="Planning" /> Lucy is planning the steps…
      </p>
    </section>
  );
}

/** The shape of a conversation while it loads: a request on the right, Lucy's steps and answer, the request field. */
function LucySkeleton() {
  return (
    <div role="status" aria-label="Loading Lucy">
      <div className="flex flex-col items-end">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="mt-2 h-10 w-[min(420px,80%)] rounded-2xl rounded-br-md" />
      </div>
      <Skeleton className="mt-5 h-3.5 w-12" />
      <ol className="mt-4 space-y-4">
        {["w-56", "w-72", "w-48"].map((w) => (
          <li key={w} className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-3">
            <Skeleton className="size-5 rounded-full" />
            <div>
              <Skeleton className={cn("h-4 max-w-full", w)} />
              <Skeleton className="mt-2 h-3 w-40 max-w-full" />
            </div>
          </li>
        ))}
      </ol>
      <Skeleton className="mt-6 h-4 w-full max-w-[72ch]" />
      <Skeleton className="mt-2 h-4 w-3/5" />
      <div className="sticky bottom-0 mt-6 bg-paper pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
        <div className="flex h-[56px] items-center gap-2 rounded-[28px] border border-line-strong bg-surface p-2">
          <Skeleton className="size-[38px] rounded-full" />
          <Skeleton className="h-3.5 w-56" />
          <Skeleton className="ml-auto size-[38px] rounded-full" />
        </div>
      </div>
    </div>
  );
}

/** Polite, brief announcements of the latest turn's step changes. */
function useStepAnnouncements(latest: LucyTurn | undefined): string {
  const prev = useRef<LucyTurn | undefined>(latest);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const changes = stepChanges(prev.current, latest);
    prev.current = latest;
    if (changes.length) setMessage(changes.join(" "));
  }, [latest]);
  return message;
}

/**
 * A new turn (or a request being planned) is brought into view. Step updates never move the page, except to keep the
 * bottom in view for a person who is already at the bottom while a turn runs.
 */
function useScrollToNewTurn(latestId: string | undefined, pending: string | null, looping: boolean) {
  const seen = useRef(latestId);
  const atBottom = useRef(false);

  useEffect(() => {
    const onScroll = () => {
      const doc = document.documentElement;
      atBottom.current = window.innerHeight + window.scrollY >= doc.scrollHeight - 120;
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!pending) return;
    document.getElementById(PENDING_ID)?.scrollIntoView({ block: "start", behavior: reduceMotion() ? "auto" : "smooth" });
  }, [pending]);

  useEffect(() => {
    if (!latestId || latestId === seen.current) return;
    const first = seen.current === undefined;
    seen.current = latestId;
    // The first answer after the page loads is not a new turn.
    if (first && !pending && !looping) return;
    document.getElementById(turnDomId(latestId))?.scrollIntoView({ block: "start", behavior: reduceMotion() ? "auto" : "smooth" });
  }, [latestId, pending, looping]);

  // While steps come in: follow the bottom only for someone already there.
  useEffect(() => {
    if (!looping) return;
    const follow = () => {
      if (atBottom.current) window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "auto" });
    };
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(follow) : null;
    observer?.observe(document.body);
    return () => observer?.disconnect();
  }, [looping]);
}
