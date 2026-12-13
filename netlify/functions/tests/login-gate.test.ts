import { describe, expect, it, vi } from "vitest";
import { invoke, protectedHandler, sessionless, type ApiHandler } from "../lib/app";
import { handle as session } from "../session";
import { handle as summary } from "../summary";
import { handle as leads } from "../leads";
import { handle as radar } from "../radar";
import { handle as exportCsv } from "../export";
import { handle as clock } from "../clock";
import { handle as runs } from "../runs";
import { handle as replies } from "../replies";
import { handle as pipeline } from "../lead-pipeline";
import { handle as followUp } from "../follow-up";
import { handle as inventory } from "../inventory";
import { handle as settings } from "../settings";
import { handle as sheetShare } from "../sheet-share";
import { handle as routines } from "../lucy-routines";
import { readConfig } from "../lib/deps";
import { PASSCODE, testDeps as openDeps, Visitor } from "./fakes";

/** Deps for a deployment with DAYBOOK_REQUIRE_LOGIN=1. */
function testDeps() {
  const deps = openDeps();
  deps.config.requireLogin = true;
  return deps;
}

describe("DAYBOOK_REQUIRE_LOGIN", () => {
  it("is on only for exactly 1, in production and local dev alike", () => {
    for (const localDev of [false, true]) {
      expect(readConfig({}, localDev).requireLogin).toBe(false);
      expect(readConfig({ DAYBOOK_REQUIRE_LOGIN: "1" }, localDev).requireLogin).toBe(true);
      for (const other of ["0", "true", "yes", ""]) expect(readConfig({ DAYBOOK_REQUIRE_LOGIN: other }, localDev).requireLogin).toBe(false);
    }
  });

  it("is reported by the session endpoint both ways", async () => {
    const open = await new Visitor(openDeps()).call(protectedHandler(session), "/api/session");
    expect(open.status).toBe(200);
    expect(await open.json()).toMatchObject({ signedIn: false, loginRequired: false });
    const gated = await new Visitor(testDeps()).call(protectedHandler(session), "/api/session");
    expect(gated.status).toBe(200);
    expect(await gated.json()).toMatchObject({ signedIn: false, loginRequired: true });
  });
});

describe("workspace with the login switch off", () => {
  it.each([
    ["/api/summary", summary, {}],
    ["/api/leads", leads, {}],
    ["/api/leads/aliz", leads, { id: "aliz" }],
    ["/api/radar", radar, {}],
    ["/api/clock", clock, {}],
    ["/api/runs", runs, {}],
    ["/api/export.csv?status=all", exportCsv, {}],
  ] as const)("lets a guest read %s", async (path, handler, params) => {
    const res = await new Visitor(openDeps()).call(protectedHandler(handler), path, {}, params);
    expect(res.status).toBe(200);
  });

  it.each([
    ["POST /api/runs", runs, "/api/runs", { method: "POST" }, {}],
    ["GET /api/replies", replies, "/api/replies", {}, {}],
    ["POST /api/leads/:id/pipeline", pipeline, "/api/leads/h1/pipeline", { method: "POST", body: JSON.stringify({ stage: "contacted" }) }, { id: "h1" }],
    ["PUT /api/sheet/:hotelId/follow-up", followUp, "/api/sheet/h1/follow-up", { method: "PUT", body: "{}" }, { hotelId: "h1" }],
    ["POST /api/inventory", inventory, "/api/inventory", { method: "POST", body: "{}" }, {}],
    ["PUT /api/settings", settings, "/api/settings", { method: "PUT", body: "{}" }, {}],
    ["POST /api/sheet/:hotelId/share", sheetShare, "/api/sheet/h1/share", { method: "POST", body: "{}" }, { hotelId: "h1" }],
    ["DELETE /api/sheet/:hotelId/share", sheetShare, "/api/sheet/h1/share", { method: "DELETE" }, { hotelId: "h1" }],
    ["DELETE /api/lucy/routines/:id", routines, "/api/lucy/routines/r1", { method: "DELETE" }, { id: "r1" }],
  ] as const)("still refuses a guest at %s", async (_name, handler, path, init, params) => {
    const deps = openDeps();
    const res = await new Visitor(deps).call(protectedHandler(handler), path, { ...init, headers: { "content-type": "application/json" } }, params);
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("unauthorized");
    expect(deps.startCrawl).not.toHaveBeenCalled();
    expect([...deps.store.data.keys()]).toEqual([]);
  });

  it("still lets the team sign in and read as members", async () => {
    const visitor = new Visitor(openDeps());
    const signIn = await visitor.call(protectedHandler(session), "/api/session", { method: "POST", body: JSON.stringify({ email: "demo@nappr.test", password: PASSCODE }) });
    expect(await signIn.json()).toMatchObject({ signedIn: true, loginRequired: false });
    expect((await visitor.call(protectedHandler(replies), "/api/replies")).status).toBe(200);
  });
});

