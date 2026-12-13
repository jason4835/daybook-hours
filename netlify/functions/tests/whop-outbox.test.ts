/**
 * The Whop outbox below the pipeline: the real SDK sender (with fetch stubbed, so nothing leaves the machine), the
 * error classification that decides retry or give up, and the races a drain must lose gracefully.
 */
import { WhopError, WhopTimeoutError } from "@whop/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Store } from "../../../engine";
import { API_KEYS } from "../lib/keys";
import { NAPPR_WORKSPACE } from "../lib/session";
import { backoffMs, conditional, drainWhop, enqueueWhop, whopRequest, whopSender, whopStateOf, type Whop, type WhopDelivery } from "../lib/whop";
import { NOW } from "./builders";
import { MapStore, testDeps } from "./fakes";

const COMPANY = "biz_company01";
const HOUR = 3_600_000;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(send: Whop["send"] = vi.fn(async () => ({ id: "evt" })), maxAttempts = 3) {
  let clock = NOW;
  const deps = testDeps({ now: () => clock, whop: { companyId: COMPANY, maxAttempts, send } });
  return { deps, send: vi.mocked(send), advance: (ms: number) => (clock = new Date(clock.getTime() + ms)) };
}

const entry = (over: Partial<WhopDelivery> = {}): WhopDelivery => ({
  eventId: "daybook_e1",
  hotelId: "aliz",
  stage: "qualified",
  createdAt: NOW.toISOString(),
  status: "pending",
  attempts: 0,
  nextAttemptAt: NOW.toISOString(),
  ...over,
});

async function queue(deps: ReturnType<typeof testDeps>, d: WhopDelivery, confirmed = true) {
  await deps.store.set(API_KEYS.whopOutbox(d.eventId), d);
  if (confirmed) await deps.store.set(API_KEYS.pipeline(NAPPR_WORKSPACE, d.hotelId), { reported: [d.stage] });
}
const stored = (deps: ReturnType<typeof testDeps>, id = "daybook_e1") => deps.store.data.get(API_KEYS.whopOutbox(id)) as WhopDelivery;

describe("whopSender", () => {
  it.each([
    ["sandbox", "https://sandbox-api.whop.com/api/v1/events"],
    ["production", "https://api.whop.com/api/v1/events"],
  ] as const)("posts one event to %s with the event id as the idempotency key and no retries of its own", async (environment, url) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "evt_42" }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const whop = whopSender({ apiKey: "whop_test_key", companyId: COMPANY, environment, maxAttempts: 4 });
    expect(whop).toMatchObject({ companyId: COMPANY, maxAttempts: 4 });
    const request = whopRequest(COMPANY, "secret", { eventId: "daybook_abc", hotelId: "aliz", stage: "contacted" });
    expect(await whop.send(request, { idempotencyKey: "daybook_abc", timeoutMs: 2_500 })).toEqual({ id: "evt_42" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(calledUrl)).toBe(url);
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers as HeadersInit);
    expect(headers.get("idempotency-key")).toBe("daybook_abc");
    expect(headers.get("authorization")).toBe("Bearer whop_test_key");
    expect(JSON.parse(String(init.body))).toEqual(request);
  });
});

describe("conditional", () => {
  it("refuses a store without conditional writes, since exactly-once rests on them", () => {
    const plain: Store = { get: async () => null, set: async () => {}, list: async () => [], delete: async () => {} };
    expect(() => conditional(plain)).toThrow(/no conditional writes/);
    const store = new MapStore();
    expect(conditional(store)).toBe(store);
  });
});

describe("enqueueWhop", () => {
  it("leaves a pending or delivered entry alone and revives a dropped one", async () => {
    const { deps } = setup();
    await queue(deps, entry({ status: "delivered", attempts: 1 }), false);
    await enqueueWhop(deps, "aliz", "qualified", "daybook_e1");
    expect(stored(deps)).toMatchObject({ status: "delivered", attempts: 1 });
    await queue(deps, entry({ status: "dropped", attempts: 0, doneAt: NOW.toISOString() }), false);
    await enqueueWhop(deps, "aliz", "qualified", "daybook_e1");
    expect(stored(deps)).toMatchObject({ status: "pending", attempts: 0 });
    expect(stored(deps).doneAt).toBeUndefined();
  });
});

