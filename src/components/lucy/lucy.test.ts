import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { LucyConversation, LucyResponse, LucyTurn } from "@shared/lucy";
import { ApiError } from "@/api/client";
import { applyLucyResponse, currentSession, dropSessionData, isCurrentSession, keys, lucyWrites, noteLucySteps, onSessionChange } from "@/api/hooks";
import { SHORTCUT_GROUPS } from "@/components/ShortcutSheet";
import { RESERVED_KEYS } from "@/lib/nav";
import { sampleLucyConversation, sampleLucyFresh, sampleRoutine, sampleWorkingTurn } from "@/dev/samples.lucy";
import { APP_NAV, APP_PHONE_TAB_NAV, APP_PRIMARY_NAV } from "./nav";
import {
  costText,
  dropRepeatedSentences,
  listingHours,
  listingText,
  marketCell,
  marketsCaption,
  repeatsNote,
  replyRepeatsUnderstanding,
  routineLastRunText,
  routineText,
  showCharCount,
  siteCaption,
  sitesReadLine,
  reasonRestatesListings,
  stepChanges,
  stepStatusText,
} from "./text";
import { runTurn, sleep } from "./useLucyRun";

const NB = " ";

describe("Lucy's words", () => {
  it("drops a closing-note sentence that only repeats a step note, and leaves the rest as written", () => {
    const notes = ["Read 3 of 4 city pages; 47 hotels found.", undefined];
    expect(dropRepeatedSentences("The Logan leads. Read 3 of 4 city pages.\nByHours didn’t load.", notes)).toBe("The Logan leads.\nByHours didn’t load.");
    expect(dropRepeatedSentences("Nothing repeats here.\n", notes)).toBe("Nothing repeats here.\n");
    expect(dropRepeatedSentences("Rated 4.6 from 2,140 reviews.", ["6 from 2,140 reviews"])).toBe("Rated 4.6 from 2,140 reviews.");
  });

  it("says how a result's pages were read in one line, saved pages as saved", () => {
    expect(sitesReadLine([{ source: "saved" }, { source: "saved" }], "2026-12-12")).toBe("Read from pages saved Dec 12");
    expect(sitesReadLine([{ source: "live" }], "2026-12-12")).toBe("Read live through String");
    expect(sitesReadLine([{ source: "live" }, { source: "saved" }], "2026-12-12")).toBe("Read live through String and from pages saved Dec 12");
    expect(sitesReadLine([], "2026-12-12")).toBe("");
  });

  it("knows a reason that only restates where a hotel sells", () => {
    expect(reasonRestatesListings("Sells day rooms on 2 sites and not on Nappr")).toBe(true);
    expect(reasonRestatesListings("Sells mornings from 8am on Dayuse")).toBe(true);
    expect(reasonRestatesListings("Rated 4.6 from 2,140 reviews")).toBe(false);
    expect(reasonRestatesListings(undefined)).toBe(false);
  });

  it("says progress as “3 of 5” while a step runs", () => {
    expect(stepStatusText({ status: "running", progress: { done: 3, total: 5 } })).toBe("Running, 3 of 5");
    expect(stepStatusText({ status: "failed" })).toBe("Failed");
    expect(stepStatusText({ status: "pending" })).toBe("Waiting");
  });

  it("says what a step spent in plain words, and nothing when it spent nothing", () => {
    expect(costText({ stringCalls: 2, stringCredits: 6, claudeCalls: 0 })).toBe(`2${NB}String calls, 6${NB}credits`);
    expect(costText({ stringCalls: 0, stringCredits: 0, claudeCalls: 1 })).toBe(`1${NB}Claude call`);
    expect(costText({ stringCalls: 1, stringCredits: 0, claudeCalls: 2 })).toBe(`1${NB}String call, 2${NB}Claude calls`);
    expect(costText({ stringCalls: 0, stringCredits: 0, claudeCalls: 0 })).toBeNull();
  });

  it("says how each site was read", () => {
    expect(siteCaption({ platform: "dayuse", source: "live", hotels: 42 }, "2026-12-12")).toBe(`Dayuse: 42${NB}hotels, read live through String`);
    expect(siteCaption({ platform: "nappr", source: "saved", hotels: 9 }, "2026-12-12")).toBe(`Nappr: 9${NB}hotels, page saved Dec 12`);
  });

  it("describes a standing instruction and its last run", () => {
    expect(routineText(sampleRoutine)).toBe(`Prepare 100${NB}drafts every morning after the crawl`);
    const last = routineLastRunText(sampleRoutine, new Date("2026-12-12T15:00:00Z"));
    expect(last).toMatch(/^Last run today /);
    expect(last).toContain(`100${NB}drafts prepared, 212${NB}leads still without one`);
    expect(routineLastRunText({ lastRun: undefined })).toMatch(/^Not run yet/);
  });

  it("announces only the steps whose status moved, briefly", () => {
    const before = sampleWorkingTurn;
    const after: LucyTurn = {
      ...before,
      steps: before.steps.map((s) => (s.step.id === "s2" ? { ...s, status: "done", progress: undefined } : s.step.id === "s3" ? { ...s, status: "running" } : s)),
    };
    expect(stepChanges(before, after)).toEqual(["Step 2, Look up decision-makers for the 5: done.", "Step 3, Prepare 5 drafts: running."]);
    expect(stepChanges(before, before)).toEqual([]);
    // A different turn is not a change of this one.
    expect(stepChanges(sampleLucyConversation.turns[0], after)).toEqual([]);
    expect(stepChanges(after, { ...after, status: "stopped" })).toEqual(["Lucy stopped."]);
  });

  it("tells a site with no page for the city from a page that could not be read", () => {
    const counts = { dayuse: 12, hotelsbyday: null };
    expect(marketCell(counts, "dayuse")).toBe(12);
    expect(marketCell(counts, "hotelsbyday")).toBe("unread");
    expect(marketCell(counts, "byhours")).toBe("none");
    expect(marketCell({ byhours: undefined }, "byhours")).toBe("none");
  });

  it("writes the markets caption from what the table holds", () => {
    const row = { counts: { dayuse: 12 }, napprPublic: 3, gap: 9, source: "live" as const };
    const base = marketsCaption([row], "2026-12-12");
    expect(base).toBe(
      "Hotels listed on each site’s city page, read Dec 12, live through String. Gap is the biggest competitor count minus Nappr’s.",
    );
    // A dash only when a shown column has no page for a city; "not read" only when a cell is not read.
    const dash = marketsCaption([row, { ...row, counts: { hotelsbyday: 4 } }], "2026-12-12");
    expect(dash).toContain("A dash: no page for that city.");
    expect(dash).not.toContain("Not read");
    const unread = marketsCaption([{ ...row, counts: { dayuse: null, hotelsbyday: 4 } }, { ...row, counts: { dayuse: 5, hotelsbyday: 2 } }], "2026-12-12");
    expect(unread).toContain("“Not read”: the page didn’t load.");
    expect(unread).not.toContain("dash");
    expect(marketsCaption([{ ...row, napprPublic: null, gap: null }], "2026-12-12")).toContain("“Not read”");
    // New York from the daily crawl is named apart from the cities read from one page (#25).
    const ny = { ...row, market: { id: "new-york", name: "New York", state: "NY", crawled: true }, source: "dataset" as const, readOn: "2026-12-12" };
    expect(marketsCaption([ny, { ...row, source: "saved" }], "2026-12-11")).toBe(
      "New York’s counts come from Daybook’s full crawl of Dec 12, as on Today and Leads. The other cities’ counts are what each site’s public city page stated when read once on Dec 11 (from a saved copy). Gap is the largest count on any one competitor site minus Nappr’s.",
    );
    expect(marketsCaption([ny], "2026-12-11")).not.toMatch(/other cities/);
    // A column hidden because no row has a count does not make a dash.
    expect(marketsCaption([{ ...row, counts: { dayuse: 12, byhours: null } }, { ...row, counts: { dayuse: 3 } }], "2026-12-12")).not.toMatch(/dash|Not read/);
  });

  it("writes listing hours only in the app’s style, and “hours not listed” when there are none", () => {
    expect(listingHours("09:00", "21:00")).toBe("9am–9pm");
    expect(listingHours("10:30", "12:00")).toBe("10:30am–noon");
    expect(listingHours("08:00", undefined)).toBe("opens 8am");
    expect(listingHours(undefined, "17:00")).toBe("until 5pm");
    expect(listingHours(undefined, undefined)).toBe("hours not listed");
    expect(listingHours("", "")).toBe("hours not listed");
    // Never the raw text of a value that does not parse.
    expect(listingHours("9-ish", "late")).toBe("hours not listed");
    expect(listingText({ platform: "dayuse", fromPrice: 119, start: "10:00", end: "17:00" })).toBe("Dayuse from $119, 10am–5pm");
    expect(listingText({ platform: "hotelsbyday" })).toBe("HotelsByDay, hours not listed");
    expect(listingText({ platform: "resortpass", fromPrice: 75 })).toBe("ResortPass from $75, hours not listed");
  });

  it("knows when a result’s reason only repeats the step’s note", () => {
    const note = "Routines are kept for signed-in sessions only. Sign in under Settings and ask me again to save one.";
    expect(repeatsNote(note, note)).toBe(true);
    expect(repeatsNote("Routines are kept for signed-in sessions only.", note)).toBe(true);
    expect(repeatsNote("Standing instructions need a signed-in session.", note)).toBe(false);
    expect(repeatsNote(undefined, note)).toBe(false);
    expect(repeatsNote(note, undefined)).toBe(false);
  });

  it("knows when the reply only repeats Lucy’s reading of the request", () => {
    expect(replyRepeatsUnderstanding({ understanding: "I can’t place that. ", reply: { text: "I can’t place that.\n", writtenBy: "rules" } })).toBe(true);
    expect(replyRepeatsUnderstanding({ understanding: "Rank markets.", reply: { text: "Los Angeles leads.", writtenBy: "rules" } })).toBe(false);
    expect(replyRepeatsUnderstanding({ understanding: "Rank markets.", reply: undefined })).toBe(false);
  });

  it("shows the character count only near the limit", () => {
    expect(showCharCount(10, 500)).toBe(false);
    expect(showCharCount(449, 500)).toBe(false);
    expect(showCharCount(450, 500)).toBe(true);
  });
});

