/** Day-sheet replies: public to send, signed-in only to read. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DaySheetLink, DaySheetResponse, LeadsResponse, RepliesResponse, Summary } from "../../../shared/api";
import { DAY_MASK, rangeMask } from "../../../shared/hours";
import type { DaySheetReply } from "../../../shared/types";
import type { ApiHandler } from "../lib/app";
import { API_KEYS } from "../lib/keys";
import { MAX_REPLIES, MAX_STORED_REPLIES } from "../lib/replies";
import { handle as reply } from "../day-sheet-reply";
import { handle as publicSheet } from "../day-sheet-public";
import { readBody } from "../lib/http";
import { handle as leads } from "../leads";
import { handle as replies } from "../replies";
import { handle as session } from "../session";
import { handle as sheet } from "../sheet";
import { handle as share } from "../sheet-share";
import { handle as summary } from "../summary";
import { jsonInit, PASSCODE, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

beforeEach(() => vi.clearAllMocks());

type Deps = ReturnType<typeof testDeps>;

const MORNING = rangeMask(7, 10);
const EVENING = rangeMask(18, 21);

async function get<T>(visitor: Visitor, handler: ApiHandler, path: string, params?: Record<string, string>) {
  const res = await visitor.call(handler, path, {}, params);
  return { res, body: (await res.json()) as T };
}

async function signedIn(deps: Deps, ip = "192.0.2.50") {
  const visitor = new Visitor(deps, ip);
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

async function shareAliz(nappr: Visitor): Promise<DaySheetLink> {
  return (await (await nappr.call(share, "/api/sheet/aliz/share", jsonInit("POST", {}), { hotelId: "aliz" })).json()) as DaySheetLink;
}

/** A hotel reader: a fresh visitor with no cookies. */
const send = (deps: Deps, token: string, body: unknown, ip = "198.51.100.20") =>
  new Visitor(deps, ip).call(reply, `/api/d/${token}/reply`, jsonInit("POST", body), { token });

