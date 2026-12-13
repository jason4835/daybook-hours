/**
 * Lucy's run loop. After a request is planned, the browser calls POST /api/lucy/step again and again while the turn is
 * "working", writing each answer into the cached `LucyState`. One loop at a time:
 * - Stop cancels the loop at once (an answer still in flight is dropped) and posts `stop: true`.
 * - A failed step call ends the loop and leaves `failure` set: the screen offers Continue. A 429 is retried first
 *   (see `runTurn`), and an answer that changes nothing is followed by a pause rather than an immediate call.
 * - Signing in or out (`dropSessionData`) cancels the loop; an answer from the old session is never written.
 * - Unmounting cancels the loop and aborts the request in flight. The server keeps the turn where it is.
 * - A page that loads with the latest turn still "working" (a reload mid-run) does not start on its own: the screen
 *   offers Continue, which calls `run`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { LucyResponse, LucyTurn } from "@shared/lucy";
import { api, ApiError } from "@/api/client";
import { applyLucyResponse, currentSession, isCurrentSession, onSessionChange } from "@/api/hooks";

export type StepFn = (body: { turnId: string; stop?: boolean }, signal?: AbortSignal) => Promise<LucyResponse>;

/** Waits before the next step call when the server's answer changed nothing (another call holds the turn). */
export const UNCHANGED_WAITS_MS = [1500, 3000] as const;
/** Waits after a 429 before trying again, at most `RATE_LIMIT_TRIES` times in a row. */
export const RATE_LIMIT_WAIT_MS = 5000;
export const RATE_LIMIT_TRIES = 3;

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

/** Resolves after `ms`, or at once when `signal` aborts (the loop then sees it is no longer current). */
export const sleep: SleepFn = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

/** What the loop compares between answers: statuses, progress and how many steps have a result. */
export function turnSignature(turn: LucyTurn | undefined): string {
  if (!turn) return "";
  const steps = turn.steps.map((s) => `${s.status}:${s.progress ? `${s.progress.done}/${s.progress.total}` : ""}:${s.result ? 1 : 0}`);
  return `${turn.status}|${steps.join(",")}`;
}

const isRateLimited = (e: unknown) => e instanceof ApiError && e.status === 429;

/**
 * The loop itself, without React: calls `step` until the turn is no longer "working" or `isCurrent()` turns false.
 * Resolves "ended" (the turn finished, stopped or failed on the server), "cancelled" (stopped, unmounted or superseded)
 * or "error" (a step call failed; `onError` got the error).
 *
 * Pacing: while another call holds the turn the server answers at once with nothing changed, so an unchanged answer
 * is followed by a wait (1.5 s, then 3 s while it stays unchanged; any change resets it). A 429 waits 5 s and tries
 * again, up to three times in a row, before it counts as a failure.
 */
export async function runTurn(opts: {
  turnId: string;
  step: StepFn;
  apply: (res: LucyResponse) => void;
  isCurrent: () => boolean;
  onError: (e: unknown) => void;
  signal?: AbortSignal;
  /** Safety valve: a server that never ends a turn cannot keep the browser calling forever. */
  maxCalls?: number;
  /** For tests: a fake clock. */
  sleep?: SleepFn;
}): Promise<"ended" | "cancelled" | "error"> {
  const max = opts.maxCalls ?? 200;
  const wait = opts.sleep ?? sleep;
  let last: string | null = null;
  let unchanged = 0;
  let limited = 0;
  for (let i = 0; i < max; i++) {
    if (!opts.isCurrent()) return "cancelled";
    let res: LucyResponse;
    try {
      res = await opts.step({ turnId: opts.turnId }, opts.signal);
    } catch (e) {
      if (!opts.isCurrent()) return "cancelled";
      if (isRateLimited(e) && limited < RATE_LIMIT_TRIES) {
        limited++;
        await wait(RATE_LIMIT_WAIT_MS, opts.signal);
        continue;
      }
      opts.onError(e);
      return "error";
    }
    limited = 0;
    if (!opts.isCurrent()) return "cancelled";
    opts.apply(res);
    const turn = res.conversation?.turns.find((t) => t.id === opts.turnId);
    if (!turn || turn.status !== "working") return "ended";
    const sig = turnSignature(turn);
    if (sig === last) {
      await wait(UNCHANGED_WAITS_MS[Math.min(unchanged, UNCHANGED_WAITS_MS.length - 1)], opts.signal);
      unchanged++;
    } else {
      unchanged = 0;
    }
    last = sig;
  }
  opts.onError(new Error("Lucy took more steps than expected and was paused."));
  return "error";
}

export interface LucyRun {
  /** A loop is calling the step endpoint. */
  looping: boolean;
  /** A stop request is in flight. */
  stopping: boolean;
  /** The last step call failed, for this turn. Cleared by `run`. */
  failure: { turnId: string; error: unknown } | null;
  run: (turnId: string) => void;
  stop: (turnId: string) => Promise<void>;
  /** Cancel any loop without telling the server (before a new conversation). */
  cancel: () => void;
}

export function useLucyRun(step: StepFn = api.lucyStep, pause: SleepFn = sleep): LucyRun {
  const qc = useQueryClient();
  const [looping, setLooping] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [failure, setFailure] = useState<LucyRun["failure"]>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
      controller.current?.abort();
    };
  }, []);

  const cancel = useCallback(() => {
    generation.current++;
    controller.current?.abort();
    controller.current = null;
    setLooping(false);
  }, []);

  // Sign-in or sign-out: the loop belongs to the old session.
  useEffect(() => onSessionChange(qc, cancel), [qc, cancel]);

  const run = useCallback(
    (turnId: string) => {
      cancel();
      const mine = ++generation.current;
      const session = currentSession(qc);
      const ac = new AbortController();
      controller.current = ac;
      setFailure(null);
      setLooping(true);
      const isCurrent = () => mounted.current && generation.current === mine && isCurrentSession(qc, session);
      void runTurn({
        turnId,
        step,
        sleep: pause,
        signal: ac.signal,
        isCurrent,
        apply: (res) => applyLucyResponse(qc, res, session),
        onError: (error) => setFailure({ turnId, error }),
      }).finally(() => {
        if (isCurrent()) {
          setLooping(false);
          controller.current = null;
        }
      });
    },
    [cancel, qc, step, pause],
  );

  const stop = useCallback(
    async (turnId: string) => {
      cancel();
      const session = currentSession(qc);
      setStopping(true);
      try {
        const res = await step({ turnId, stop: true });
        if (mounted.current && applyLucyResponse(qc, res, session)) setFailure(null);
      } catch (error) {
        if (mounted.current) setFailure({ turnId, error });
      } finally {
        if (mounted.current) setStopping(false);
      }
    },
    [cancel, qc, step],
  );

  return { looping, stopping, failure, run, stop, cancel };
}