describe("what a finished step means for other screens", () => {
  const working: LucyConversation = { id: "c", turns: [sampleWorkingTurn], updatedAt: "" };
  const withDrafts = (status: "running" | "done"): LucyConversation => ({
    ...working,
    turns: [
      {
        ...sampleWorkingTurn,
        steps: sampleWorkingTurn.steps.map((s) =>
          s.step.id === "s3" ? { ...s, status, result: status === "done" ? { kind: "drafts", prepared: 5, alreadyHad: 0, remaining: 10, writtenBy: "template", sample: [] } : undefined } : s,
        ),
      },
    ],
  });

  it("finds steps that just finished with drafts, contacts or a routine, not reads", () => {
    expect(lucyWrites(working, withDrafts("done"))).toEqual(["t5:s3"]);
    expect(lucyWrites(withDrafts("done"), withDrafts("done"))).toEqual([]);
    expect(lucyWrites(working, withDrafts("running"))).toEqual([]);
    // The leads step (a read) finished long ago and is not a write.
    expect(lucyWrites(null, working)).toEqual([]);
  });

  it("invalidates leads, lead details and the summary once per step", () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    noteLucySteps(qc, working, withDrafts("done"));
    const invalidated = spy.mock.calls.map(([f]) => JSON.stringify((f as { queryKey: unknown }).queryKey));
    expect(invalidated).toEqual(expect.arrayContaining([JSON.stringify(keys.leadsAll), JSON.stringify(["lead"]), JSON.stringify(keys.summary)]));
    spy.mockClear();
    noteLucySteps(qc, working, withDrafts("done"));
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("the run loop", () => {
  const answer = (status: LucyTurn["status"]): LucyResponse => ({
    conversation: { id: "c", turns: [{ ...sampleWorkingTurn, status }], updatedAt: "" },
  });

  it("calls the step endpoint while the turn is working, applying each answer", async () => {
    const replies = [answer("working"), answer("working"), answer("done")];
    const step = vi.fn(async () => replies.shift()!);
    const apply = vi.fn();
    const r = await runTurn({ turnId: "t5", step, apply, isCurrent: () => true, onError: () => {} });
    expect(r).toBe("ended");
    expect(step).toHaveBeenCalledTimes(3);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(step).toHaveBeenCalledWith({ turnId: "t5" }, undefined);
  });

  it("stops looping when a step call fails and reports the error", async () => {
    const step = vi.fn().mockResolvedValueOnce(answer("working")).mockRejectedValueOnce(new Error("down"));
    const onError = vi.fn();
    const r = await runTurn({ turnId: "t5", step, apply: () => {}, isCurrent: () => true, onError });
    expect(r).toBe("error");
    expect(step).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "down" }));
  });

  it("drops an answer that arrives after Stop or unmount, and calls no more", async () => {
    let current = true;
    const step = vi.fn(async () => {
      current = false;
      return answer("working");
    });
    const apply = vi.fn();
    const r = await runTurn({ turnId: "t5", step, apply, isCurrent: () => current, onError: () => {} });
    expect(r).toBe("cancelled");
    expect(apply).not.toHaveBeenCalled();
    expect(step).toHaveBeenCalledTimes(1);
  });

  it("gives up after too many calls rather than looping forever", async () => {
    const onError = vi.fn();
    const r = await runTurn({ turnId: "t5", step: async () => answer("working"), apply: () => {}, isCurrent: () => true, onError, maxCalls: 3 });
    expect(r).toBe("error");
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe("the run loop's pacing", () => {
  const withProgress = (done: number, status: LucyTurn["status"] = "working"): LucyResponse => ({
    conversation: {
      id: "c",
      turns: [{ ...sampleWorkingTurn, status, steps: sampleWorkingTurn.steps.map((s) => (s.progress ? { ...s, progress: { ...s.progress, done } } : s)) }],
      updatedAt: "",
    },
  });

  it("waits 1.5 s, then 3 s, while answers change nothing, and resets on a change", async () => {
    const replies = [withProgress(1), withProgress(1), withProgress(1), withProgress(1), withProgress(2), withProgress(2), withProgress(2, "done")];
    const fakeSleep = vi.fn(async (_ms: number) => {});
    const r = await runTurn({ turnId: "t5", step: async () => replies.shift()!, apply: () => {}, isCurrent: () => true, onError: () => {}, sleep: fakeSleep });
    expect(r).toBe("ended");
    expect(fakeSleep.mock.calls.map(([ms]) => ms)).toEqual([1500, 3000, 3000, 1500]);
  });

  it("does not wait while each answer moves the turn on", async () => {
    const replies = [withProgress(1), withProgress(2), withProgress(3), withProgress(3, "done")];
    const fakeSleep = vi.fn(async (_ms: number) => {});
    await runTurn({ turnId: "t5", step: async () => replies.shift()!, apply: () => {}, isCurrent: () => true, onError: () => {}, sleep: fakeSleep });
    expect(fakeSleep).not.toHaveBeenCalled();
  });

  it("waits 5 s after a 429 and tries again, up to three times in a row, then reports it", async () => {
    const limited = new ApiError(429, "rate_limited", "Too many requests.");
    const fakeSleep = vi.fn(async (_ms: number) => {});
    const step = vi.fn().mockRejectedValueOnce(limited).mockRejectedValueOnce(limited).mockResolvedValueOnce(withProgress(1)).mockRejectedValue(limited);
    const onError = vi.fn();
    const r = await runTurn({ turnId: "t5", step, apply: () => {}, isCurrent: () => true, onError, sleep: fakeSleep });
    expect(r).toBe("error");
    // Two 429s, an answer (the count starts again), three 429s waited out, the fourth reported.
    expect(step).toHaveBeenCalledTimes(7);
    expect(fakeSleep.mock.calls.map(([ms]) => ms)).toEqual([5000, 5000, 5000, 5000, 5000]);
    expect(onError).toHaveBeenCalledWith(limited);
  });

  it("calls nothing more when Stop lands during a wait", async () => {
    let current = true;
    const step = vi.fn(async () => withProgress(1));
    const fakeSleep = vi.fn(async () => {
      current = false;
    });
    const r = await runTurn({ turnId: "t5", step, apply: () => {}, isCurrent: () => current, onError: () => {}, sleep: fakeSleep });
    expect(r).toBe("cancelled");
    expect(step).toHaveBeenCalledTimes(2);
  });

  it("the real wait ends at once when the loop is aborted", async () => {
    vi.useFakeTimers();
    try {
      const ac = new AbortController();
      let done = false;
      const p = sleep(3000, ac.signal).then(() => (done = true));
      await vi.advanceTimersByTimeAsync(1000);
      expect(done).toBe(false);
      ac.abort();
      await p;
      expect(done).toBe(true);
      const q = sleep(1500).then(() => (done = false));
      await vi.advanceTimersByTimeAsync(1500);
      await q;
      expect(done).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Lucy answers across sign-in and sign-out", () => {
  const res: LucyResponse = { conversation: { id: "signed-in", turns: [sampleWorkingTurn], updatedAt: "" } };
  const guest = { ...sampleLucyFresh, conversation: null };

  it("drops an answer started before signing out, and applies one started after", () => {
    const qc = new QueryClient();
    const before = currentSession(qc);
    dropSessionData(qc);
    // The guest's own state, refetched under the new session.
    qc.setQueryData(keys.lucy, guest);
    expect(isCurrentSession(qc, before)).toBe(false);
    expect(applyLucyResponse(qc, res, before)).toBe(false);
    expect(qc.getQueryData(keys.lucy)).toEqual(guest);
    const now = currentSession(qc);
    expect(applyLucyResponse(qc, res, now)).toBe(true);
    expect(qc.getQueryData<{ conversation: unknown }>(keys.lucy)?.conversation).toEqual(res.conversation);
  });

  it("tells the run loop the session changed, until it unsubscribes", () => {
    const qc = new QueryClient();
    const fn = vi.fn();
    const off = onSessionChange(qc, fn);
    dropSessionData(qc);
    expect(fn).toHaveBeenCalledOnce();
    off();
    dropSessionData(qc);
    expect(fn).toHaveBeenCalledOnce();
  });
});

describe("Lucy in the navigation", () => {
  it("comes after Runs, in the rail and as the fifth phone tab", () => {
    expect(APP_PRIMARY_NAV.map((n) => n.label)).toEqual(["Today", "Leads", "Radar", "Runs", "Lucy"]);
    expect(APP_PHONE_TAB_NAV).toHaveLength(5);
    expect(APP_NAV.map((n) => n.label)).toEqual(["Today", "Leads", "Radar", "Runs", "Lucy", "Settings", "About"]);
  });

  it("has its own g chord, listed in the shortcut sheet", () => {
    const chordKeys = APP_NAV.map((n) => n.key);
    expect(new Set(chordKeys).size).toBe(chordKeys.length);
    for (const k of RESERVED_KEYS) expect(chordKeys).not.toContain(k);
    const anywhere = SHORTCUT_GROUPS.find((g) => g.title === "Anywhere")!;
    expect(anywhere.items).toContainEqual([["g", "c"], "Go to Lucy"]);
  });
});
