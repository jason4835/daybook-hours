/**
 * Limits that must hold when requests arrive together: guest allowances, live scans, passcode attempts. Each "in
 * parallel" test starts every request before any finishes, so a plain read-then-write would let all of them pass.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { lookupContacts } from "../../../engine";
import type { LeadDetail } from "../../../shared/api";
import type { LucyConversation, LucyResponse, LucyTurn } from "../../../shared/lucy";
import { CAS_TRIES, releaseSlot, takeSlot, updateJson } from "../lib/counters";
import { contactIdKey, loadStaffMask, opaqueContactId, outreachFor } from "../lib/data";
import { DEFAULT_AI_LIMITS } from "../lib/deps";
import { GUEST_ENRICH_PER_DAY } from "../lib/enrich";
import { API_KEYS } from "../lib/keys";
import { CONVERSATION_MAX_BYTES, GUEST_CONVERSATION_MAX_BYTES } from "../lib/lucy";
import { GUEST_LIVE_SCANS_PER_DAY, guestScanUsageKey, lucyTools } from "../lib/lucy-tools";
import { addressBucket, FAILURE_WINDOW_MS, MAX_FAILURES, MAX_FAILURES_ALL, SIGN_IN_ATTEMPTS_ALL, signInAttemptsKey } from "../lib/session";
import { handle as enrich } from "../lead-enrich";
import { handle as leads } from "../leads";
import { handle as lucy } from "../lucy";
import { handle as session } from "../session";
import { contact, NOW } from "./builders";
import { jsonInit, MapStore, PASSCODE, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));
vi.mock("../../../engine/markets", async () => (await import("../../../engine/lucy/markets-fake.test-helper")).fakeMarkets);

beforeEach(() => vi.clearAllMocks());

const TODAY = "2026-12-11"; // NOW's UTC date
const ip = (n: number) => `198.51.100.${n}`;

describe("atomic counters", () => {
  it("40 takes in parallel against a limit of 7 take exactly 7", async () => {
    const store = new MapStore();
    const results = await Promise.all(Array.from({ length: 40 }, () => takeSlot(store, "usage/x", 7)));
    expect(results.filter((r) => r === "taken")).toHaveLength(7);
    expect(results.filter((r) => r === "full")).toHaveLength(33);
    expect(store.data.get("usage/x")).toEqual({ count: 7 });
  });

  it("gives a slot back without going below zero or losing the record's other fields", async () => {
    const store = new MapStore();
    await store.set("usage/y", { count: 1, resetAt: 5 });
    await releaseSlot(store, "usage/y");
    await releaseSlot(store, "usage/y");
    await releaseSlot(store, "usage/missing");
    expect(store.data.get("usage/y")).toEqual({ count: 0, resetAt: 5 });
    expect(store.data.has("usage/missing")).toBe(false);
  });

  it("refuses a change it cannot commit after a few tries, and never forces it", async () => {
    const store = new MapStore();
    await store.set("usage/z", { count: 0 });
    // Another writer always gets in first.
    store.setIfVersion = async () => false;
    const change = vi.fn((current: { count: number } | null) => ({ count: (current?.count ?? 0) + 1 }));
    expect(await updateJson(store, "usage/z", change)).toEqual({ status: "busy" });
    expect(change).toHaveBeenCalledTimes(CAS_TRIES);
    expect(store.data.get("usage/z")).toEqual({ count: 0 });
    expect(await takeSlot(store, "usage/z", 5)).toBe("busy");
  });
});

describe("guest decision-maker lookups in parallel", () => {
  it("35 guests at once with 3 lookups left: 3 searches run, everyone else is refused", async () => {
    const deps = testDeps();
    const key = API_KEYS.enrichUsage(TODAY);
    await deps.store.set(key, { count: GUEST_ENRICH_PER_DAY - 3 });
    const responses = await Promise.all(
      Array.from({ length: 35 }, (_, i) => new Visitor(deps, ip(i)).call(enrich, "/api/leads/aliz/enrich", { method: "POST" }, { id: "aliz" })),
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(32);
    expect(vi.mocked(lookupContacts)).toHaveBeenCalledTimes(3);
    expect(deps.store.data.get(key)).toEqual({ count: GUEST_ENRICH_PER_DAY });
  });
});

describe("Lucy's live scans for guests", () => {
  const guest = (n: number) => ({ workspace: `g-${String(n).padStart(32, "0")}`, signedIn: false, setCookies: [] });

  it("30 scans reserved in parallel with 4 left: exactly 4 read live pages", async () => {
    const deps = testDeps();
    const key = guestScanUsageKey(TODAY);
    await deps.store.set(key, { count: GUEST_LIVE_SCANS_PER_DAY - 4 });
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => lucyTools(deps, guest(i), null).liveScans!.reserve()));
    expect(results.filter(Boolean)).toHaveLength(4);
    expect(deps.store.data.get(key)).toEqual({ count: GUEST_LIVE_SCANS_PER_DAY });
  });

  async function scanPhiladelphia(deps: ReturnType<typeof testDeps>) {
    const v = new Visitor(deps);
    let body = (await (await v.call(lucy, "/api/lucy", jsonInit("POST", { message: "Find the top 20 prospects in Philadelphia" }))).json()) as LucyResponse;
    const { handle: step } = await import("../lucy-step");
    let turn = body.conversation!.turns.at(-1)!;
    for (let i = 0; i < 30 && turn.status === "working"; i++) {
      body = (await (await v.call(step, "/api/lucy/step", jsonInit("POST", { turnId: turn.id }))).json()) as LucyResponse;
      turn = body.conversation!.turns.at(-1)!;
    }
    return turn;
  }

  it("a scan is counted before it starts, and given back when it spent no credits", async () => {
    const { scanMarket } = await import("../../../engine/markets");
    const fake = vi.mocked(scanMarket).getMockImplementation()!;
    const deps = testDeps();
    const key = guestScanUsageKey(TODAY);

    // Counted while it runs: the count is already taken when the scan starts.
    vi.mocked(scanMarket).mockImplementationOnce(async (...args) => {
      expect(deps.store.data.get(key)).toEqual({ count: 1 });
      return fake(...args);
    });
    await scanPhiladelphia(deps);
    expect(deps.store.data.get(key)).toEqual({ count: 1 });

    // Served from saved pages: nothing spent, so the scan is given back.
    vi.mocked(scanMarket).mockImplementationOnce(async (...args) => ({ ...(await fake(...args)), cost: { stringCalls: 0, stringCredits: 0 } }));
    await scanPhiladelphia(deps);
    expect(deps.store.data.get(key)).toEqual({ count: 1 });

    // Failed before spending anything: given back too.
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(scanMarket).mockRejectedValueOnce(new Error("down"));
    expect((await scanPhiladelphia(deps)).steps[0].status).toBe("failed");
    expect(deps.store.data.get(key)).toEqual({ count: 1 });
    vi.mocked(console.error).mockRestore();
  });
});

describe("passcode attempts, counted in the store", () => {
  const signIn = (v: Visitor, passcode: string) => v.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: passcode }));

  it("20 guesses in parallel from one address: 5 are checked, the rest refused", async () => {
    const deps = testDeps();
    const v = new Visitor(deps, ip(1));
    const statuses = (await Promise.all(Array.from({ length: 20 }, (_, i) => signIn(v, `guess-${i}`)))).map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(MAX_FAILURES);
    expect(statuses.filter((s) => s === 429)).toHaveLength(20 - MAX_FAILURES);
    expect((await signIn(v, PASSCODE)).status).toBe(429);
  });

  it("the count lives in the store, keyed without the address, so every instance sees it", async () => {
    const deps = testDeps();
    for (let i = 0; i < MAX_FAILURES; i++) await signIn(new Visitor(deps, ip(2)), `guess-${i}`);
    const key = signInAttemptsKey(deps.config, ip(2));
    expect(deps.store.data.get(key)).toMatchObject({ count: MAX_FAILURES });
    expect([...deps.store.data.keys()].join(" ")).not.toContain(ip(2));
    // A second instance (a fresh module would have an empty memory) reads the same store and refuses too.
    const blocked = await signIn(new Visitor({ ...deps }, ip(2)), PASSCODE);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBe(FAILURE_WINDOW_MS / 1000);

    // After the cool-down the right passcode works and clears the count.
    const later = { ...deps, now: () => new Date(NOW.getTime() + FAILURE_WINDOW_MS + 1000) };
    expect((await signIn(new Visitor(later, ip(2)), PASSCODE)).status).toBe(200);
    expect(deps.store.data.has(key)).toBe(false);
  });

  it("a right passcode clears its address's count", async () => {
    const deps = testDeps();
    const v = new Visitor(deps, ip(3));
    for (let i = 0; i < MAX_FAILURES - 1; i++) expect((await signIn(v, `guess-${i}`)).status).toBe(401);
    expect((await signIn(v, PASSCODE)).status).toBe(200);
    for (let i = 0; i < MAX_FAILURES; i++) expect((await signIn(new Visitor(deps, ip(3)), `again-${i}`)).status).toBe(401);
  });

  it(`${MAX_FAILURES_ALL} wrong passcodes from different addresses close sign-in for everyone until the window ends`, async () => {
    const deps = testDeps();
    for (let i = 0; i < MAX_FAILURES_ALL; i++) expect((await signIn(new Visitor(deps, `203.0.113.${i}`), "wrong")).status).toBe(401);
    expect(deps.store.data.get(SIGN_IN_ATTEMPTS_ALL)).toMatchObject({ count: MAX_FAILURES_ALL });
    expect((await signIn(new Visitor(deps, ip(4)), PASSCODE)).status).toBe(429);
    const later = { ...deps, now: () => new Date(NOW.getTime() + FAILURE_WINDOW_MS + 1000) };
    expect((await signIn(new Visitor(later, ip(4)), PASSCODE)).status).toBe(200);
  });

  it("a stranger's guessing cannot lock out a browser that has signed in before", async () => {
    const deps = testDeps();
    const member = new Visitor(deps, ip(5));
    expect((await signIn(member, PASSCODE)).status).toBe(200);
    await member.call(session, "/api/session", { method: "DELETE" });
    for (let i = 0; i < MAX_FAILURES_ALL; i++) await signIn(new Visitor(deps, `203.0.113.${i}`), "wrong");
    // A browser that never signed in is refused without its passcode being compared, right or wrong.
    expect((await signIn(new Visitor(deps, ip(6)), PASSCODE)).status).toBe(429);
    expect((await signIn(new Visitor(deps, ip(6)), "wrong")).status).toBe(429);
    // The member's browser still signs in, and is still held to its own address's count.
    expect((await signIn(member, PASSCODE)).status).toBe(200);
    await member.call(session, "/api/session", { method: "DELETE" });
    for (let i = 0; i < MAX_FAILURES; i++) expect((await signIn(member, `guess-${i}`)).status).toBe(401);
    expect((await signIn(member, PASSCODE)).status).toBe(429);
  });

  it("a forged known-browser cookie does not lift the fence", async () => {
    const deps = testDeps();
    for (let i = 0; i < MAX_FAILURES_ALL; i++) await signIn(new Visitor(deps, `203.0.113.${i}`), "wrong");
    const forged = await new Visitor(deps, ip(7)).call(session, "/api/session", {
      ...jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }),
      headers: { "content-type": "application/json", cookie: `daybook_known=${Math.floor(NOW.getTime() / 1000) + 3600}.forged` },
    });
    expect(forged.status).toBe(429);
  });

  it("counts an IPv6 address by its /64, so one host cannot rotate through fresh counts", async () => {
    const deps = testDeps();
    for (let i = 1; i <= MAX_FAILURES; i++) expect((await signIn(new Visitor(deps, `2001:db8:1:2::${i.toString(16)}`), "wrong")).status).toBe(401);
    expect((await signIn(new Visitor(deps, "2001:db8:1:2:ffff:ffff:ffff:ffff"), PASSCODE)).status).toBe(429);
    expect((await signIn(new Visitor(deps, "2001:db8:1:3::1"), PASSCODE)).status).toBe(200);
  });

  it.each([
    ["198.51.100.7", "198.51.100.7"],
    ["::ffff:198.51.100.7", "198.51.100.7"],
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["unknown", "unknown"],
  ])("buckets %s as %s", (address, bucket) => {
    expect(addressBucket(address)).toBe(bucket);
  });
});

describe("opaque contact ids without a session secret", () => {
  const noSecret = () => testDeps({ config: { loginEmail: "demo@nappr.test", passcode: PASSCODE, localDev: false, ...DEFAULT_AI_LIMITS } });

  it("are keyed by a random key made once per deployment and kept in the store, never a plain hash", async () => {
    const deps = noSecret();
    const [a, b] = await Promise.all([contactIdKey(deps), contactIdKey({ ...deps })]);
    expect(a).toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
    expect(deps.store.data.get(API_KEYS.contactIdKey)).toEqual({ key: a });
    // Another deployment (another store) gets its own key.
    expect(await contactIdKey(noSecret())).not.toBe(a);

    const res = await new Visitor(deps).call(leads, "/api/leads/aliz", {}, { id: "aliz" });
    const shown = ((await res.json()) as LeadDetail).lead.contacts[0].id;
    expect(shown).toBe(opaqueContactId(contact.id, a));
    // A guest who guesses the name cannot check it: the unkeyed hash of the raw id is not what they see.
    expect(shown).not.toBe(`c_${createHash("sha256").update(contact.id).digest("hex").slice(0, 16)}`);
  });

  it("mask a guest's drafts and logs with the same stored key as the view", async () => {
    const deps = noSecret();
    const key = await contactIdKey(deps);
    const guest = { workspace: `g-${"0".repeat(32)}`, signedIn: false, setCookies: [] };
    const draft = { hotelId: "aliz", contactId: contact.id, subject: "s", body: "b", linkedinNote: "n", status: "draft", createdAt: NOW.toISOString() };
    const read = await outreachFor(deps, guest, draft as Parameters<typeof outreachFor>[2]);
    expect(read!.contactId).toBe(opaqueContactId(contact.id, key));
    const mask = await loadStaffMask(deps, guest);
    expect(mask({ contactId: contact.id }).contactId).toBe(opaqueContactId(contact.id, key));
  });

  it("use the session secret when there is one, and store no key", async () => {
    const deps = testDeps();
    expect(await contactIdKey(deps)).toBe(deps.config.sessionSecret);
    expect(deps.store.data.has(API_KEYS.contactIdKey)).toBe(false);
  });
});

describe("a guest's Lucy conversation", () => {
  it(`is kept under ${GUEST_CONVERSATION_MAX_BYTES} bytes, a quarter of a signed-in one`, async () => {
    expect(GUEST_CONVERSATION_MAX_BYTES * 4).toBe(CONVERSATION_MAX_BYTES);
    const deps = testDeps();
    const v = new Visitor(deps);
    const first = (await (await v.call(lucy, "/api/lucy", jsonInit("POST", { message: "what's the pipeline status" }))).json()) as LucyResponse;
    const workspace = [...deps.store.data.keys()].find((k) => k.startsWith("lucy/g-") && k.endsWith("/conversation"))!;
    const turn = first.conversation!.turns[0];
    const big = (id: string): LucyTurn => ({ ...turn, id, user: "x".repeat(100_000) });
    const stored = deps.store.data.get(workspace) as LucyConversation;
    await deps.store.set(workspace, { ...stored, turns: [big("t1"), big("t2"), big("t3"), big("t4"), turn] });

    await v.call(lucy, "/api/lucy", jsonInit("POST", { message: "how many drafts are waiting" }));
    const saved = deps.store.data.get(workspace) as LucyConversation;
    expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThanOrEqual(GUEST_CONVERSATION_MAX_BYTES);
    expect(saved.turns.at(-1)!.user).toBe("how many drafts are waiting");
    // Two full Lucy requests over a 400 KB conversation: about 40 s alone, more under a parallel suite.
  }, 180_000);
});

describe("rate limits", () => {
  it("every public API route has a per-IP rate limit", async () => {
    // Read from the directory, so a new route without one fails here. Scheduled and background functions are not
    // reachable as API routes.
    const dir = fileURLToPath(new URL("..", import.meta.url));
    const routes = readdirSync(dir)
      .filter((name) => name.endsWith(".ts") && !name.endsWith("-background.ts"))
      .filter((name) => /path:\s*["[]/.test(readFileSync(`${dir}/${name}`, "utf8")))
      .map((name) => name.slice(0, -3));
    expect(routes).toEqual(expect.arrayContaining(["leads", "runs", "session"]));
    for (const route of routes) {
      const { config } = (await import(`../${route}.ts`)) as { config: { rateLimit?: { windowLimit: number; aggregateBy: string[] } } };
      expect(config.rateLimit, route).toBeDefined();
      expect(config.rateLimit!.aggregateBy, route).toContain("ip");
      expect(config.rateLimit!.windowLimit, route).toBeGreaterThan(0);
    }
  });
});
