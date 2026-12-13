/** Partnership pipeline and Whop conversion events. Whop is faked at the deps boundary; nothing touches the network. */
import { WhopError } from "@whop/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LeadDetail, PipelineView, SessionInfo } from "../../../shared/api";
import type { OutreachDraft } from "../../../shared/types";
import type { ApiHandler } from "../lib/app";
import { readConfig, readWhopConfig } from "../lib/deps";
import type { Mailer, OutgoingEmail } from "../lib/mail";
import { API_KEYS } from "../lib/keys";
import { changeStage, isForward, needsConfirmation, type PipelineRecord } from "../lib/pipeline";
import { NAPPR_WORKSPACE } from "../lib/session";
import { drainWhop, whopEventId, whopRequest, type Whop, type WhopDelivery } from "../lib/whop";
import { handle as draft } from "../lead-draft";
import { handle as outreach } from "../lead-outreach";
import { handle as pipeline } from "../lead-pipeline";
import { handle as leads } from "../leads";
import { handle as session } from "../session";
import { NOW } from "./builders";
import { jsonInit, MapStore, PASSCODE, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

beforeEach(() => vi.clearAllMocks());

type Deps = ReturnType<typeof testDeps>;
const ID = { id: "aliz" };
const API_KEY = "whop_live_key_SECRET_0001";
const COMPANY = "biz_SECRETCOMPANY42";
const SESSION_SECRET = "test-session-secret";
const UPSTREAM_BODY = "upstream says: token whop_live_key_SECRET_0001 is invalid for Aliz Hotel";
const HOUR = 3_600_000;

/** A live mailer that records what it sends and never touches the network. */
function mailerFor(): Mailer & { sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return {
    mode: "live",
    from: "jared@nappr.example",
    sent,
    async send(email) {
      sent.push(email);
      return { id: "re_123" };
    },
  };
}

/** Deps with a fake Whop and a store clock the test can move. */
function whopDeps(send: Whop["send"] = vi.fn(async () => ({ id: "evt_1" })), overrides: Partial<Deps> = {}) {
  let clock = NOW;
  const deps = testDeps({ now: () => clock, whop: { companyId: COMPANY, maxAttempts: 3, send }, ...overrides });
  return { deps, send: vi.mocked(send), advance: (ms: number) => (clock = new Date(clock.getTime() + ms)) };
}

async function signedIn(deps: Deps) {
  const visitor = new Visitor(deps, "192.0.2.61");
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

const move = (visitor: Visitor, stage: string, expectedStage: string | null, confirmed?: boolean) =>
  visitor.call(pipeline, "/api/leads/aliz/pipeline", jsonInit("POST", { stage, expectedStage, ...(confirmed ? { confirmed } : {}) }), ID);
const detailRes = (visitor: Visitor) => visitor.call(leads as ApiHandler, "/api/leads/aliz", {}, ID);
const detail = async (visitor: Visitor) => (await (await detailRes(visitor)).json()) as LeadDetail;
const outbox = (deps: Deps) =>
  [...deps.store.data.entries()].filter(([k]) => k.startsWith(API_KEYS.whopOutboxPrefix)).map(([, v]) => v as WhopDelivery);
const record = (deps: Deps) => deps.store.data.get(API_KEYS.pipeline(NAPPR_WORKSPACE, "aliz")) as PipelineRecord | undefined;
const sentNames = (send: ReturnType<typeof vi.mocked<Whop["send"]>>) => send.mock.calls.map(([req]) => req.event_name);
const drain = (deps: Deps, budgetMs = 20_000) => drainWhop(deps, { budgetMs });

/** Makes every store call on keys with `prefix` throw, as a Blobs outage would. */
function breakStore(store: MapStore, prefix: string) {
  const fail = (key: string) => {
    if (key.startsWith(prefix)) throw new Error(`blobs unavailable at https://blobs.example/${key}?token=${API_KEY}`);
  };
  for (const name of ["get", "set", "setIfAbsent", "getVersioned", "setIfVersion", "delete"] as const) {
    const original = store[name].bind(store) as (key: string, ...rest: unknown[]) => Promise<unknown>;
    (store as unknown as Record<string, unknown>)[name] = async (key: string, ...rest: unknown[]) => {
      fail(key);
      return original(key, ...rest);
    };
  }
}

/** Nothing secret, no session id and no upstream text in a serialised response. */
async function expectClean(res: Response, visitor?: Visitor) {
  const text = JSON.stringify({ status: res.status, headers: [...res.headers], body: await res.clone().text() });
  for (const secret of [API_KEY, COMPANY, SESSION_SECRET, UPSTREAM_BODY, "upstream says", "blobs.example", "biz_"]) {
    expect(text).not.toContain(secret);
  }
  const sessionCookie = visitor?.cookieHeader().match(/daybook_session=([^;]+)/)?.[1];
  if (sessionCookie) expect(text).not.toContain(sessionCookie);
}

describe("stage rules", () => {
  it("forward is up the funnel; losing, reopening and moving back are not", () => {
    expect(isForward(null, "qualified")).toBe(true);
    expect(isForward("qualified", "meeting_scheduled")).toBe(true);
    expect(isForward("responded", "contacted")).toBe(false);
    expect(isForward("contacted", "closed_lost")).toBe(false);
    expect(isForward("closed_lost", "qualified")).toBe(false);
  });

  it("needs confirmation only past contacted", () => {
    expect(["qualified", "contacted", "closed_lost"].map((s) => needsConfirmation(s as never))).toEqual([false, false, false]);
    expect(["responded", "meeting_scheduled", "partnership_secured"].map((s) => needsConfirmation(s as never))).toEqual([true, true, true]);
  });
});

describe("exactly once per hotel and stage", () => {
  it("moving back and forward again sends each step once", async () => {
    const { deps, send } = whopDeps();
    const nappr = await signedIn(deps);
    expect((await move(nappr, "qualified", null)).status).toBe(200);
    expect((await move(nappr, "contacted", "qualified")).status).toBe(200);
    expect((await move(nappr, "qualified", "contacted")).status).toBe(200); // back
    expect((await move(nappr, "contacted", "qualified")).status).toBe(200); // forward again
    expect((await move(nappr, "closed_lost", "contacted")).status).toBe(200);
    expect((await move(nappr, "contacted", "closed_lost")).status).toBe(200); // reopened
    await drain(deps);
    await drain(deps);
    expect(sentNames(send).sort()).toEqual(["contact", "lead"]);
    expect(outbox(deps)).toHaveLength(2);
    expect(record(deps)?.reported).toEqual(["qualified", "contacted"]);
    // Whop gets the same deterministic id as event_id and as the Idempotency-Key.
    for (const [req, opts] of send.mock.calls) expect(opts.idempotencyKey).toBe(req.event_id);
    expect(send.mock.calls.map(([req]) => req.event_id)).toContain(whopEventId(SESSION_SECRET, "aliz", "contacted"));
  });

  it("two concurrent requests for the same step: one wins, one is told it is stale, one event", async () => {
    const { deps, send } = whopDeps();
    const nappr = await signedIn(deps);
    const statuses = (await Promise.all([move(nappr, "qualified", null), move(nappr, "qualified", null)])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(outbox(deps)).toHaveLength(1);
    expect(record(deps)?.events).toHaveLength(1);
    await Promise.all([drain(deps), drain(deps)]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("an automatic contacted after an email is sent goes through the same path, once", async () => {
    const { deps, send } = whopDeps(undefined, { mailer: mailerFor() });
    const nappr = await signedIn(deps);
    await nappr.call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), ID);
    const put = (body: unknown) => nappr.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", body), ID);
    expect(((await (await put({ status: "approved", confirmSend: true })).json()) as OutreachDraft).status).toBe("sent");
    expect(record(deps)?.stage).toBe("contacted");
    expect(record(deps)?.events[0]).toMatchObject({ by: "email_sent", to: "contacted" });
    // An email Daybook sent cannot be undone, so its "contacted" stands.
    expect((await put({ status: "approved" })).status).toBe(409);
    await drain(deps);
    expect(sentNames(send)).toEqual(["contact"]);
    expect(record(deps)?.events).toHaveLength(1);
  });

  it("undoing Mark as sent takes back the automatic contacted and its queued event; marking again reports it once", async () => {
    const { deps, send } = whopDeps();
    const nappr = await signedIn(deps);
    await nappr.call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), ID);
    const put = async (body: unknown) => (await nappr.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", body), ID)).status;
    expect(await put({ status: "approved" })).toBe(200);
    expect(await put({ status: "sent" })).toBe(200);
    expect(record(deps)).toMatchObject({ stage: "contacted", reported: ["contacted"] });
    // "Not sent yet": the stage goes back, the step leaves the log, and the queued event is dropped, never sent.
    expect(await put({ status: "approved" })).toBe(200);
    expect(record(deps)).toEqual({ stage: null, events: [], reported: [] });
    expect(outbox(deps)).toMatchObject([{ status: "dropped" }]);
    await drain(deps);
    expect(send).not.toHaveBeenCalled();
    // Marked as sent again (it really went out this time): the same event is revived and sent once.
    expect(await put({ status: "sent" })).toBe(200);
    await drain(deps);
    expect(sentNames(send)).toEqual(["contact"]);
    // Once Whop has it, an undo moves the stage back but keeps it reported, so it is never reported twice.
    expect(await put({ status: "draft" })).toBe(200);
    expect(record(deps)).toMatchObject({ stage: null, reported: ["contacted"] });
    expect(await put({ status: "approved" })).toBe(200);
    expect(await put({ status: "sent" })).toBe(200);
    await drain(deps);
    expect(sentNames(send)).toEqual(["contact"]);
  });

  it("an undo leaves a member's own later stage change alone", async () => {
    const { deps } = whopDeps();
    const nappr = await signedIn(deps);
    await nappr.call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), ID);
    const put = (body: unknown) => nappr.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", body), ID);
    await put({ status: "approved" });
    await put({ status: "sent" });
    expect((await move(nappr, "responded", "contacted", true)).status).toBe(200);
    await put({ status: "approved" });
    expect(record(deps)?.stage).toBe("responded");
    expect(record(deps)?.events).toHaveLength(2);
  });

  it("an outbox entry whose stage was never saved is never sent, and is dropped after a day", async () => {
    const { deps, send, advance } = whopDeps();
    const nappr = await signedIn(deps);
    const realSetIfAbsent = deps.store.setIfAbsent.bind(deps.store);
    deps.store.setIfAbsent = async <T,>(key: string, value: T) => {
      if (key.startsWith("pipeline/")) throw new Error("write failed");
      return realSetIfAbsent(key, value);
    };
    const res = await move(nappr, "qualified", null);
    expect(res.status).toBe(503);
    await expectClean(res, nappr);
    expect(outbox(deps)).toMatchObject([{ status: "pending" }]);
    await drain(deps);
    expect(send).not.toHaveBeenCalled();
    advance(25 * HOUR);
    expect((await drain(deps)).dropped).toBe(1);
    expect(send).not.toHaveBeenCalled();
    // Saving the stage later revives the same event, and it is sent then.
    deps.store.setIfAbsent = realSetIfAbsent;
    expect((await move(nappr, "qualified", null)).status).toBe(200);
    await drain(deps);
    expect(sentNames(send)).toEqual(["lead"]);
  });
});

describe("never breaks the request that triggered it", () => {
  it("lead detail still answers when the pipeline store fails", async () => {
    const { deps } = whopDeps();
    const nappr = await signedIn(deps);
    await move(nappr, "qualified", null);
    breakStore(deps.store, "pipeline/");
    const res = await detailRes(nappr);
    expect(res.status).toBe(200);
    const body = (await res.clone().json()) as LeadDetail;
    expect(body.lead.id).toBe("aliz");
    expect(body).not.toHaveProperty("pipeline");
    await expectClean(res, nappr);
  });

  it("lead detail still answers when the Whop outbox fails, with the stage but no Whop state", async () => {
    const { deps } = whopDeps();
    const nappr = await signedIn(deps);
    await move(nappr, "qualified", null);
    breakStore(deps.store, "whop/");
    const res = await detailRes(nappr);
    expect(res.status).toBe(200);
    const body = (await res.clone().json()) as LeadDetail;
    expect(body.pipeline?.stage).toBe("qualified");
    expect(body.pipeline?.events[0]).not.toHaveProperty("whop");
    await expectClean(res, nappr);
  });

  it.each([["pipeline/"], ["whop/"]])("an approval that sent an email still succeeds when %s fails", async (prefix) => {
    const mailer = mailerFor();
    const { deps, send } = whopDeps(undefined, { mailer });
    const nappr = await signedIn(deps);
    await nappr.call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), ID);
    breakStore(deps.store, prefix);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await nappr.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", { status: "approved", confirmSend: true }), ID);
    expect(res.status).toBe(200);
    expect(((await res.clone().json()) as OutreachDraft).status).toBe("sent");
    expect(mailer.sent).toHaveLength(1);
    await expectClean(res, nappr);
    // Logged, with the lead and the error class only: no key, URL or token.
    const logged = error.mock.calls.flat().join(" ");
    expect(logged).toContain("aliz");
    expect(logged).not.toContain(API_KEY);
    expect(logged).not.toContain("blobs.example");
    error.mockRestore();
    expect(send).not.toHaveBeenCalled();
  });

  it("a stage change that cannot be saved is a short 503, nothing queued or sent", async () => {
    const { deps, send } = whopDeps();
    const nappr = await signedIn(deps);
    breakStore(deps.store, "whop/");
    const res = await move(nappr, "qualified", null);
    expect(res.status).toBe(503);
    expect(((await res.clone().json()) as { error: { code: string } }).error.code).toBe("pipeline_unavailable");
    await expectClean(res, nappr);
    expect(record(deps)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("off by default", () => {
  it("without keys: stages work, nothing is queued or sent, and the only trace is whop: false", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    const info = (await (await nappr.call(session, "/api/session")).json()) as SessionInfo;
    expect(info.whop).toBe(false);
    expect((await move(nappr, "qualified", null)).status).toBe(200);
    const res = await move(nappr, "contacted", "qualified");
    const view = (await res.json()) as PipelineView;
    expect(view.stage).toBe("contacted");
    expect(JSON.stringify(view)).not.toMatch(/whop/i);
    expect(JSON.stringify(await detail(nappr))).not.toMatch(/whop/i);
    expect([...deps.store.data.keys()].filter((k) => k.startsWith("whop/"))).toEqual([]);
    expect(record(deps)?.reported).toEqual([]);
    deps.store.reads.length = 0;
    expect(await drain(deps)).toEqual({ delivered: 0, retrying: 0, failed: 0, dropped: 0, pruned: 0, left: 0 });
    expect(deps.store.reads).toEqual([]);
  });

  it("is off without a session secret to key the hash with, and never falls back to the company id", () => {
    const env = { WHOP_API_KEY: API_KEY, WHOP_COMPANY_ID: COMPANY };
    expect(readWhopConfig(env, undefined)).toBeUndefined();
    expect(readWhopConfig({ WHOP_API_KEY: API_KEY }, "s")).toBeUndefined();
    expect(readWhopConfig({ ...env, WHOP_COMPANY_ID: "not-a-biz" }, "s")).toBeUndefined();
    expect(readWhopConfig({ ...env, WHOP_ENVIRONMENT: "sandbox", WHOP_MAX_ATTEMPTS: "4" }, "s")).toEqual({
      apiKey: API_KEY,
      companyId: COMPANY,
      environment: "sandbox",
      maxAttempts: 4,
    });
    expect(readWhopConfig({ ...env, WHOP_MAX_ATTEMPTS: "0" }, "s")?.maxAttempts).toBe(6);
    expect(readConfig(env, false).whop).toBeUndefined();
    expect(readConfig({ ...env, DAYBOOK_SESSION_SECRET: "x" }, false).whop?.companyId).toBe(COMPANY);
  });

  it("a deps with a Whop client but no session secret queues nothing", async () => {
    const { deps, send } = whopDeps();
    deps.config.sessionSecret = undefined;
    await changeStage(deps, "aliz", "qualified", "member", () => true);
    expect(record(deps)?.stage).toBe("qualified");
    expect(outbox(deps)).toEqual([]);
    await drain(deps);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("guests", () => {
  it("cannot change a stage, never see a pipeline, and never trigger an event", async () => {
    const mailer = mailerFor();
    const { deps, send } = whopDeps(undefined, { mailer });
    const guest = new Visitor(deps);
    const res = await move(guest, "qualified", null);
    expect(res.status).toBe(401);
    await expectClean(res);
    const forged = await new Visitor(deps).call(pipeline, "/api/leads/aliz/pipeline", {
      ...jsonInit("POST", { stage: "partnership_secured", expectedStage: null, confirmed: true }),
      headers: { "content-type": "application/json", cookie: "daybook_session=9999999999.forged" },
    }, ID);
    expect(forged.status).toBe(401);
    expect((await detail(guest)).pipeline).toBeUndefined();
    expect(((await (await guest.call(session, "/api/session")).json()) as SessionInfo).whop).toBe(false);
    // A guest approving and marking sent in its own workspace moves nothing.
    await guest.call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), ID);
    await guest.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", { status: "approved" }), ID);
    await guest.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", { status: "sent" }), ID);
    expect([...deps.store.data.keys()].filter((k) => k.startsWith("pipeline/") || k.startsWith("whop/"))).toEqual([]);
    await drain(deps);
    expect(send).not.toHaveBeenCalled();
    // Even with a member's pipeline in place, the guest's detail has none.
    const nappr = await signedIn(deps);
    await move(nappr, "qualified", null);
    expect((await detail(guest)).pipeline).toBeUndefined();
    expect(((await (await nappr.call(session, "/api/session")).json()) as SessionInfo).whop).toBe(true);
  });

  it("stages past contacted need confirmation; a stale view is refused", async () => {
    const { deps } = whopDeps();
    const nappr = await signedIn(deps);
    expect((await move(nappr, "responded", null)).status).toBe(422);
    expect((await move(nappr, "qualified", "contacted")).status).toBe(409);
    expect((await move(nappr, "responded", null, true)).status).toBe(200);
    expect((await move(nappr, "responded", "responded", true)).status).toBe(409);
  });
});

describe("the drain", () => {
  async function queueFour(deps: Deps) {
    const nappr = await signedIn(deps);
    await move(nappr, "qualified", null);
    await move(nappr, "contacted", "qualified");
    await move(nappr, "responded", "contacted", true);
    await move(nappr, "meeting_scheduled", "responded", true);
    return nappr;
  }

  it("respects its deadline and leaves the rest queued for the next drain", async () => {
    let wall = 0;
    const send = vi.fn<Whop["send"]>(async () => {
      wall += 3_000;
      return { id: "evt" };
    });
    const { deps } = whopDeps(send);
    await queueFour(deps);
    const first = await drainWhop(deps, { budgetMs: 10_000, attemptTimeoutMs: 3_000, clock: () => wall });
    expect(first).toMatchObject({ delivered: 2, left: 2 });
    expect(wall).toBeLessThanOrEqual(10_000);
    expect(outbox(deps).filter((d) => d.status === "pending")).toHaveLength(2);
    // Each send gets at most the time that is left.
    for (const [, opts] of send.mock.calls) expect(opts.timeoutMs).toBeLessThanOrEqual(3_000);
    const second = await drainWhop(deps, { budgetMs: 10_000, attemptTimeoutMs: 3_000, clock: () => wall });
    expect(second).toMatchObject({ delivered: 2, left: 0 });
    expect(send.mock.calls.map(([r]) => r.event_name)).toEqual(["lead", "contact", "hotel_responded", "schedule"]);
  });

  it("starts nothing when the budget cannot fit one attempt", async () => {
    const { deps, send } = whopDeps();
    await queueFour(deps);
    expect(await drainWhop(deps, { budgetMs: 2_000, attemptTimeoutMs: 8_000 })).toMatchObject({ delivered: 0, left: 4 });
    expect(send).not.toHaveBeenCalled();
  });

  it("retries a failed send on the next drain, then marks it delivered", async () => {
    const send = vi
      .fn<Whop["send"]>()
      .mockRejectedValueOnce(new WhopError({ message: UPSTREAM_BODY, statusCode: 503, body: { error: { message: UPSTREAM_BODY } } }))
      .mockResolvedValue({ id: "evt" });
    const { deps, advance } = whopDeps(send);
    const nappr = await signedIn(deps);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await move(nappr, "qualified", null);
    expect(await drain(deps)).toMatchObject({ retrying: 1 });
    expect(outbox(deps)[0]).toMatchObject({ status: "pending", attempts: 1, lastError: "server_error", lastStatus: 503 });
    expect(JSON.stringify(outbox(deps))).not.toContain("upstream says");
    expect(error.mock.calls.flat().join(" ")).not.toContain("upstream says");
    error.mockRestore();

    // The member sees "queued" only: no code, status or upstream text.
    const res = await detailRes(nappr);
    expect(((await res.clone().json()) as LeadDetail).pipeline?.events[0].whop).toBe("queued");
    await expectClean(res, nappr);

    expect(await drain(deps)).toMatchObject({ delivered: 0 }); // not due yet
    advance(HOUR);
    expect(await drain(deps)).toMatchObject({ delivered: 1 });
    expect(outbox(deps)[0]).toMatchObject({ status: "delivered", attempts: 2 });
    expect(outbox(deps)[0]).not.toHaveProperty("lastError");
    expect(send).toHaveBeenCalledTimes(2);
    expect(((await detail(nappr)).pipeline?.events[0].whop)).toBe("delivered");
  });

  it("gives up on a refused request or after WHOP_MAX_ATTEMPTS, showing only failed", async () => {
    const refused = new WhopError({ message: UPSTREAM_BODY, statusCode: 400, body: UPSTREAM_BODY });
    const { deps, send, advance } = whopDeps(vi.fn<Whop["send"]>().mockRejectedValue(refused));
    const nappr = await signedIn(deps);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await move(nappr, "qualified", null);
    expect(await drain(deps)).toMatchObject({ failed: 1 });
    advance(24 * HOUR);
    await drain(deps);
    expect(send).toHaveBeenCalledTimes(1);
    const res = await detailRes(nappr);
    expect(((await res.clone().json()) as LeadDetail).pipeline?.events[0].whop).toBe("failed");
    await expectClean(res, nappr);

    // Retryable errors stop at maxAttempts (3 here).
    send.mockReset().mockRejectedValue(new WhopError({ message: "x", statusCode: 429 }));
    await move(nappr, "contacted", "qualified");
    for (let i = 0; i < 6; i++) {
      await drain(deps);
      advance(13 * HOUR);
    }
    expect(send).toHaveBeenCalledTimes(3);
    vi.mocked(console.error).mockRestore();
  });

  it("prunes delivered entries after a week, and a later back-and-forward still sends nothing", async () => {
    const { deps, send, advance } = whopDeps();
    const nappr = await signedIn(deps);
    await move(nappr, "qualified", null);
    await drain(deps);
    advance(8 * 24 * HOUR);
    expect(await drain(deps)).toMatchObject({ pruned: 1 });
    expect(outbox(deps)).toEqual([]);
    await move(nappr, "closed_lost", "qualified");
    await move(nappr, "qualified", "closed_lost");
    await drain(deps);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("request shape", () => {
  it("sends only the company, event name, event id, a fixed source and a keyed hotel hash", async () => {
    const { deps, send } = whopDeps();
    const nappr = await signedIn(deps);
    await move(nappr, "qualified", null);
    await drain(deps);
    const [req] = send.mock.calls[0];
    expect(Object.keys(req).sort()).toEqual(["account_id", "action_source", "event_id", "event_name", "user"]);
    expect(req).toMatchObject({ account_id: COMPANY, event_name: "lead", action_source: "system_generated" });
    expect(Object.keys(req.user ?? {})).toEqual(["external_id"]);
    const text = JSON.stringify(req);
    for (const leak of ["aliz", "Aliz", "Jane", "jane@", SESSION_SECRET, API_KEY]) expect(text).not.toContain(leak);
    // Keyed by the session secret: another secret gives another id.
    const other = whopRequest(COMPANY, "another-secret", { eventId: "e", hotelId: "aliz", stage: "qualified" });
    expect(other.user?.external_id).not.toBe(req.user?.external_id);
  });
});