describe("deployed workspace login boundary (switch on)", () => {
  it("requires both credentials and returns the same error for either mismatch", async () => {
    const visitor = new Visitor(testDeps(), "192.0.2.201");
    const login = (body: unknown) => visitor.call(protectedHandler(session), "/api/session", { method: "POST", body: JSON.stringify(body) });
    expect((await login({ passcode: PASSCODE })).status).toBe(400);
    const wrongEmail = await login({ email: "other@nappr.test", password: PASSCODE });
    const wrongPassword = await login({ email: "demo@nappr.test", password: "wrong" });
    expect(wrongEmail.status).toBe(401);
    expect(wrongPassword.status).toBe(401);
    expect(await wrongEmail.json()).toEqual(await wrongPassword.json());
    expect((await login({ email: " DEMO@NAPPR.TEST ", password: PASSCODE })).status).toBe(200);
  });

  it("locks production when the email is missing and revokes sessions when it changes", async () => {
    const deps = testDeps();
    const visitor = new Visitor(deps, "192.0.2.202");
    await visitor.call(protectedHandler(session), "/api/session", { method: "POST", body: JSON.stringify({ email: "demo@nappr.test", password: PASSCODE }) });
    deps.config.loginEmail = "new@nappr.test";
    expect((await visitor.call(protectedHandler(summary), "/api/summary")).status).toBe(401);
    deps.config.loginEmail = undefined;
    const result = await visitor.call(protectedHandler(session), "/api/session");
    expect((await result.json()).privateAvailable).toBe(false);
  });

  it.each([["/api/summary", summary], ["/api/leads", leads], ["/api/radar", radar], ["/api/export.csv", exportCsv]] as const)("blocks %s before reading data", async (path, handler) => {
    const deps = testDeps();
    const res = await invoke(protectedHandler(handler), new Request(`https://example.com${path}`), deps);
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("login_required");
    expect(deps.store.reads).toEqual([]);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("permits login, grants access, and revokes access at logout", async () => {
    const visitor = new Visitor(testDeps());
    const read = vi.fn<ApiHandler>(async () => new Response("workspace"));
    const guarded = protectedHandler(read);
    expect((await visitor.call(protectedHandler(session), "/api/session")).status).toBe(200);
    expect((await visitor.call(guarded, "/api/summary")).status).toBe(401);
    expect((await visitor.call(protectedHandler(session), "/api/session", { method: "POST", body: JSON.stringify({ email: "demo@nappr.test", password: PASSCODE }) })).status).toBe(200);
    expect((await visitor.call(guarded, "/api/summary")).status).toBe(200);
    await visitor.call(protectedHandler(session), "/api/session", { method: "DELETE" });
    expect((await visitor.call(guarded, "/api/summary")).status).toBe(401);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("fails closed without credentials and rejects forged cookies", async () => {
    const deps = testDeps();
    deps.config.passcode = undefined;
    deps.config.sessionSecret = undefined;
    const res = await invoke(protectedHandler(summary), new Request("https://example.com/api/summary", { headers: { cookie: "daybook_session=9999999999.fake" } }), deps);
    expect(res.status).toBe(401);
    expect(deps.store.reads).toEqual([]);
  });

  it("preserves explicitly shared sessionless routes without cookies", async () => {
    const handler = sessionless(async () => new Response("shared sheet"));
    const res = await invoke(protectedHandler(handler), new Request("https://example.com/api/d/token"), testDeps());
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
