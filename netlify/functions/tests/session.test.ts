import { describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../../../shared/api";
import { DEFAULT_AI_LIMITS } from "../lib/deps";
import { handle as session } from "../session";
import { PASSCODE, testDeps, Visitor, jsonInit } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

const signIn = (visitor: Visitor, passcode: string) => visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: passcode }));

describe("session", () => {
  it("gives a new visitor a private guest workspace in an httpOnly, SameSite=Lax cookie", async () => {
    const visitor = new Visitor(testDeps());
    const res = await visitor.call(session, "/api/session");
    const info = (await res.json()) as SessionInfo;
    expect(res.status).toBe(200);
    expect(info).toMatchObject({ signedIn: false, mode: "demo", privateAvailable: true, stringKey: false, llm: false });
    expect(info.workspace).toMatch(/^g-[0-9a-f]{32}$/);
    const [cookie] = res.headers.getSetCookie();
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");

    const again = (await (await visitor.call(session, "/api/session")).json()) as SessionInfo;
    expect(again.workspace).toBe(info.workspace);
  });

  it("says whether an email-finder provider is configured, to guests and members alike", async () => {
    const info = async (deps: ReturnType<typeof testDeps>) => ((await (await new Visitor(deps).call(session, "/api/session")).json()) as SessionInfo).emailFinder;
    expect(await info(testDeps())).toBe(false);
    expect(await info(testDeps({ emailFinder: () => ({ find: async () => null }) as never }))).toBe(true);
  });

  it("signs in with the right passcode and out again", async () => {
    const visitor = new Visitor(testDeps(), "198.51.100.1");
    const guest = ((await (await visitor.call(session, "/api/session")).json()) as SessionInfo).workspace;

    const res = await signIn(visitor, PASSCODE);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ signedIn: true, workspace: "nappr" });
    expect(res.headers.getSetCookie().some((c) => c.startsWith("daybook_session=") && c.includes("HttpOnly"))).toBe(true);
    expect(((await (await visitor.call(session, "/api/session")).json()) as SessionInfo).signedIn).toBe(true);

    const out = await visitor.call(session, "/api/session", { method: "DELETE" });
    expect(await out.json()).toMatchObject({ signedIn: false, workspace: guest });
    expect(((await (await visitor.call(session, "/api/session")).json()) as SessionInfo).signedIn).toBe(false);
  });

  it("rejects a wrong passcode with 401", async () => {
    const res = await signIn(new Visitor(testDeps(), "198.51.100.2"), "nope");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: "invalid_credentials", message: expect.any(String) } });
  });

  it("throttles repeated failures per IP, even for the right passcode", async () => {
    const visitor = new Visitor(testDeps(), "198.51.100.3");
    for (let i = 0; i < 5; i++) expect((await signIn(visitor, `guess-${i}`)).status).toBe(401);
    const blocked = await signIn(visitor, PASSCODE);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await signIn(new Visitor(testDeps(), "198.51.100.4"), PASSCODE)).status).toBe(200);
  });

  it("ignores a forged or expired session cookie", async () => {
    const deps = testDeps();
    const visitor = new Visitor(deps, "198.51.100.5");
    await signIn(visitor, PASSCODE);
    const [expires, mac] = visitor.cookieHeader().match(/daybook_session=([^;]+)/)![1].split(".");
    const forged = `daybook_session=${Number(expires) + 3600}.${mac}`;
    const res = await new Visitor(deps).call(session, "/api/session", { headers: { cookie: forged } });
    expect(((await res.json()) as SessionInfo).signedIn).toBe(false);

    const later = new Visitor({ ...deps, now: () => new Date((Number(expires) + 1) * 1000) });
    const stale = await later.call(session, "/api/session", { headers: { cookie: visitor.cookieHeader() } });
    expect(((await stale.json()) as SessionInfo).signedIn).toBe(false);
  });

  it("has no private mode in production without a passcode", async () => {
    const visitor = new Visitor(testDeps({ config: { sessionSecret: "s", localDev: false, ...DEFAULT_AI_LIMITS } }), "198.51.100.6");
    expect(((await (await visitor.call(session, "/api/session")).json()) as SessionInfo).privateAvailable).toBe(false);
    expect((await signIn(visitor, "daybook-dev")).status).toBe(403);
  });

  it("accepts daybook-dev only in local dev with no passcode configured", async () => {
    const dev = new Visitor(testDeps({ config: { sessionSecret: "s", localDev: true, ...DEFAULT_AI_LIMITS } }), "198.51.100.7");
    expect((await signIn(dev, "daybook-dev")).status).toBe(200);
    const devWithPasscode = new Visitor(testDeps({ config: { loginEmail: "demo@nappr.test", passcode: PASSCODE, sessionSecret: "s", localDev: true, ...DEFAULT_AI_LIMITS } }), "198.51.100.8");
    expect((await signIn(devWithPasscode, "daybook-dev")).status).toBe(401);
  });

  it("validates the body", async () => {
    const visitor = new Visitor(testDeps(), "198.51.100.9");
    expect((await visitor.call(session, "/api/session", jsonInit("POST", {}))).status).toBe(400);
    const badJson = await visitor.call(session, "/api/session", { method: "POST", body: "{" });
    expect(await badJson.json()).toMatchObject({ error: { code: "invalid_json" } });
    const put = await visitor.call(session, "/api/session", { method: "PUT" });
    expect(put.status).toBe(405);
    expect(put.headers.get("allow")).toBe("GET, POST, DELETE");
  });
});