describe("POST /api/d/:token/reply", () => {
  it("round trip: a cookieless reply reaches signed-in sessions only", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    const link = await shareAliz(nappr);

    const res = await send(deps, link.token, { hours: MORNING | EVENING, name: "  Maria  ", message: "Evenings work.\nCall me." });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.getSetCookie()).toEqual([]);

    const own = (await get<DaySheetResponse>(nappr, sheet, "/api/sheet/aliz", { hotelId: "aliz" })).body.replies;
    expect(own).toHaveLength(1);
    expect(own?.[0]).toMatchObject({
      hotelId: "aliz",
      hotelName: "Aliz Hotel Times Square",
      hours: MORNING | EVENING,
      name: "Maria",
      message: "Evenings work. Call me.",
      createdAt: "2026-12-11T15:00:00.000Z",
    });
    expect(own?.[0].id).toEqual(expect.any(String));

    const guest = new Visitor(deps);
    expect((await get<DaySheetResponse>(guest, sheet, "/api/sheet/aliz", { hotelId: "aliz" })).body.replies).toEqual([]);
    const denied = await guest.call(replies, "/api/replies");
    expect(denied.status).toBe(401);
    expect((await get<RepliesResponse>(nappr, replies, "/api/replies")).body.replies).toEqual(own);
  });

  it("stores only the shown hours and drops empty optional fields", async () => {
    const deps = testDeps();
    const link = await shareAliz(await signedIn(deps));
    const outside = 1 << 2; // 2am to 3am is never shown
    expect((await send(deps, link.token, { hours: MORNING | outside, name: " ", message: "" })).status).toBe(201);
    const [stored] = deps.store.data.get(API_KEYS.sheetReplies("aliz")) as DaySheetReply[];
    expect(stored.hours).toBe(MORNING);
    expect(stored.hours & ~DAY_MASK).toBe(0);
    expect(stored).not.toHaveProperty("name");
    expect(stored).not.toHaveProperty("message");
  });

  it("rejects bad hours, long or unknown fields and oversized bodies", async () => {
    const deps = testDeps();
    const link = await shareAliz(await signedIn(deps));
    for (const hours of [0, 1 << 2, 1.5, -1, 2 ** 24, "448", null, undefined]) {
      const res = await send(deps, link.token, { hours });
      expect(res.status, String(hours)).toBe(400);
      expect(await res.json(), String(hours)).toMatchObject({ error: { code: "bad_hours" } });
    }
    expect((await send(deps, link.token, { hours: MORNING, name: "x".repeat(81) })).status).toBe(400);
    expect((await send(deps, link.token, { hours: MORNING, message: "x".repeat(501) })).status).toBe(400);
    expect((await send(deps, link.token, { hours: MORNING, email: "a@b.c" })).status).toBe(400);
    expect((await send(deps, link.token, { hours: MORNING, message: "x".repeat(5000) })).status).toBe(413);
    // Trimmed lengths count: 80 characters inside spaces is fine.
    expect((await send(deps, link.token, { hours: MORNING, name: `  ${"x".repeat(80)}  ` })).status).toBe(201);
    expect(deps.store.data.get(API_KEYS.sheetReplies("aliz"))).toHaveLength(1);
  });

  it("404s unknown, malformed and revoked tokens, and revoking keeps earlier replies", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    const link = await shareAliz(nappr);
    expect((await send(deps, "x".repeat(32), { hours: MORNING })).status).toBe(404);
    expect((await send(deps, "short", { hours: MORNING })).status).toBe(404);
    expect((await send(deps, link.token, { hours: MORNING })).status).toBe(201);

    await nappr.call(share, "/api/sheet/aliz/share", { method: "DELETE" }, { hotelId: "aliz" });
    const gone = await send(deps, link.token, { hours: EVENING });
    expect(gone.status).toBe(404);
    expect(await gone.json()).toMatchObject({ error: { code: "not_found" } });
    expect(gone.headers.getSetCookie()).toEqual([]);
    const kept = (await get<DaySheetResponse>(nappr, sheet, "/api/sheet/aliz", { hotelId: "aliz" })).body.replies;
    expect(kept?.map((r) => r.hours)).toEqual([MORNING]);
  });

  it("keeps the first 20 per hotel and refuses the rest, so spam cannot push out a real reply", async () => {
    const deps = testDeps();
    const link = await shareAliz(await signedIn(deps));
    for (let i = 0; i < MAX_REPLIES + 5; i++) {
      deps.now = () => new Date(Date.UTC(2026, 11, 11, 15, i));
      const res = await send(deps, link.token, { hours: MORNING, message: `reply ${i}` });
      if (i < MAX_REPLIES) expect(res.status, `reply ${i}`).toBe(201);
      else {
        expect(res.status, `reply ${i}`).toBe(429);
        expect(await res.json()).toMatchObject({ error: { code: "reply_limit" } });
        expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      }
    }
    const stored = deps.store.data.get(API_KEYS.sheetReplies("aliz")) as DaySheetReply[];
    expect(stored).toHaveLength(MAX_REPLIES);
    expect(stored[0].message).toBe(`reply ${MAX_REPLIES - 1}`);
    expect(stored.at(-1)?.message).toBe("reply 0");

    // The cap is per 24 hours, so a spammer cannot lock the hotel out for good.
    deps.now = () => new Date(Date.UTC(2026, 11, 12, 15, 20));
    expect((await send(deps, link.token, { hours: EVENING, message: "next day" })).status).toBe(201);
    const after = deps.store.data.get(API_KEYS.sheetReplies("aliz")) as DaySheetReply[];
    expect(after).toHaveLength(MAX_REPLIES + 1);
    expect(after[0].message).toBe("next day");
    expect(after.at(-1)?.message).toBe("reply 0");
  });

  it(`bounds the stored list at ${MAX_STORED_REPLIES} and never drops the earliest ${MAX_REPLIES}`, async () => {
    const deps = testDeps();
    const link = await shareAliz(await signedIn(deps));
    const old = Array.from({ length: MAX_STORED_REPLIES }, (_, i) => ({
      id: `r${i}`,
      hotelId: "aliz",
      hotelName: "Aliz Hotel Times Square",
      hours: MORNING,
      message: `old ${MAX_STORED_REPLIES - 1 - i}`, // newest first, so "old 0" is last
      createdAt: new Date(Date.UTC(2026, 0, 1) + (MAX_STORED_REPLIES - i) * 60_000).toISOString(),
    }));
    deps.store.data.set(API_KEYS.sheetReplies("aliz"), old);
    expect((await send(deps, link.token, { hours: EVENING, message: "new" })).status).toBe(201);
    const stored = deps.store.data.get(API_KEYS.sheetReplies("aliz")) as DaySheetReply[];
    expect(stored).toHaveLength(MAX_STORED_REPLIES);
    expect(stored[0].message).toBe("new");
    expect(stored.slice(-MAX_REPLIES).map((r) => r.message)).toEqual(old.slice(-MAX_REPLIES).map((r) => r.message));
    expect(stored.map((r) => r.message)).not.toContain(`old ${MAX_REPLIES}`);
  });
});

