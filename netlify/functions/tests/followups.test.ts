/** Follow-ups after a shared day sheet: written into the approval queue after a wait, never sent, stopped by a reply. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEYS } from "../../../engine";
import { toneProblem } from "../../../engine/outreach/draft";
import type { DaySheetLink, DaySheetResponse, FollowUpView, RunsResponse, Summary } from "../../../shared/api";
import { rangeMask } from "../../../shared/hours";
import type { DaySheetShare, OutreachDraft } from "../../../shared/types";
import type { ApiHandler } from "../lib/app";
import { advance, applyUpdate, FOLLOW_UP_WAIT, newSequence, writeNote, type FollowUpFacts, type FollowUpRecord } from "../lib/followups";
import { API_KEYS } from "../lib/keys";
import { NAPPR_WORKSPACE } from "../lib/session";
import { handle as reply } from "../day-sheet-reply";
import { handle as followUp } from "../follow-up";
import { runFollowUps } from "../followups-cron";
import { handle as runs } from "../runs";
import { handle as session } from "../session";
import { handle as sheet } from "../sheet";
import { handle as share } from "../sheet-share";
import { handle as summary } from "../summary";
import { NOW } from "./builders";
import { jsonInit, PASSCODE, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

beforeEach(() => vi.clearAllMocks());

const DAY = 86_400_000;
const later = (ms: number) => new Date(NOW.getTime() + ms);

/** Deps whose clock the test moves. */
function clocked(overrides: Parameters<typeof testDeps>[0] = {}) {
  let now = NOW;
  const deps = testDeps({ now: () => now, ...overrides });
  return { deps, at: (d: Date) => (now = d) };
}

