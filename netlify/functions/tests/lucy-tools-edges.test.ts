/** Lucy's tools called directly: the guest scan allowance, brushed market hours, lookups that fail, and drafts. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildClock, KEYS, lookupContacts } from "../../../engine";
import type { OutreachDraft } from "../../../shared/types";
import { GUEST_LIVE_SCANS_PER_DAY, guestScanUsageKey, lucyTools } from "../lib/lucy-tools";
import { API_KEYS } from "../lib/keys";
import { NAPPR_WORKSPACE, type Session } from "../lib/session";
import { NOW, smallDataset } from "./builders";
import { testDeps } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../engine")>();
  // The real clock, wrapped so a test can hand the tool a clock with findings.
  return { ...actual, ...(await import("./engine-fake")).fakeEngine, buildClock: vi.fn(actual.buildClock) };
});

afterEach(() => vi.restoreAllMocks());

const member: Session = { workspace: NAPPR_WORKSPACE, signedIn: true, setCookies: [] };
const guest = (): Session => ({ workspace: "g-0123456789abcdef0123456789abcdef", signedIn: false, setCookies: [] });

describe("live scans", () => {
  it("are not counted for a signed-in session", () => {
    expect(lucyTools(testDeps(), member, null).liveScans).toBeUndefined();
  });

  it("are shared by all guests, up to the daily allowance", async () => {
    const deps = testDeps();
    const key = guestScanUsageKey("2026-12-11");
    // A release with nothing reserved gives nothing back.
    await lucyTools(deps, guest(), null).liveScans!.release();
    expect(deps.store.data.get(key)).toBeUndefined();
    for (let i = 0; i < GUEST_LIVE_SCANS_PER_DAY; i++) expect(await lucyTools(deps, guest(), null).liveScans!.reserve()).toBe(true);
    expect(deps.store.data.get(key)).toEqual({ count: GUEST_LIVE_SCANS_PER_DAY });
    expect(await lucyTools(deps, guest(), null).liveScans!.reserve()).toBe(false);
  });
});

describe("marketHours", () => {
  it("leads with a finding for the brushed hours, then the clock's findings that overlap them", async () => {
    const tools = lucyTools(testDeps(), member, null);
    const all = await tools.marketHours();
    const brushed = await tools.marketHours({ fromHour: 10, toHour: 12 });
    expect(brushed.readOn).toBe("2026-12-11");
    expect(brushed.findings[0]).toMatchObject({ zone: "all", fromHour: 10, toHour: 12 });
    // The two test hotels sell 10:00 to 16:00, so both count in that stretch.
    expect(brushed.findings[0].market).toBe(2);
    // A count over hours the reader chose is worded as a stretch and names no single hour.
    expect(brushed.findings[0]).not.toHaveProperty("hour");
    expect(brushed.findings[0].text).toMatch(/^From 10am to noon, 2 New York area hotels sell a day room somewhere\./);
    for (const f of brushed.findings.slice(1)) expect(f.fromHour < 12 && 10 < f.toHour).toBe(true);
    expect(brushed.findings.length - 1).toBeLessThanOrEqual(all.findings.length);
  });
});

describe("marketHours with findings", () => {
  it("keeps only the clock's findings that overlap the brushed hours", async () => {
    const real = buildClock([], "demo");
    const finding = (fromHour: number, toHour: number) => ({ zone: "midtown" as const, zoneLabel: "Midtown", hour: fromHour, fromHour, toHour, market: 5, nappr: 1, text: `${fromHour}-${toHour}` });
    vi.mocked(buildClock).mockReturnValueOnce({ ...real, findings: [finding(7, 9), finding(9, 11), finding(11, 14), finding(14, 18)] });
    const out = await lucyTools(testDeps(), member, null).marketHours({ fromHour: 10, toHour: 12 });
    expect(out.findings.map((f) => f.text).slice(1)).toEqual(["9-11", "11-14"]);
  });
});

describe("lookupDecisionMakers", () => {
  it("says so when the hotel has left the dataset", async () => {
    const out = await lucyTools(testDeps(), member, null).lookupDecisionMakers("gone", () => {});
    expect(out).toEqual({ ok: false, leadId: "gone", reason: "That hotel is no longer in the dataset.", stop: false });
  });

  it("names the top person in full for a member and by first name and initial for a guest", async () => {
    expect(await lucyTools(testDeps(), member, null).lookupDecisionMakers("aliz", () => {})).toMatchObject({ ok: true, top: { name: "Sam Rivera" } });
    expect(await lucyTools(testDeps(), guest(), null).lookupDecisionMakers("aliz", () => {})).toMatchObject({ ok: true, top: { name: "Sam R." } });
  });

  it("reports no top person when the search found nobody", async () => {
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [], answered: 1, asked: 1 });
    const out = await lucyTools(testDeps(), member, null).lookupDecisionMakers("hilton-midtown", () => {});
    expect(out).toMatchObject({ ok: true, found: 0 });
    expect(out).not.toHaveProperty("top");
  });

  it("stops the plan when the guest allowance is spent", async () => {
    const deps = testDeps();
    await deps.store.set(API_KEYS.enrichUsage("2026-12-11"), { count: 999 });
    const out = await lucyTools(deps, guest(), null).lookupDecisionMakers("aliz", () => {});
    expect(out).toMatchObject({ ok: false, stop: true, reason: expect.stringMatching(/used up/) });
  });

  it("logs an unexpected failure by message only and stops", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = testDeps();
    deps.store.set = async () => {
      throw "disk full";
    };
    const out = await lucyTools(deps, member, null).lookupDecisionMakers("aliz", () => {});
    expect(out).toMatchObject({ ok: false, stop: true });
    expect(error).toHaveBeenCalledWith("Lucy lookup failed:", "disk full");
  });

  it("logs an unexpected Error by its message", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = testDeps();
    deps.store.set = async () => {
      throw new Error("disk full");
    };
    await lucyTools(deps, member, null).lookupDecisionMakers("aliz", () => {});
    expect(error).toHaveBeenCalledWith("Lucy lookup failed:", "disk full");
  });

  it("does not log a known refusal", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [], answered: 0, asked: 3 });
    const out = await lucyTools(testDeps(), member, null).lookupDecisionMakers("aliz", () => {});
    expect(out).toMatchObject({ ok: false, stop: true });
    expect(error).not.toHaveBeenCalledWith("Lucy lookup failed:", expect.anything());
  });
});

describe("prepareDrafts", () => {
  it("skips unknown ids, never overwrites a record, and leaves the share link out even for a member", async () => {
    const deps = testDeps();
    await deps.store.set(API_KEYS.sheetLink("aliz"), { token: "tok_aaaaaaaaaaaaaaaaaaaaaaaaaaaaa", createdAt: NOW.toISOString() });
    await deps.store.set(KEYS.outreach(NAPPR_WORKSPACE, "hilton-midtown"), { status: "approved" });
    const out = await lucyTools(deps, member, "https://daybook.example").prepareDrafts(["nope", "hilton-midtown", "aliz"], { max: 5, deadlineMs: 10_000 });
    expect(out).toMatchObject({ consumed: 3, alreadyHad: 1 });
    expect(out.prepared.map((p) => p.leadId)).toEqual(["aliz"]);
    const draft = deps.store.data.get(KEYS.outreach(NAPPR_WORKSPACE, "aliz")) as OutreachDraft;
    expect(draft.body).not.toContain("/d/");
    expect(deps.store.data.get(KEYS.outreach(NAPPR_WORKSPACE, "hilton-midtown"))).toEqual({ status: "approved" });
  });

  it("puts no share link in a guest's draft", async () => {
    const deps = testDeps();
    await deps.store.set(API_KEYS.sheetLink("aliz"), { token: "tok_aaaaaaaaaaaaaaaaaaaaaaaaaaaaa", createdAt: NOW.toISOString() });
    const g = guest();
    await lucyTools(deps, g, "https://daybook.example").prepareDrafts(["aliz"], { max: 5, deadlineMs: 10_000 });
    expect(JSON.stringify(deps.store.data.get(KEYS.outreach(g.workspace, "aliz")))).not.toContain("/d/tok_");
  });

  it("counts a draft written by someone else meanwhile as one the hotel already had", async () => {
    const deps = testDeps();
    deps.store.setIfAbsent = async () => false;
    const out = await lucyTools(deps, member, null).prepareDrafts(["aliz"], { max: 5, deadlineMs: 10_000 });
    expect(out).toMatchObject({ prepared: [], alreadyHad: 1, consumed: 1 });
  });

  it("stops at the batch size", async () => {
    const out = await lucyTools(testDeps(), member, null).prepareDrafts(["aliz", "hilton-midtown"], { max: 1, deadlineMs: 10_000 });
    expect(out).toMatchObject({ consumed: 1 });
    expect(out.prepared).toHaveLength(1);
  });

  it("builds no day sheet for an id that is not a hotel id", async () => {
    const base = smallDataset();
    const odd = { ...base.leads[0], id: "odd id", hotel: { ...base.leads[0].hotel, id: "odd id" } };
    const deps = testDeps({ seed: async () => ({ ...base, leads: [odd], snapshot: { ...base.snapshot, hotels: [odd.hotel] } }) });
    const out = await lucyTools(deps, member, "https://daybook.example").prepareDrafts(["odd id"], { max: 5, deadlineMs: 10_000 });
    expect(out.prepared).toHaveLength(1);
    expect((deps.store.data.get(KEYS.outreach(NAPPR_WORKSPACE, "odd id")) as OutreachDraft).body).not.toContain("/d/");
  });

  it("drafts a lead that is not in the public dataset without a day sheet", async () => {
    const deps = testDeps({ seed: async () => ({ ...smallDataset(), snapshot: { ...smallDataset().snapshot, hotels: [] } }) });
    const out = await lucyTools(deps, member, null).prepareDrafts(["aliz"], { max: 5, deadlineMs: 10_000 });
    expect(out.prepared).toHaveLength(1);
  });
});

describe("pipelineStatus", () => {
  it("counts replies for a member only", async () => {
    const deps = testDeps();
    await deps.store.set(API_KEYS.sheetReplies("aliz"), [{ id: "r1", at: NOW.toISOString() }]);
    expect((await lucyTools(deps, member, null).pipelineStatus()).replies).toBe(1);
    expect((await lucyTools(deps, guest(), null).pipelineStatus()).replies).toBe(0);
  });
});
