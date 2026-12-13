/**
 * The UI's HTTP layer against a stubbed fetch: which request each call makes, how every kind of failure becomes an
 * ApiError a screen can explain, and the draft stream read event by event.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, exportCsvUrl, request, streamDraft } from "./client";

afterEach(() => vi.unstubAllGlobals());

type Call = [string, RequestInit];
function stubFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => respond(url, init));
  vi.stubGlobal("fetch", fetchMock);
  return { calls: () => fetchMock.mock.calls as unknown as Call[] };
}
const ok = (body: unknown, status = 200) => Response.json(body, { status });

describe("request", () => {
  it("sends JSON with the session cookie and parses JSON back", async () => {
    const f = stubFetch(() => ok({ name: "Jared" }));
    expect(await api.saveSettings({ name: "Jared" } as never)).toEqual({ name: "Jared" });
    const [url, init] = f.calls()[0];
    expect(url).toBe("/api/settings");
    expect(init).toMatchObject({ method: "PUT", credentials: "same-origin", body: '{"name":"Jared"}' });
    expect(init.headers).toMatchObject({ Accept: "application/json", "Content-Type": "application/json" });
  });

  it("lets the browser set the content type of a form upload", async () => {
    const f = stubFetch(() => ok({ mode: "private" }));
    await api.uploadInventory(new File(["a"], "h.csv"), new File(["b"], "r.csv"));
    const [, init] = f.calls()[0];
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.headers).not.toHaveProperty("Content-Type");
  });

  it("answers nothing for 204", async () => {
    stubFetch(() => new Response(null, { status: 204 }));
    expect(await api.revokeSheet("aliz")).toBeUndefined();
  });

  it("calls a public day sheet without the session cookie", async () => {
    const f = stubFetch(() => ok({ ok: true }));
    await api.replyToSheet("tok/en", { hours: [9, 10] } as never);
    const [url, init] = f.calls()[0];
    expect(url).toBe("/api/d/tok%2Fen/reply");
    expect(init.credentials).toBe("omit");
  });

  it.each([
    ["the server's own error", () => ok({ error: { code: "wrong_passcode", message: "That passcode is not right." } }, 401), 401, "wrong_passcode", "That passcode is not right.", false],
    ["an error body without code or message", () => new Response(JSON.stringify({ error: {} }), { status: 409, statusText: "Conflict", headers: { "content-type": "application/json" } }), 409, "error", "Conflict", false],
    ["JSON that does not parse", () => new Response("{oops", { status: 500, headers: { "content-type": "application/json" } }), 500, "http_500", "The server hit an error. Try again in a moment.", false],
    ["JSON without an error", () => ok({ nope: true }, 403), 403, "http_403", "Sign in with your email and password to continue.", false],
    ["a 404 page that is not JSON (no functions here)", () => new Response("<html>", { status: 404 }), 404, "not_json", "The Daybook API is not answering on this address yet.", true],
    ["a rate limit", () => new Response("slow down", { status: 429 }), 429, "http_429", "Too many requests in a short time. Wait a moment and try again.", false],
    ["a gateway timeout", () => new Response("", { status: 504 }), 504, "http_504", "The server hit an error. Try again in a moment.", true],
    ["a bad gateway", () => new Response("", { status: 502 }), 502, "http_502", "The server hit an error. Try again in a moment.", true],
    ["another client error", () => new Response("", { status: 400 }), 400, "http_400", "The request did not go through.", false],
    ["a 200 that is not JSON", () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }), 200, "not_json", "The Daybook API is not answering on this address yet.", true],
  ])("turns %s into an ApiError", async (_label, respond, status, code, message, unreachable) => {
    stubFetch(respond);
    const e = (await request("/x").catch((x: unknown) => x)) as ApiError;
    expect(e).toBeInstanceOf(ApiError);
    expect({ status: e.status, code: e.code, message: e.message, unreachable: e.unreachable }).toEqual({ status, code, message, unreachable });
  });

  it("turns a network failure into an unreachable ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    const e = (await api.summary().catch((x: unknown) => x)) as ApiError;
    expect(e).toMatchObject({ status: 0, code: "network" });
    expect(e.unreachable).toBe(true);
  });
});

describe("the api's paths", () => {
  it.each([
    [() => api.session(), "/api/session", undefined],
    [() => api.signIn({ email: "a@example.test", password: "pw" }), "/api/session", "POST"],
    [() => api.signOut(), "/api/session", "DELETE"],
    [() => api.lead("a/b"), "/api/leads/a%2Fb", undefined],
    [() => api.enrich("a"), "/api/leads/a/enrich", "POST"],
    [() => api.saveOutreach("a", { status: "approved" }), "/api/leads/a/outreach", "PUT"],
    [() => api.radar(), "/api/radar", undefined],
    [() => api.clock(), "/api/clock", undefined],
    [() => api.clock("18-22"), "/api/clock?hours=18-22", undefined],
    [() => api.sheet("a"), "/api/sheet/a", undefined],
    [() => api.shareSheet("a"), "/api/sheet/a/share", "POST"],
    [() => api.publicSheet("t"), "/api/d/t", undefined],
    [() => api.replies(), "/api/replies", undefined],
    [() => api.alerts(), "/api/alerts", undefined],
    [() => api.alerts("2026-12-01"), "/api/alerts?since=2026-12-01", undefined],
    [() => api.brief(), "/api/briefs/latest", undefined],
    [() => api.runs(), "/api/runs", undefined],
    [() => api.run("r 1"), "/api/runs/r%201", undefined],
    [() => api.startRun(), "/api/runs", "POST"],
    [() => api.inventory(), "/api/inventory", undefined],
    [() => api.settings(), "/api/settings", undefined],
    [() => api.lucy(), "/api/lucy", undefined],
    [() => api.askLucy("hi"), "/api/lucy", "POST"],
    [() => api.lucyStep({ turnId: "t" }), "/api/lucy/step", "POST"],
    [() => api.resetLucy(), "/api/lucy", "DELETE"],
    [() => api.removeLucyRoutine("r1"), "/api/lucy/routines/r1", "DELETE"],
  ] as const)("%#: %s", async (call, path, method) => {
    const f = stubFetch(() => ok({}));
    await call();
    expect(f.calls()[0][0]).toBe(path);
    expect(f.calls()[0][1].method).toBe(method);
  });

  it("builds the CSV export link", () => {
    expect(exportCsvUrl("all")).toBe("/api/export.csv?status=all");
    expect(exportCsvUrl("approved")).toBe("/api/export.csv?status=approved");
  });
});

describe("streamDraft", () => {
  const draft = { hotelId: "aliz", subject: "s", body: "b", status: "draft" };
  const sse = (chunks: string[]) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );

  it("passes each piece of text on and resolves with the saved draft, across chunk boundaries", async () => {
    const f = stubFetch(() =>
      sse(['event: delta\ndata: {"text":"Hel', 'lo "}\n\nevent: delta\ndata: {"text":"there"}\n\n', `event: done\ndata: ${JSON.stringify({ outreach: draft })}\n\n`]),
    );
    const seen: string[] = [];
    expect(await streamDraft("aliz", { contactId: "c1", onDelta: (t) => seen.push(t) })).toEqual(draft);
    expect(seen).toEqual(["Hello ", "there"]);
    expect(JSON.parse(String(f.calls()[0][1].body))).toEqual({ contactId: "c1" });
  });

  it("ignores a malformed or empty delta", async () => {
    stubFetch(() => sse(["event: delta\ndata: {nope\n\nevent: delta\ndata: {}\n\n", `event: done\ndata: ${JSON.stringify({ outreach: draft })}\n\n`]));
    const seen: string[] = [];
    await streamDraft("aliz", { onDelta: (t) => seen.push(t) });
    expect(seen).toEqual([]);
  });

  it("throws the stream's error event, or a default when it cannot be read", async () => {
    stubFetch(() => sse(['event: error\ndata: {"code":"budget","message":"No allowance left."}\n\n']));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ code: "budget", message: "No allowance left." });
    stubFetch(() => sse(["event: error\ndata: garbage\n\n"]));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ code: "draft_error", message: "Writing the draft failed." });
    stubFetch(() => sse(["event: error\ndata: {}\n\n"]));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ code: "draft_error" });
  });

  it("says so when the stream ends before the draft was saved", async () => {
    stubFetch(() => sse(['event: delta\ndata: {"text":"Hi"}\n\n']));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ code: "no_done" });
  });

  it("accepts a host that buffered the stream into JSON", async () => {
    stubFetch(() => ok({ outreach: draft }));
    expect(await streamDraft("aliz", {})).toEqual(draft);
    stubFetch(() => ok({ error: { message: "Nope." } }));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ code: "bad_draft", message: "Nope." });
    stubFetch(() => ok({}));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ message: "The draft came back empty." });
  });

  it("refuses a response with no body", async () => {
    stubFetch(() => new Response(null, { status: 200, headers: { "content-type": "text/event-stream" } }));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ code: "no_stream" });
  });

  it("turns an HTTP error, a network failure and an abort the way request does", async () => {
    stubFetch(() => ok({ error: { code: "guest_limit", message: "Used up." } }, 429));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ status: 429, code: "guest_limit" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    await expect(streamDraft("aliz", {})).rejects.toMatchObject({ code: "network" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new DOMException("aborted", "AbortError"))));
    const e = await streamDraft("aliz", {}).catch((x: unknown) => x);
    expect(e).not.toBeInstanceOf(ApiError);
    expect((e as Error).name).toBe("AbortError");
  });
});