describe("replies across hotels and on lead rows", () => {
  async function seeded() {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    const aliz = await shareAliz(nappr);
    const hilton = (await (
      await nappr.call(share, "/api/sheet/hilton-midtown/share", jsonInit("POST", {}), { hotelId: "hilton-midtown" })
    ).json()) as DaySheetLink;
    deps.now = () => new Date("2026-12-12T10:00:00.000Z");
    await send(deps, aliz.token, { hours: MORNING });
    deps.now = () => new Date("2026-12-12T11:00:00.000Z");
    await send(deps, hilton.token, { hours: EVENING });
    deps.now = () => new Date("2026-12-12T12:00:00.000Z");
    await send(deps, aliz.token, { hours: EVENING });
    return { deps, nappr };
  }

  it("GET /api/replies lists every reply newest first", async () => {
    const { nappr } = await seeded();
    const { body } = await get<RepliesResponse>(nappr, replies, "/api/replies");
    expect(body.replies.map((r) => [r.hotelId, r.createdAt])).toEqual([
      ["aliz", "2026-12-12T12:00:00.000Z"],
      ["hilton-midtown", "2026-12-12T11:00:00.000Z"],
      ["aliz", "2026-12-12T10:00:00.000Z"],
    ]);
  });

  it("puts the latest reply's hours on rows for signed-in sessions only", async () => {
    const { deps, nappr } = await seeded();
    const rows = (await get<LeadsResponse>(nappr, leads, "/api/leads")).body.leads;
    expect(rows.map((r) => [r.id, r.repliedHours])).toEqual([
      ["aliz", EVENING],
      ["hilton-midtown", EVENING],
    ]);
    const top = (await get<Summary>(nappr, summary, "/api/summary")).body.topLeads;
    expect(top.find((r) => r.id === "aliz")?.repliedHours).toBe(EVENING);

    const guest = new Visitor(deps);
    const guestRows = (await get<LeadsResponse>(guest, leads, "/api/leads")).body.leads;
    expect(guestRows.every((r) => !("repliedHours" in r))).toBe(true);
    const guestSummary = await (await guest.call(summary, "/api/summary")).text();
    expect(guestSummary).not.toContain("repliedHours");
    expect(deps.store.reads.filter((k) => k.startsWith("list:sheet-replies/"))).toHaveLength(2);
  });
});

describe("public /api/d/ route hygiene", () => {
  const noindex = (res: Response, label: string) => {
    expect(res.headers.get("x-robots-tag"), label).toBe("noindex, nofollow");
    expect(res.headers.get("cache-control"), label).toBe("private, no-store");
    expect(res.headers.getSetCookie(), label).toEqual([]);
  };

  it("sends noindex and no-store on every status, errors included", async () => {
    const deps = testDeps();
    const link = await shareAliz(await signedIn(deps));
    const { token } = link;
    const anon = new Visitor(deps, "198.51.100.30");
    const bad = await anon.call(reply, `/api/d/${token}/reply`, { method: "POST", body: "{not json" }, { token });
    expect(bad.status).toBe(400);
    noindex(bad, "400");
    const wrongMethod = await anon.call(reply, `/api/d/${token}/reply`, { method: "GET" }, { token });
    expect(wrongMethod.status).toBe(405);
    noindex(wrongMethod, "405 reply");
    const wrongMethod2 = await anon.call(publicSheet, `/api/d/${token}`, { method: "DELETE" }, { token });
    expect(wrongMethod2.status).toBe(405);
    noindex(wrongMethod2, "405 page");
    const big = await anon.call(reply, `/api/d/${token}/reply`, jsonInit("POST", { hours: MORNING, message: "x".repeat(5000) }), { token });
    expect(big.status).toBe(413);
    noindex(big, "413");

    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    deps.store.get = async () => {
      throw new Error("blobs down");
    };
    const broken = await anon.call(publicSheet, `/api/d/${token}`, {}, { token });
    expect(broken.status).toBe(500);
    noindex(broken, "500");
  });

  it("counts bytes, not characters, and refuses a declared oversize body before reading it", async () => {
    const deps = testDeps();
    const link = await shareAliz(await signedIn(deps));
    // 1400 euro signs: 1400 UTF-16 units but 4200 bytes, over the 4 KB limit.
    const res = await send(deps, link.token, { hours: MORNING, message: "€".repeat(1400) });
    expect(res.status).toBe(413);

    const declared = new Request("http://localhost/x", {
      method: "POST",
      headers: { "content-length": "999999" },
      body: new ReadableStream({
        pull() {
          throw new Error("the body must not be read");
        },
      }),
      duplex: "half",
    } as RequestInit);
    await expect(readBody(declared, 4096)).rejects.toMatchObject({ status: 413 });
    expect(await readBody(new Request("http://localhost/x", { method: "POST", body: "é" }), 2)).toBe("é");
    await expect(readBody(new Request("http://localhost/x", { method: "POST", body: "éé" }), 3)).rejects.toMatchObject({ status: 413 });
  });
});

describe("sharing at the same moment", () => {
  it("leaves exactly one public page, the one the link points at", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    const [a, b] = await Promise.all([shareAliz(nappr), shareAliz(nappr)]);
    const pages = [...deps.store.data.keys()].filter((k) => k.startsWith("sheets/"));
    const pointer = deps.store.data.get(API_KEYS.sheetLink("aliz")) as { token: string };
    expect(pages).toEqual([API_KEYS.sheet(pointer.token)]);
    expect(a.token).toBe(pointer.token);
    expect(b.token).toBe(pointer.token);
    await nappr.call(share, "/api/sheet/aliz/share", { method: "DELETE" }, { hotelId: "aliz" });
    expect([...deps.store.data.keys()].filter((k) => k.startsWith("sheet"))).toEqual([]);
  });
});
