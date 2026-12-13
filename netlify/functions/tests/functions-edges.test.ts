/**
 * Branches of the API the scenario tests do not reach: body limits, error shaping, cookies over https, the
 * inventory upload's refusals, share-link races, the background crawl's guards, and the pipeline's retry limit.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { KEYS, parseInventoryCsv, runPipeline, type Dataset } from "../../../engine";
import type { InventoryStatus } from "../../../shared/api";
import type { Brief, DaySheet, NapprInventory, Run } from "../../../shared/types";
import { handle as briefs } from "../briefs";
import { crawl, primeFromSeed } from "../crawl-background";
import { startDailyCrawl } from "../cron-daily";
import { handle as inventory } from "../inventory";
import { handle as leadPipeline } from "../lead-pipeline";
import { handle as lucyRoutines } from "../lucy-routines";
import { handle as runs } from "../runs";
import { handle as sheetShare } from "../sheet-share";
import { INTERNAL_HEADER, internalToken } from "../lib/deps";
import { errorResponse, HttpError, readBody, readJson } from "../lib/http";
import { API_KEYS } from "../lib/keys";
import { createMailer, resendMailer } from "../lib/mail";
import { changeStage, markContactedSafely } from "../lib/pipeline";
import { findRun, queueCrawl } from "../lib/runs";
import { NAPPR_WORKSPACE, resolveSession, signIn, signOut } from "../lib/session";
import { buildPublicSheet, loadShareLink, shareSheet } from "../lib/sheets";
import { PLATFORMS, ROOM_PLATFORMS } from "../../../shared/constants";
import { NOW, privateInventory, smallDataset } from "./builders";
import { jsonInit, PASSCODE, testDeps, Visitor } from "./fakes";
import { handle as session } from "../session";
import { hasFixture } from "../../../engine/fixture-files.test-helper";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

// The saved pages the background crawl falls back to can be made to go missing.
const fixtures = vi.hoisted(() => ({ missing: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = async (path: unknown, ...rest: unknown[]) => {
    if (fixtures.missing && String(path).replace(/\\/g, "/").includes("/fixtures/")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return (actual.readFile as (...args: unknown[]) => unknown)(path, ...rest);
  };
  return { ...actual, readFile, default: { ...actual, readFile } };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  fixtures.missing = false;
});

async function signedIn(deps: ReturnType<typeof testDeps>, ip = "192.0.2.150") {
  const visitor = new Visitor(deps, ip);
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

describe("http", () => {
  it("answers 500 with a fixed message for anything that is not an HttpError, logging only the message", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = errorResponse("a thrown string");
    expect(res.status).toBe(500);
    expect(error).toHaveBeenCalledWith("Unhandled API error:", "a thrown string");
  });

  it("reads an empty request as an empty body", async () => {
    expect(await readBody(new Request("http://x/", { method: "POST" }), 10)).toBe("");
    expect(await readJson(new Request("http://x/", { method: "POST" }), z.object({}))).toEqual({});
  });

  it.each([["abc"], ["-1"], ["11"]])("refuses a content-length of %s before reading", async (length) => {
    const req = new Request("http://x/", { method: "POST", body: "{}", headers: { "content-length": length } });
    await expect(readBody(req, 10)).rejects.toMatchObject({ status: 413 });
  });

  it("stops reading an undeclared body as soon as it passes the limit", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new TextEncoder().encode("x".repeat(8)));
        if (pulled > 100) controller.close();
      },
    });
    const req = new Request("http://x/", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    await expect(readBody(req, 20)).rejects.toMatchObject({ status: 413, code: "too_large" });
    expect(pulled).toBeLessThan(10);
  });

  it("joins chunks of a streamed body in order", async () => {
    const parts = ["{\"a\":", "\"héllo\"", "}"];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const p of parts) controller.enqueue(new TextEncoder().encode(p));
        controller.close();
      },
    });
    const req = new Request("http://x/", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(await readJson(req, z.object({ a: z.string() }))).toEqual({ a: "héllo" });
  });

  it("names no path for a problem with the body as a whole", async () => {
    const req = new Request("http://x/", { method: "POST", body: "[]" });
    await expect(readJson(req, z.object({}))).rejects.toMatchObject({ code: "invalid_body", message: expect.stringMatching(/^Invalid input/) });
  });
});

describe("mail", () => {
  const email = { from: "a@b.example", to: "c@d.example", subject: "s", text: "t", idempotencyKey: "k" };

  it("sends no reply_to when there is none", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: "re_1" }), { status: 200 }));
    await resendMailer("k", "a@b.example", fetchImpl as typeof fetch).send(email);
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).not.toHaveProperty("reply_to");
  });

  it("reports the HTTP status when Resend answers with no JSON", async () => {
    const fetchImpl = vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(resendMailer("k", "a@b.example", fetchImpl as typeof fetch).send(email)).rejects.toThrow("Resend answered HTTP 502 without confirming the email: HTTP 502");
  });

  it("treats a 200 without an id as a refusal", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: 42 }), { status: 200 }));
    await expect(resendMailer("k", "a@b.example", fetchImpl as typeof fetch).send(email)).rejects.toThrow("HTTP 200");
  });

  it("cuts a long refusal message to 200 characters", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: "m".repeat(500) }), { status: 400 }));
    const error = await resendMailer("k", "a@b.example", fetchImpl as typeof fetch).send(email).catch((e: Error) => e);
    expect((error as Error).message).toBe(`Resend refused the email: ${"m".repeat(200)}`);
  });

  it("trims the variables and treats blank ones as unset", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(createMailer({ DAYBOOK_EMAIL_MODE: " live ", RESEND_API_KEY: "  ", DAYBOOK_MAIL_FROM: "a@b.example" }).mode).toBe("preview");
    expect(createMailer({ DAYBOOK_EMAIL_MODE: " live ", RESEND_API_KEY: " k ", DAYBOOK_MAIL_FROM: " a@b.example " }).from).toBe("a@b.example");
  });
});

describe("session cookies", () => {
  const config = { passcode: PASSCODE, sessionSecret: "s", localDev: false, aiCallsPer31Days: 1, aiGuestCallsPerDay: 1, aiGuestCallsPer31Days: 1, aiSystemCallsPerDay: 1 };
  const deps = { config, now: () => NOW };

  it("are Secure over https and not over http", () => {
    expect(resolveSession(new Request("https://daybook.example/api"), deps).setCookies[0]).toMatch(/; Secure$/);
    expect(resolveSession(new Request("http://localhost/api"), deps).setCookies[0]).not.toMatch(/Secure/);
  });

  it("signing out a guest clears any session cookie and keeps the guest workspace", () => {
    const req = new Request("http://localhost/api");
    const guest = resolveSession(req, deps);
    const workspace = guest.workspace;
    guest.setCookies = [];
    signOut(req, guest);
    expect(guest.workspace).toBe(workspace);
    expect(guest.signedIn).toBe(false);
    expect(guest.setCookies).toEqual(["daybook_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"]);
  });

  it("ignores cookie pairs with no name and a guest id of the wrong shape", () => {
    const req = new Request("http://localhost/api", { headers: { cookie: "=x; daybook_ws=../../etc; junk" } });
    const s = resolveSession(req, deps);
    expect(s.workspace).toMatch(/^g-[0-9a-f]{32}$/);
    expect(s.setCookies).toHaveLength(1);
  });

  it("a session token without a signature or with a past expiry is a guest", () => {
    const future = Math.floor(NOW.getTime() / 1000) + 60;
    for (const token of [`${future}`, `${future}.`, "soon.abc", `${Math.floor(NOW.getTime() / 1000) - 1}.abc`]) {
      const req = new Request("http://localhost/api", { headers: { cookie: `daybook_session=${token}` } });
      expect(resolveSession(req, deps).signedIn).toBe(false);
    }
  });

  it("signing in fails cleanly where private mode is not configured", async () => {
    const s = resolveSession(new Request("http://localhost/api"), deps);
    const unconfigured = { ...deps, store: testDeps().store, config: { ...config, sessionSecret: undefined } };
    await expect(signIn(new Request("http://localhost/api"), s, { email: "x@example.test", password: "x" }, "ip", unconfigured)).rejects.toThrow(HttpError);
  });
});

describe("inventory", () => {
  const upload = (hotels: string, rates: string, headers: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("hotels", new File([hotels], "nyc_hotels.csv", { type: "text/csv" }));
    form.set("rates", new File([rates], "nyc_hotel_rates.csv", { type: "text/csv" }));
    return { method: "POST", body: form, headers };
  };

  it("refuses a declared body over the limit before reading it", async () => {
    const nappr = await signedIn(testDeps());
    const res = await nappr.call(inventory, "/api/inventory", upload("hotel_id", "x", { "content-length": String(6 * 1024 * 1024) }));
    expect(res.status).toBe(413);
  });

  it("refuses a body that is not a form", async () => {
    const nappr = await signedIn(testDeps());
    const res = await nappr.call(inventory, "/api/inventory", { method: "POST", body: "hotel_id\n1", headers: { "content-type": "text/csv" } });
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_upload");
  });

  it("refuses a form that cannot be parsed", async () => {
    const nappr = await signedIn(testDeps());
    const res = await nappr.call(inventory, "/api/inventory", {
      method: "POST",
      body: "not really multipart",
      headers: { "content-type": "multipart/form-data; boundary=zzz" },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_upload");
  });

  it("refuses files that parse to no hotels, and stores nothing", async () => {
    vi.mocked(parseInventoryCsv).mockReturnValueOnce({ ...privateInventory, hotels: [] });
    const deps = testDeps();
    const nappr = await signedIn(deps);
    const res = await nappr.call(inventory, "/api/inventory", upload("hotel_id", "x"));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/No hotels/);
    expect(deps.store.data.has(KEYS.inventoryPrivate)).toBe(false);
  });

  it("labels the private CSVs read from disk in local dev", async () => {
    const deps = testDeps({ devPrivateInventory: async () => privateInventory });
    const nappr = await signedIn(deps);
    const body = (await (await nappr.call(inventory, "/api/inventory")).json()) as InventoryStatus;
    expect(body).toMatchObject({ mode: "private", hotels: 1, offers: 1, sourceLabel: "Nappr CSVs from private-data/ (local dev)" });
  });

  it("says Nappr's public listing was read live when the crawl's Nappr step ran", async () => {
    const dataset = smallDataset();
    const inv: NapprInventory = { mode: "demo", capturedAt: NOW.toISOString(), hotels: privateInventory.hotels };
    const run = { id: "r", steps: [{ id: "nappr", status: "done" }] } as unknown as Run;
    const deps = testDeps({ seed: async () => ({ ...dataset, inventory: inv, runs: [run] }) });
    const body = (await (await new Visitor(deps).call(inventory, "/api/inventory")).json()) as InventoryStatus;
    expect(body).toMatchObject({ mode: "demo", hotels: 1, offers: 1, sourceLabel: "Nappr public listing, read with String Browser" });
  });
});

describe("day-sheet links", () => {
  const sheet = { hotelId: "aliz" } as DaySheet;
  const sender = { name: "Jared", title: "", company: "Nappr" };

  it("finds no sheet or link for an id that is not a hotel id", async () => {
    const deps = testDeps();
    expect(await buildPublicSheet(deps, "../etc")).toBeNull();
    expect(await loadShareLink(deps, "a b", "http://x")).toBeNull();
    expect(deps.store.reads).toEqual([]);
  });

  it("a share that loses a race deletes its own page and reports the winner's link", async () => {
    const deps = testDeps();
    const set = deps.store.set.bind(deps.store);
    deps.store.set = async (key, value) => {
      await set(key, value);
      // Another share writes its pointer right after ours.
      if (key === API_KEYS.sheetLink("aliz")) await set(key, { token: "winner-token-0000000000000", createdAt: "2026-12-11T15:00:01.000Z" });
    };
    const link = await shareSheet(deps, { sheet, sender, origin: "https://daybook.example" });
    expect(link).toEqual({ token: "winner-token-0000000000000", url: "https://daybook.example/d/winner-token-0000000000000", createdAt: "2026-12-11T15:00:01.000Z" });
    expect([...deps.store.data.keys()].filter((k) => k.startsWith("sheets/"))).toEqual([]);
  });

  it("a share whose pointer vanished at the same moment is a 409 and leaves no page behind", async () => {
    const deps = testDeps();
    const set = deps.store.set.bind(deps.store);
    deps.store.set = async (key, value) => {
      await set(key, value);
      if (key === API_KEYS.sheetLink("aliz")) deps.store.data.delete(key);
    };
    await expect(shareSheet(deps, { sheet, sender, origin: "https://x" })).rejects.toMatchObject({ status: 409 });
    expect([...deps.store.data.keys()].filter((k) => k.startsWith("sheets/"))).toEqual([]);
  });

  it("revoking an id that is not a hotel id is a 404", async () => {
    const nappr = await signedIn(testDeps());
    const res = await nappr.call(sheetShare, "/api/sheets/x/share", { method: "DELETE" }, { hotelId: "not a hotel" });
    expect(res.status).toBe(404);
  });
});

describe("runs", () => {
  it("finds a run that came with the dataset, and none for an unknown id", async () => {
    const run = { id: "seed-run", startedAt: NOW.toISOString() } as Run;
    const dataset = { ...smallDataset(), runs: [run] };
    const deps = testDeps();
    expect(await findRun(deps, dataset, "seed-run")).toBe(run);
    expect(await findRun(deps, dataset, "other")).toBeNull();
  });

  it("marks the run failed with a fixed message when the hand-off throws something that is not an Error", async () => {
    const deps = testDeps({ startCrawl: vi.fn(async () => Promise.reject("nope")) });
    await expect(queueCrawl(deps, smallDataset(), "manual", "http://x")).rejects.toBe("nope");
    const [stored] = [...deps.store.data.values()] as Run[];
    expect(stored).toMatchObject({ status: "error", error: "Could not start the background crawl" });
  });

  it("does not count a stale running crawl as busy", async () => {
    const deps = testDeps();
    const old: Run = { id: "old", trigger: "manual", status: "running", startedAt: new Date(NOW.getTime() - 17 * 60_000).toISOString(), keyless: true, steps: [], totals: { calls: 0, cached: 0, credits: 0, listings: 0, hotels: 0, leads: 0, alerts: 0 } };
    await deps.store.set(KEYS.run("old"), old);
    await expect(queueCrawl(deps, smallDataset(), "manual", "http://x")).resolves.toMatchObject({ status: "queued" });
    await deps.store.set(KEYS.run("old"), { ...old, startedAt: new Date(NOW.getTime() - 60_000).toISOString() });
    await expect(queueCrawl(deps, smallDataset(), "manual", "http://x")).rejects.toMatchObject({ status: 409 });
  });

  it("POST to a single run's path is a 404", async () => {
    const nappr = await signedIn(testDeps());
    expect((await nappr.call(runs, "/api/runs/abc", { method: "POST" }, { id: "abc" })).status).toBe(404);
  });
});

describe("cron-daily", () => {
  it("lets an unexpected error through, so the platform logs a failed invocation", async () => {
    const deps = testDeps({ startCrawl: vi.fn(async () => Promise.reject(new TypeError("boom"))) });
    await expect(startDailyCrawl(deps, "http://x", {})).rejects.toThrow("boom");
  });
});

describe("crawl-background", () => {
  const token = internalToken(testDeps().config)!;
  const request = (body: string) =>
    new Request("http://localhost/.netlify/functions/crawl-background", { method: "POST", headers: { [INTERNAL_HEADER]: token }, body });
  const queued = (trigger: Run["trigger"]): Run => ({ id: "run-1", trigger, status: "queued", startedAt: NOW.toISOString(), keyless: true, steps: [], totals: { calls: 0, cached: 0, credits: 0, listings: 0, hotels: 0, leads: 0, alerts: 0 } });

  it("ignores a body that is not JSON", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const deps = testDeps();
    await crawl(request("not json"), deps);
    expect(warn).toHaveBeenCalledWith("crawl-background: no queued run to start");
    expect(runPipeline).not.toHaveBeenCalled();
  });

  it("primes nothing from an empty seed", async () => {
    const deps = testDeps({ seed: async () => ({ ...smallDataset(), snapshot: { ...smallDataset().snapshot, hotels: [] } }) });
    expect(await primeFromSeed(deps)).toBe(false);
    expect(deps.store.data.size).toBe(0);
  });

  it("keeps contacts already stored when priming", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.contacts("aliz"), [{ id: "kept" }]);
    expect(await primeFromSeed(deps)).toBe(true);
    expect(deps.store.data.get(KEYS.contacts("aliz"))).toEqual([{ id: "kept" }]);
    expect((deps.store.data.get(KEYS.dataset) as Dataset).snapshot.hotels).toHaveLength(2);
  });

  it("runs without the saved pages when they are missing, passing each as absent", async () => {
    fixtures.missing = true;
    const deps = testDeps();
    await deps.store.set(KEYS.run("run-1"), queued("manual"));
    await crawl(request(JSON.stringify({ runId: "run-1" })), deps);
    const [opts] = vi.mocked(runPipeline).mock.calls.at(-1)!;
    expect(opts.fallbackHtml).toEqual({ capturedAt: "2026-12-11", hotelsbyday: undefined, byhours: undefined, byhoursData: undefined, nappr: undefined });
    expect(deps.store.data.get(KEYS.run("run-1"))).toMatchObject({ status: "done" });
  });

  it.skipIf(!hasFixture("nappr-listing.html"))("passes the saved pages to the pipeline when they are there", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.run("run-1"), queued("manual"));
    await crawl(request(JSON.stringify({ runId: "run-1" })), deps);
    const [opts] = vi.mocked(runPipeline).mock.calls.at(-1)!;
    expect(opts.fallbackHtml?.nappr).toContain("<");
    expect(opts.trigger).toBe("manual");
  });

  it("records a failure thrown as a non-Error on the run", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(runPipeline).mockRejectedValueOnce("string failure");
    const deps = testDeps();
    await deps.store.set(KEYS.run("run-1"), queued("manual"));
    await crawl(request(JSON.stringify({ runId: "run-1" })), deps);
    expect(deps.store.data.get(KEYS.run("run-1"))).toMatchObject({ status: "error", error: "string failure" });
  });

  it("a daily crawl survives Lucy's routines failing", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = testDeps();
    await deps.store.set(KEYS.run("run-1"), queued("daily"));
    const get = deps.store.get.bind(deps.store);
    deps.store.get = async <T,>(key: string) => {
      if (key === API_KEYS.lucyRoutines) throw new Error("routines unavailable");
      return get<T>(key);
    };
    await crawl(request(JSON.stringify({ runId: "run-1" })), deps);
    expect(deps.store.data.get(KEYS.run("run-1"))).toMatchObject({ status: "done" });
    expect(error.mock.calls.flat().join(" ")).toContain("routines unavailable");
  });
});

describe("briefs", () => {
  const brief = (generatedAt: string, headline: string): Brief =>
    ({ weekOf: "2026-12-07", generatedAt, headline, counts: { napprLessCompetitive: 0 }, topLeads: [], topAlerts: [], summary: "", generatedBy: "template" }) as unknown as Brief;

  it("serves the newer of the stored weekly brief and the dataset's own", async () => {
    const deps = testDeps({ seed: async () => ({ ...smallDataset(), brief: brief("2026-12-10T00:00:00.000Z", "from the crawl") }) });
    await deps.store.set(KEYS.brief("2026-12-07"), brief("2026-12-09T00:00:00.000Z", "from the cron"));
    const body = (await (await new Visitor(deps).call(briefs, "/api/briefs/latest")).json()) as { brief: Brief };
    expect(body.brief.headline).toBe("from the crawl");
    await deps.store.set(KEYS.brief("2026-12-07"), brief("2026-12-11T00:00:00.000Z", "from the cron"));
    expect(((await (await new Visitor(deps).call(briefs, "/api/briefs/latest")).json()) as { brief: Brief }).brief.headline).toBe("from the cron");
  });

  it.each(ROOM_PLATFORMS.filter((p) => p !== "direct"))("serves the brief unshaped in private mode (%s)", async (platform) => {
    const deps = testDeps({ devPrivateInventory: async () => privateInventory });
    const headline = `Nappr through ${PLATFORMS[platform].label}`;
    await deps.store.set(KEYS.brief("2026-12-07"), brief("2026-12-09T00:00:00.000Z", headline));
    const nappr = await signedIn(deps);
    const body = (await (await nappr.call(briefs, "/api/briefs/latest")).json()) as { brief: Brief };
    expect(body.brief.headline).toBe(headline);
  });
});

describe("pipeline", () => {
  it("gives up with 409 busy after repeated lost writes", async () => {
    const deps = testDeps();
    deps.store.setIfAbsent = async () => false;
    await expect(changeStage(deps, "aliz", "qualified", "member", () => true)).rejects.toMatchObject({ status: 409, code: "busy" });
  });

  it("the stage route answers 503 without detail when storage fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = testDeps();
    const nappr = await signedIn(deps);
    deps.store.getVersioned = async () => {
      throw new Error("https://blobs.example/?token=secret");
    };
    const res = await nappr.call(leadPipeline, "/api/leads/aliz/pipeline", jsonInit("POST", { stage: "qualified", expectedStage: null }), { id: "aliz" });
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("token=secret");
    expect(error.mock.calls.flat().join(" ")).not.toContain("token=secret");
  });

  it("the stage route logs a non-Error storage failure as unknown", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = testDeps();
    const nappr = await signedIn(deps);
    deps.store.getVersioned = async () => {
      throw "down";
    };
    const res = await nappr.call(leadPipeline, "/api/leads/aliz/pipeline", jsonInit("POST", { stage: "qualified", expectedStage: null }), { id: "aliz" });
    expect(res.status).toBe(503);
    expect(error).toHaveBeenCalledWith("[pipeline] stage not saved: unknown error");
  });

  it("marking contacted skips an id that is not a hotel id, and never throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = testDeps();
    await markContactedSafely(deps, "../x");
    expect(deps.store.data.size).toBe(0);
    deps.store.getVersioned = async () => {
      throw "down";
    };
    await expect(markContactedSafely(deps, "aliz")).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith('[pipeline] automatic "contacted" not recorded for aliz: unknown error');
  });

  it("is recorded for the signed-in workspace", async () => {
    const deps = testDeps();
    await changeStage(deps, "aliz", "qualified", "member", () => true);
    expect(deps.store.data.has(API_KEYS.pipeline(NAPPR_WORKSPACE, "aliz"))).toBe(true);
  });
});

describe("lucy routines route", () => {
  it("refuses an id that is not a routine id", async () => {
    const res = await new Visitor(testDeps()).call(lucyRoutines, "/api/lucy/routines/x", { method: "DELETE" }, { id: "../x" });
    expect(res.status).toBe(400);
  });
});