async function signedIn(deps: ReturnType<typeof testDeps>) {
  const visitor = new Visitor(deps, "192.0.2.60");
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

async function body<T>(visitor: Visitor, handler: ApiHandler, path: string, params: Record<string, string> = {}, init: RequestInit = {}) {
  const res = await visitor.call(handler, path, init, params);
  return { status: res.status, body: (await res.json()) as T };
}

const sheetOf = (v: Visitor) => body<DaySheetResponse>(v, sheet, "/api/sheet/aliz", { hotelId: "aliz" });
const decide = (v: Visitor, update: unknown) =>
  body<FollowUpView>(v, followUp, "/api/sheet/aliz/follow-up", { hotelId: "aliz" }, jsonInit("PUT", update));

describe("follow-up sequence (API)", () => {
  it("a share schedules a reminder three days out; after it, the reminder waits in the approval queue, unsent", async () => {
    const { deps, at } = clocked();
    const nappr = await signedIn(deps);
    const link = (await body<DaySheetLink>(nappr, share, "/api/sheet/aliz/share", { hotelId: "aliz" }, jsonInit("POST", {}))).body;

    const first = (await sheetOf(nappr)).body.followUp!;
    expect(first.status).toBe("active");
    expect(first.steps[0]).toMatchObject({ kind: "nudge", state: "waiting", dueAt: later(3 * DAY).toISOString() });
    expect(first.steps[1]).toEqual({ kind: "final", state: "waiting" });
    expect(first).not.toHaveProperty("token");
    expect(first).not.toHaveProperty("origin");

    at(later(3 * DAY + 60_000));
    await runFollowUps(deps);
    const drafted = (await sheetOf(nappr)).body.followUp!;
    expect(drafted.steps[0]).toMatchObject({ state: "draft" });
    expect(drafted.steps[0].body).toContain(link.url);
    expect(drafted.steps[0].body).toContain("December 11");

    const today = (await body<Summary>(nappr, summary, "/api/summary")).body;
    expect(today.awaitingApproval.find((r) => r.id === "aliz")).toMatchObject({ followUpDraft: "nudge" });
    // Nothing went anywhere: the mailer was never asked.
    expect(deps.store.data.get(KEYS.outreach(NAPPR_WORKSPACE, "aliz"))).toBeUndefined();
  });

  it("approve, mark sent, then the last note after seven more days; sending it ends the sequence", async () => {
    const { deps, at } = clocked();
    let nappr = await signedIn(deps);
    await nappr.call(share, "/api/sheet/aliz/share", jsonInit("POST", {}), { hotelId: "aliz" });
    at(later(3 * DAY));
    expect((await decide(nappr, { kind: "nudge", status: "approved" })).body.steps[0].state).toBe("approved");
    const sentAt = later(4 * DAY);
    at(sentAt);
    const sent = (await decide(nappr, { kind: "nudge", status: "sent" })).body;
    expect(sent.steps[1]).toMatchObject({ state: "waiting", dueAt: new Date(sentAt.getTime() + 7 * DAY).toISOString() });

    at(new Date(sentAt.getTime() + 7 * DAY));
    // Eleven days on, the first session has expired: sign in again.
    nappr = await signedIn(deps);
    const final = (await sheetOf(nappr)).body.followUp!;
    expect(final.steps[1].state).toBe("draft");
    await decide(nappr, { kind: "final", status: "approved" });
    const done = (await decide(nappr, { kind: "final", status: "sent" })).body;
    expect(done).toMatchObject({ status: "done", endedBy: "last_sent" });
  });

  it("a reply from the hotel stops it, and the written note is withdrawn", async () => {
    const { deps, at } = clocked();
    const nappr = await signedIn(deps);
    const link = (await body<DaySheetLink>(nappr, share, "/api/sheet/aliz/share", { hotelId: "aliz" }, jsonInit("POST", {}))).body;
    at(later(3 * DAY));
    await runFollowUps(deps);
    at(later(3 * DAY + 3600_000));
    await new Visitor(deps, "198.51.100.30").call(reply, `/api/d/${link.token}/reply`, jsonInit("POST", { hours: rangeMask(18, 21) }), { token: link.token });
    const view = (await sheetOf(nappr)).body.followUp!;
    expect(view).toMatchObject({ status: "stopped", endedBy: "reply", endedAt: later(3 * DAY + 3600_000).toISOString() });
    expect(view.steps.map((s) => s.state)).toEqual(["cancelled", "cancelled"]);
    expect((await decide(nappr, { kind: "nudge", status: "approved" })).status).toBe(409);
  });

  it("withdrawing the link stops it at once", async () => {
    const { deps } = clocked();
    const nappr = await signedIn(deps);
    await nappr.call(share, "/api/sheet/aliz/share", jsonInit("POST", {}), { hotelId: "aliz" });
    await nappr.call(share, "/api/sheet/aliz/share", { method: "DELETE" }, { hotelId: "aliz" });
    const stored = deps.store.data.get(API_KEYS.followUp("aliz")) as FollowUpRecord;
    expect(stored).toMatchObject({ status: "stopped", endedBy: "link_withdrawn" });
  });

  it("guests see no follow-ups, cannot act on them, and Runs shows them to members only", async () => {
    const { deps } = clocked();
    const nappr = await signedIn(deps);
    await nappr.call(share, "/api/sheet/aliz/share", jsonInit("POST", {}), { hotelId: "aliz" });
    const guest = new Visitor(deps, "203.0.113.9");
    expect((await sheetOf(guest)).body.followUp).toBeUndefined();
    expect((await decide(guest, { kind: "nudge", status: "approved" })).status).toBe(401);
    expect((await body<RunsResponse>(guest, runs, "/api/runs")).body.followUps).toBeUndefined();
    const own = (await body<RunsResponse>(nappr, runs, "/api/runs")).body;
    expect(own.followUps).toMatchObject({ active: 1, drafts: 0, next: { hotelId: "aliz", kind: "nudge", at: later(3 * DAY).toISOString() } });
    expect(own.deploy).toBeNull();
  });

  it("DAYBOOK_FOLLOWUP_DEMO waits minutes instead of days", async () => {
    const { deps } = clocked({ config: { ...testDeps().config, followUpDemo: true } });
    const nappr = await signedIn(deps);
    await nappr.call(share, "/api/sheet/aliz/share", jsonInit("POST", {}), { hotelId: "aliz" });
    const view = (await sheetOf(nappr)).body.followUp!;
    expect(view).toMatchObject({ demo: true, steps: [{ dueAt: later(3 * 60_000).toISOString() }, {}] });
  });
});

describe("advance (pure)", () => {
  const record = () => newSequence({ hotelId: "h", hotelName: "Hotel", token: "t".repeat(32), origin: "https://x.test", now: NOW, demo: false });
  const facts = (extra: Partial<FollowUpFacts> = {}): FollowUpFacts => ({ replies: [], liveToken: "t".repeat(32), stage: "contacted", ...extra });
  const write = () => ({ subject: "s", body: "b" });

  it("does nothing before the wait is over (same object back)", () => {
    const r = record();
    expect(advance(r, facts(), later(2 * DAY), write)).toBe(r);
  });

  it("ignores replies from before the share, stops on one after it", () => {
    expect(advance(record(), facts({ replies: [later(-DAY).toISOString()] }), later(DAY), write).status).toBe("active");
    expect(advance(record(), facts({ replies: [later(DAY).toISOString()] }), later(DAY), write)).toMatchObject({ status: "stopped", endedBy: "reply" });
  });

  it("stops when the link is replaced or the lead moved past Contacted", () => {
    expect(advance(record(), facts({ liveToken: "u".repeat(32) }), later(DAY), write).endedBy).toBe("link_replaced");
    expect(advance(record(), facts({ stage: "meeting_scheduled" }), later(DAY), write)).toMatchObject({ endedBy: "stage", endedStage: "meeting_scheduled" });
  });

  it("an email marked sent after the share restarts the reminder's wait from that email", () => {
    const sent = later(2 * DAY).toISOString();
    const next = advance(record(), facts({ emailSentAt: sent }), later(3 * DAY), write);
    expect(next.steps[0]).toMatchObject({ state: "waiting", dueAt: later((2 + FOLLOW_UP_WAIT.nudge) * DAY).toISOString() });
  });

  it("skipping a note ends the sequence and withdraws the rest", () => {
    const drafted = advance(record(), facts(), later(3 * DAY), write);
    const skipped = applyUpdate(drafted, { kind: "nudge", status: "skipped" }, later(3 * DAY));
    expect(skipped).toMatchObject({ status: "done", endedBy: "skipped" });
    expect(skipped.steps.map((s) => s.state)).toEqual(["skipped", "cancelled"]);
  });

  it("editing an approved note withdraws the approval; a waiting note cannot be approved", () => {
    const drafted = advance(record(), facts(), later(3 * DAY), write);
    const approved = applyUpdate(drafted, { kind: "nudge", status: "approved" }, later(3 * DAY));
    expect(applyUpdate(approved, { kind: "nudge", body: "Changed" }, later(3 * DAY)).steps[0]).toMatchObject({ state: "draft", body: "Changed" });
    expect(() => applyUpdate(drafted, { kind: "final", status: "approved" }, later(3 * DAY))).toThrow(/not written yet/);
  });
});

describe("writeNote", () => {
  const share: DaySheetShare = {
    token: "t".repeat(32),
    hotelId: "aliz",
    createdAt: NOW.toISOString(),
    sender: { name: "Jared Lerner", title: "Founder", company: "Nappr" },
    sheet: {
      hotelId: "aliz",
      name: "Aliz Hotel Times Square",
      zoneLabel: "Midtown",
      capturedOn: "2026-12-11",
      rows: [{ platform: "dayuse", label: "Dayuse", status: "listed", slots: [{ start: "09:00", end: "17:00" }] }],
      soldHours: rangeMask(9, 17),
      unsoldHours: rangeMask(6, 9) | rangeMask(17, 24),
      unsoldRanges: [],
      neighbours: [],
      facts: [],
      checked: [],
    } as unknown as DaySheetShare["sheet"],
  };

  it("passes the outreach tone rules, links the sheet and signs as the sharer", () => {
    for (const kind of ["nudge", "final"] as const) {
      const note = writeNote(kind, share, "https://daybook.test/d/abc");
      expect(toneProblem(`${note.subject}\n${note.body}`), kind).toBeUndefined();
      expect(note.subject.length).toBeLessThanOrEqual(59);
      expect(note.body).toContain("https://daybook.test/d/abc");
      expect(note.body).toContain("Jared Lerner\nFounder, Nappr");
      expect(note.body).not.toMatch(/commission|revenue|demand/i);
    }
  });
});

describe("an outreach email marked sent restarts the wait (API)", () => {
  it("reads the outreach record of the signed-in workspace", async () => {
    const { deps, at } = clocked();
    const nappr = await signedIn(deps);
    await nappr.call(share, "/api/sheet/aliz/share", jsonInit("POST", {}), { hotelId: "aliz" });
    const sentAt = later(DAY).toISOString();
    await deps.store.set<OutreachDraft>(KEYS.outreach(NAPPR_WORKSPACE, "aliz"), {
      hotelId: "aliz", subject: "s", body: "b", linkedinNote: "", status: "sent", generatedBy: "template", createdAt: NOW.toISOString(), sentAt,
    });
    at(later(3 * DAY + 60_000));
    const view = (await sheetOf(nappr)).body.followUp!;
    expect(view.steps[0]).toMatchObject({ state: "waiting", dueAt: later(4 * DAY).toISOString() });
  });
});