describe("whopStateOf", () => {
  it.each([
    [undefined, undefined],
    ["pending", "queued"],
    ["delivered", "delivered"],
    ["failed", "failed"],
    ["dropped", "failed"],
  ] as const)("an entry %s reads as %s", async (status, state) => {
    const { deps } = setup();
    if (status) await queue(deps, entry({ status }), false);
    expect(await whopStateOf(deps, "daybook_e1")).toBe(state);
  });
});

describe("drainWhop", () => {
  it("does nothing without Whop or without a session secret", async () => {
    const { deps, send } = setup();
    await queue(deps, entry());
    const none = { delivered: 0, retrying: 0, failed: 0, dropped: 0, pruned: 0, left: 0 };
    expect(await drainWhop({ ...deps, whop: null }, { budgetMs: 20_000 })).toEqual(none);
    expect(await drainWhop({ ...deps, config: { ...deps.config, sessionSecret: undefined } }, { budgetMs: 20_000 })).toEqual(none);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["a timeout from the SDK", new WhopTimeoutError("timed out"), "timeout", undefined, "retrying"],
    ["an SDK error without a status (network)", new WhopError({ message: "socket" }), "network", undefined, "retrying"],
    ["401", new WhopError({ message: "no", statusCode: 401 }), "unauthorized", 401, "retrying"],
    ["403", new WhopError({ message: "no", statusCode: 403 }), "unauthorized", 403, "retrying"],
    ["408", new WhopError({ message: "slow", statusCode: 408 }), "timeout", 408, "retrying"],
    ["409, which may be transient", new WhopError({ message: "conflict", statusCode: 409 }), "rejected", 409, "retrying"],
    ["422", new WhopError({ message: "bad", statusCode: 422 }), "rejected", 422, "failed"],
    ["an abort", Object.assign(new Error("aborted"), { name: "AbortError" }), "timeout", undefined, "retrying"],
    ["a TimeoutError from AbortSignal.timeout", Object.assign(new Error("t"), { name: "TimeoutError" }), "timeout", undefined, "retrying"],
    ["a plain error", new Error("ECONNRESET"), "network", undefined, "retrying"],
    ["a thrown string", "weird", "network", undefined, "retrying"],
  ])("classifies %s", async (_label, error, code, status, outcome) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = setup(vi.fn<Whop["send"]>().mockRejectedValue(error));
    await queue(deps, entry());
    const result = await drainWhop(deps, { budgetMs: 20_000 });
    expect(result[outcome as "retrying" | "failed"]).toBe(1);
    const after = stored(deps);
    expect(after.lastError).toBe(code);
    expect(after.lastStatus).toBe(status);
    expect(after.attempts).toBe(1);
    expect(after.leaseUntil).toBeUndefined();
    if (outcome === "retrying") expect(after.nextAttemptAt).toBe(new Date(NOW.getTime() + backoffMs(1)).toISOString());
    else expect(after).toMatchObject({ status: "failed", doneAt: NOW.toISOString() });
    // Only a short code and the status reach the log.
    const line = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(line).toContain(`: ${code}`);
    expect(line).not.toMatch(/socket|ECONNRESET|weird/);
  });

  it("backs off 15 minutes, doubling, at most 12 hours", () => {
    expect([1, 2, 3, 4, 10].map((n) => backoffMs(n) / 60_000)).toEqual([15, 30, 60, 120, 720]);
    expect(backoffMs(0)).toBe(15 * 60_000);
  });

  it("skips an entry another drain holds a lease on, and sends it once the lease has passed", async () => {
    const { deps, send, advance } = setup();
    await queue(deps, entry({ leaseUntil: new Date(NOW.getTime() + 10 * 60_000).toISOString() }));
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ delivered: 0 });
    expect(send).not.toHaveBeenCalled();
    advance(11 * 60_000);
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ delivered: 1 });
  });

  it("waits for an unconfirmed stage for a day, then drops the entry without sending it", async () => {
    const { deps, send, advance } = setup();
    await queue(deps, entry(), false);
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ dropped: 0, delivered: 0 });
    expect(stored(deps).status).toBe("pending");
    advance(25 * HOUR);
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ dropped: 1 });
    expect(stored(deps)).toMatchObject({ status: "dropped", doneAt: new Date(NOW.getTime() + 25 * HOUR).toISOString() });
    expect(send).not.toHaveBeenCalled();
  });

  it("prunes failed entries after a month, not after a week", async () => {
    const { deps, advance } = setup();
    await queue(deps, entry({ status: "failed", doneAt: NOW.toISOString() }));
    advance(8 * 24 * HOUR);
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ pruned: 0 });
    advance(23 * 24 * HOUR);
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ pruned: 1 });
    expect(stored(deps)).toBeUndefined();
  });

  it("loses a claim race quietly: the other drain's write wins and nothing is sent", async () => {
    const { deps, send } = setup();
    await queue(deps, entry());
    const original = deps.store.setIfVersion.bind(deps.store);
    deps.store.setIfVersion = async (key, value, version) => {
      // Another drain claims it between our read and our write.
      deps.store.versions.set(key, "someone-else");
      return original(key, value, version);
    };
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ delivered: 0, retrying: 0, failed: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it("loses a drop race quietly too", async () => {
    const { deps, advance } = setup();
    await queue(deps, entry(), false);
    advance(25 * HOUR);
    deps.store.setIfVersion = async () => false;
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ dropped: 0 });
    expect(stored(deps).status).toBe("pending");
  });

  it("skips an entry that changed between the listing and the attempt", async () => {
    const { deps, send } = setup();
    await queue(deps, entry());
    const original = deps.store.getVersioned.bind(deps.store);
    deps.store.getVersioned = async <T,>(key: string) => {
      const found = await original<WhopDelivery>(key);
      return (found ? { ...found, value: { ...found.value, status: "delivered" } } : null) as { value: T; version: string } | null;
    };
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ delivered: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it("skips an entry deleted between the listing and the attempt", async () => {
    const { deps, send } = setup();
    await queue(deps, entry());
    deps.store.getVersioned = async () => null;
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ delivered: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it("goes on past an entry whose storage fails, logging only the error's name", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps, send } = setup();
    await queue(deps, entry({ eventId: "daybook_bad", createdAt: "2026-12-11T14:00:00.000Z" }));
    await queue(deps, entry({ eventId: "daybook_good", hotelId: "hilton-midtown" }));
    const original = deps.store.getVersioned.bind(deps.store);
    deps.store.getVersioned = async (key) => {
      if (key.endsWith("daybook_bad")) throw new TypeError("blobs down at https://blobs.example/?token=abc");
      return original(key);
    };
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ delivered: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(error.mock.calls.flat().join(" ")).toMatch(/daybook_bad not attempted: TypeError/);
    expect(error.mock.calls.flat().join(" ")).not.toContain("token=abc");
  });

  it("logs 'unknown error' for a storage failure that is not an Error", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = setup();
    await queue(deps, entry());
    deps.store.getVersioned = async () => {
      throw "nope";
    };
    await drainWhop(deps, { budgetMs: 20_000 });
    expect(error.mock.calls.flat().join(" ")).toContain("not attempted: unknown error");
  });

  it("ignores a listed key whose entry is already gone", async () => {
    const { deps } = setup();
    await queue(deps, entry());
    const original = deps.store.get.bind(deps.store);
    deps.store.get = async <T,>(key: string) => (key.startsWith(API_KEYS.whopOutboxPrefix) ? null : original<T>(key));
    expect(await drainWhop(deps, { budgetMs: 20_000 })).toMatchObject({ delivered: 0, pruned: 0 });
  });
});
