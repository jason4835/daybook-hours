/**
 * Reading one page of a paginated listing, with retries. A page whose fetch fails, answers an error status or has no
 * listing data is tried up to two more times after a short pause. Every try is its own String call, so the Runs page
 * shows each one. Retries skip the cache: a cached page without listing data would only be served back.
 *
 * A try that String could not complete at all (a timeout or a network error, reported as status 0) is not tried again:
 * the String client has already retried it, and each of its attempts can take 45 seconds. No try starts after
 * `deadline`, so a run of slow pages cannot outlast the function's time limit.
 */
import { CREDITS } from "../string/client";
import { StringBudgetError, type StringClient, type StringFetchRequest, type StringFetchResult } from "../types";

/** Pauses before the second and the third try. */
export const PAGE_RETRY_PAUSES_MS = [1_500, 4_000] as const;

export type Pause = (ms: number) => Promise<void>;

const wait: Pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface PageOptions {
  /** Injected by tests so they do not wait. */
  pause?: Pause;
  /** Try again when the answer is OK but `parse` finds nothing. Default true. */
  retryUnreadable?: boolean;
  /** No try (the first included) starts after this time, in ms since the epoch. */
  deadline?: number;
}

export interface PageResult<T> {
  value?: T;
  tries: number;
  /** Trying stopped because the credit budget could not cover another try (or the first). */
  budget?: boolean;
  /** The last answer's destination status (0 when there was none). */
  status: number;
  /** The last answer came back OK but had nothing `parse` could read. */
  unreadable?: boolean;
  /** Not tried again: String could not reach the page (status 0), and the String client already retried it. */
  unreachable?: boolean;
  /** Trying stopped because `deadline` had passed (with `tries` 0, the page was never tried). */
  late?: boolean;
}

export async function readPage<T>(
  string: StringClient,
  req: StringFetchRequest,
  parse: (res: StringFetchResult) => T | undefined,
  opts: PageOptions = {},
): Promise<PageResult<T>> {
  const pause = opts.pause ?? wait;
  let tries = 0;
  let status = 0;
  let unreadable = false;
  const late = () => opts.deadline !== undefined && Date.now() >= opts.deadline;
  for (;;) {
    if (late()) return { tries, status, unreadable, late: true };
    let res: StringFetchResult;
    try {
      res = await string.fetch(tries === 0 ? req : { ...req, fresh: true });
    } catch (err) {
      if (err instanceof StringBudgetError) return { tries, budget: true, status, unreadable };
      throw err;
    }
    tries++;
    status = res.status;
    const value = res.ok ? parse(res) : undefined;
    if (value !== undefined) return { value, tries, status };
    unreadable = res.ok;
    if (unreadable && opts.retryUnreadable === false) return { tries, status, unreadable };
    if (tries > PAGE_RETRY_PAUSES_MS.length) return { tries, status, unreadable };
    // A timeout or network error: the String client already made its own attempts at it.
    if (!res.ok && res.status === 0) return { tries, status, unreachable: true };
    // A failed answer is not cached, so another try always costs credits.
    if (string.budgetRemaining() < CREDITS.fetch) return { tries, budget: true, status, unreadable };
    if (late()) return { tries, status, unreadable, late: true };
    await pause(PAGE_RETRY_PAUSES_MS[tries - 1]);
  }
}

/** The time-limit reason, as the step details word it. */
export const LATE_TEXT = "the time allowed for listing pages ran out";

/**
 * Why a page could not be read, after its name: "failed (404) after 3 tries", "failed (String could not reach it)
 * after 1 try", "was not read (the time allowed for listing pages ran out)".
 */
export function notReadText(read: { tries: number; status: number; unreadable?: boolean; budget?: boolean; late?: boolean }): string {
  if (read.tries === 0 && read.late) return `was not read (${LATE_TEXT})`;
  const what = read.unreadable ? "had no listing data" : `failed (${read.status || "String could not reach it"})`;
  const why = read.budget ? "; the credit budget could not cover another" : read.late ? `; ${LATE_TEXT}` : "";
  return `${what} after ${triesText(read.tries)}${why}`;
}

/** "1 try", "3 tries". */
export function triesText(n: number): string {
  return `${n} ${n === 1 ? "try" : "tries"}`;
}
