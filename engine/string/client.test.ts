import type { Browser } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import type { StringCall } from "../../shared/types";
import { MemoryStore } from "../store";
import { StringBudgetError, StringKeyRequiredError } from "../types";
import { createStringClient, isSearchLink, StringOfflineError } from "./client";

const KEY = "test-key-never-printed-123";

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** A fake `fetch` that answers from a queue (the last answer repeats) and records what was sent. */
function fakeFetch(...answers: Array<Response | Error>) {
  const sent: Sent[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : {},
    });
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    if (answer instanceof Error) throw answer;
    // A fresh Response each time: a clone() would tee the body, and cancelling one tee branch never settles.
    return new Response(await answer.clone().text(), { status: answer.status, headers: answer.headers });
  }) as typeof fetch;
  return { impl, sent };
}

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers: { "x-status-code": "200", ...headers } });
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });

const noSleep = { sleep: async () => undefined };

function collect(client: ReturnType<typeof createStringClient>): StringCall[] {
  const calls: StringCall[] = [];
  client.onCall((c) => calls.push(c));
  return calls;
}

describe("fetch", () => {
  it("sends no Authorization header at all in keyless mode and reads String's headers", async () => {
    const { impl, sent } = fakeFetch(
      html("<html>ok</html>", {
        "x-final-url": "https://www.dayuse.com/s/x?page=1",
        "x-billed-request-type": "request_standard",
        "x-keyless-credits-remaining": "97",
      }),
    );
    const client = createStringClient({ fetchImpl: impl }, noSleep);
    const calls = collect(client);
    const res = await client.fetch({ url: "https://www.dayuse.com/s/x?page=1" });

    expect(sent[0].url).toBe("https://request.usestring.ai/v1/fetch");
    expect(sent[0].headers).not.toHaveProperty("Authorization");
    expect(sent[0].body).toEqual({ url: "https://www.dayuse.com/s/x?page=1", format: "raw" });
    expect(res).toMatchObject({ ok: true, status: 200, body: "<html>ok</html>", cached: false });
    expect(res.finalUrl).toBe("https://www.dayuse.com/s/x?page=1");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ surface: "fetch", ok: true, keyless: true, credits: 1, cached: false, httpStatus: 200 });
    expect(client.hasKey).toBe(false);
    expect(client.budgetRemaining()).toBe(59);
  });

  it("sends the key as a Bearer header and never puts it in a call record", async () => {
    const { impl, sent } = fakeFetch(new Response("nope", { status: 401 }));
    const client = createStringClient({ apiKey: KEY, fetchImpl: impl }, noSleep);
    const calls = collect(client);
    const res = await client.fetch({ url: "https://example.com", format: "markdown" });

    expect(sent[0].headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(res.ok).toBe(false);
    expect(res.body).toBe("");
    expect(calls[0]).toMatchObject({ ok: false, httpStatus: 401, error: "HTTP 401", keyless: false });
    expect(JSON.stringify(calls)).not.toContain(KEY);
    expect(sent).toHaveLength(1);
  });

  it("treats a destination error inside a 200 as a failure and does not cache it", async () => {
    const store = new MemoryStore();
    const { impl } = fakeFetch(html("blocked", { "x-status-code": "403" }));
    const client = createStringClient({ fetchImpl: impl, store }, noSleep);
    const calls = collect(client);
    const res = await client.fetch({ url: "https://example.com" });
    expect(res).toMatchObject({ ok: false, status: 403, body: "" });
    expect(calls[0].error).toBe("destination answered 403");
    expect(await store.list("raw/")).toEqual([]);
  });

  it("unwraps the json format envelope", async () => {
    const { impl } = fakeFetch(json({ statusCode: 200, headers: {}, data: { a: 1 }, finalUrl: "https://x.test/final" }));
    const client = createStringClient({ fetchImpl: impl }, noSleep);
    const res = await client.fetch({ url: "https://x.test", format: "json" });
    expect(res).toMatchObject({ ok: true, json: { a: 1 }, finalUrl: "https://x.test/final", body: "" });
  });

  it("needs a key for jsonSchema extraction", async () => {
    const client = createStringClient({ fetchImpl: fakeFetch(html("")).impl }, noSleep);
    await expect(client.fetch({ url: "https://x.test", format: "json", jsonSchema: {} })).rejects.toBeInstanceOf(
      StringKeyRequiredError,
    );
  });
});

describe("cache", () => {
  it("serves a repeated request from the store for free, and `fresh` bypasses it", async () => {
    const store = new MemoryStore();
    const { impl, sent } = fakeFetch(html("<p>v1</p>"));
    const client = createStringClient({ fetchImpl: impl, store }, noSleep);
    const calls = collect(client);

    await client.fetch({ url: "https://a.test/" });
    const again = await client.fetch({ url: "https://a.test/" });
    expect(again).toMatchObject({ ok: true, body: "<p>v1</p>", cached: true });
    expect(sent).toHaveLength(1);
    expect(calls[1]).toMatchObject({ cached: true, credits: 0, ok: true });

    const keys = await store.list("raw/");
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^raw\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{40}$/);

    await client.fetch({ url: "https://a.test/", fresh: true });
    expect(sent).toHaveLength(2);
  });

  it("keys the cache on surface and the whole normalized request", async () => {
    const store = new MemoryStore();
    const { impl, sent } = fakeFetch(html("x"));
    const client = createStringClient({ fetchImpl: impl, store }, noSleep);
    await client.fetch({ url: "https://a.test/" });
    await client.fetch({ url: "https://a.test/", format: "markdown" });
    expect(sent).toHaveLength(2);
  });

  it("never touches the network offline: cache hits work, misses fail", async () => {
    const store = new MemoryStore();
    const online = createStringClient({ fetchImpl: fakeFetch(html("cached page")).impl, store }, noSleep);
    await online.fetch({ url: "https://a.test/" });

    const { impl, sent } = fakeFetch(html("network"));
    const offline = createStringClient({ fetchImpl: impl, store, offline: true }, noSleep);
    const calls = collect(offline);
    expect((await offline.fetch({ url: "https://a.test/" })).body).toBe("cached page");
    expect(await offline.fetch({ url: "https://b.test/" })).toMatchObject({ ok: false, body: "" });
    expect((await offline.search({ query: "q" })).ok).toBe(false);
    expect(sent).toHaveLength(0);
    expect(calls.map((c) => c.ok)).toEqual([true, false, false]);
    await expect(
      createStringClient({ apiKey: KEY, offline: true }).browser({ label: "x" }, async () => 1),
    ).rejects.toBeInstanceOf(StringOfflineError);
  });
});

describe("budget", () => {
  it("throws before a call that would exceed the budget; cached hits stay free", async () => {
    const store = new MemoryStore();
    const { impl, sent } = fakeFetch(json({ results: [], zeroResults: true }));
    const client = createStringClient({ fetchImpl: impl, store, budgetCredits: 6 }, noSleep);
    await client.search({ query: "one" });
    expect(client.budgetRemaining()).toBe(1);
    await expect(client.search({ query: "two" })).rejects.toBeInstanceOf(StringBudgetError);
    expect(sent).toHaveLength(1);
    await expect(client.search({ query: "one" })).resolves.toMatchObject({ cached: true });
  });

  it("respects String's own count of the keyless allowance", async () => {
    const { impl } = fakeFetch(html("x", { "x-keyless-credits-remaining": "3" }));
    const client = createStringClient({ fetchImpl: impl }, noSleep);
    await client.fetch({ url: "https://a.test/" });
    expect(client.budgetRemaining()).toBe(3);
    await expect(client.search({ query: "q" })).rejects.toBeInstanceOf(StringBudgetError);
  });
});

describe("retries", () => {
  it("retries 429 and 5xx with backoff, honouring Retry-After", async () => {
    const sleep = vi.fn(async () => undefined);
    const { impl, sent } = fakeFetch(
      new Response("", { status: 503 }),
      new Response("", { status: 429, headers: { "retry-after": "2" } }),
      html("finally"),
    );
    const client = createStringClient({ fetchImpl: impl }, { sleep });
    const res = await client.fetch({ url: "https://a.test/" });
    expect(res.body).toBe("finally");
    expect(sent).toHaveLength(3);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1000, 2000]);
  });

  it("does not retry other 4xx, or a used-up keyless allowance", async () => {
    const bad = fakeFetch(new Response("", { status: 400 }));
    await createStringClient({ fetchImpl: bad.impl }, noSleep).fetch({ url: "https://a.test/" });
    expect(bad.sent).toHaveLength(1);

    const limit = fakeFetch(new Response("", { status: 429, headers: { "x-keyless-requests-remaining": "0" } }));
    const client = createStringClient({ fetchImpl: limit.impl }, noSleep);
    const calls = collect(client);
    await client.fetch({ url: "https://a.test/" });
    expect(limit.sent).toHaveLength(1);
    expect(calls[0].error).toBe("HTTP 429: keyless daily allowance used up");
  });

  it("does not retry a 429 whose body says the keyless allowance is exhausted, and spends nothing after it", async () => {
    const sleep = vi.fn(async () => undefined);
    const limit = fakeFetch(
      new Response(JSON.stringify({ error: { code: "keyless_quota_exhausted" } }), {
        status: 429,
        headers: { "retry-after": "10" },
      }),
    );
    const client = createStringClient({ fetchImpl: limit.impl }, { sleep });
    const calls = collect(client);
    await client.fetch({ url: "https://a.test/" });
    expect(limit.sent).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(calls[0].error).toBe("HTTP 429: keyless daily allowance used up");
    expect(client.budgetRemaining()).toBe(0);
  });

  it("still retries an ordinary 429 without a key", async () => {
    const { impl, sent } = fakeFetch(new Response("slow down", { status: 429 }), html("ok"));
    const res = await createStringClient({ fetchImpl: impl }, noSleep).fetch({ url: "https://a.test/" });
    expect(res.body).toBe("ok");
    expect(sent).toHaveLength(2);
  });

  it("gives up after two retries on network errors and reports a failed call", async () => {
    const { impl, sent } = fakeFetch(new TypeError(`fetch failed for Bearer ${KEY}`));
    const client = createStringClient({ apiKey: KEY, fetchImpl: impl }, noSleep);
    const calls = collect(client);
    const res = await client.fetch({ url: "https://a.test/" });
    expect(res.ok).toBe(false);
    expect(sent).toHaveLength(3);
    expect(calls[0].ok).toBe(false);
    expect(calls[0].error).not.toContain(KEY);
  });
});

describe("search", () => {
  const results = {
    results: [
      { position: 1, title: "Day Use | Aliz Hotel", url: "https://www.alizhotel.com/day-use", displayUrl: "alizhotel.com", snippet: "Book a day room" },
      { position: 2, title: "No url", snippet: "", displayUrl: "" },
    ],
    zeroResults: false,
  };

  it("maps results to hits and drops rows without a url", async () => {
    const { impl, sent } = fakeFetch(json(results));
    const client = createStringClient({ fetchImpl: impl }, noSleep);
    const res = await client.search({ query: '"Aliz Hotel" "day use"', country: "US", limit: 10 });
    expect(sent[0].url).toBe("https://request.usestring.ai/v1/search");
    expect(sent[0].body).toEqual({ query: '"Aliz Hotel" "day use"' });
    expect(res.hits).toEqual([
      { position: 1, title: "Day Use | Aliz Hotel", url: "https://www.alizhotel.com/day-use", displayUrl: "alizhotel.com", snippet: "Book a day room" },
    ]);
  });

  describe("redirect links", () => {
    const LINK = "https://request.usestring.ai/v1/search/link/v1.abc.def";
    const wrapped = {
      results: [
        { position: 1, title: "Rowan Fictitious - General Manager", url: LINK, displayUrl: "", snippet: "Aliz Hotel" },
        { position: 2, title: "Day Use | Aliz Hotel", url: "https://www.alizhotel.com/day-use", displayUrl: "alizhotel.com", snippet: "" },
      ],
    };
    const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

    it("replaces a String redirect link with the address it leads to, without the key, and caches that", async () => {
      const store = new MemoryStore();
      const { impl, sent } = fakeFetch(json(wrapped), redirect("https://www.linkedin.com/in/rowan-fictitious"));
      const client = createStringClient({ apiKey: KEY, fetchImpl: impl, store }, noSleep);
      const calls = collect(client);
      const res = await client.search({ query: "q" });
      expect(res.hits.map((h) => h.url)).toEqual(["https://www.linkedin.com/in/rowan-fictitious", "https://www.alizhotel.com/day-use"]);
      expect(sent).toHaveLength(2);
      expect(sent[1].url).toBe(LINK);
      expect(JSON.stringify(sent[1].headers)).not.toContain(KEY);
      // One billed call; following the link is not a String request.
      expect(calls).toHaveLength(1);
      const again = await client.search({ query: "q" });
      expect(again.cached).toBe(true);
      expect(again.hits[0].url).toBe("https://www.linkedin.com/in/rowan-fictitious");
      expect(sent).toHaveLength(2);
    });

    it("asks again when String says the link is not ready, two links at a time, and gives up when the wait is over", async () => {
      const three = { results: [1, 2, 3].map((n) => ({ position: n, title: `t${n}`, url: `${LINK}${n}`, displayUrl: "", snippet: "" })) };
      const busy = () => new Response('{"code":"challenge"}', { status: 503 });
      const { impl, sent } = fakeFetch(json(three), busy(), redirect("https://a.example/1"), redirect("https://a.example/2"), redirect("https://a.example/3"));
      const res = await createStringClient({ fetchImpl: impl }, noSleep).search({ query: "q" });
      expect(res.hits.map((h) => h.url).sort()).toEqual(["https://a.example/1", "https://a.example/2", "https://a.example/3"]);
      expect(sent).toHaveLength(5);

      const none = fakeFetch(json(three), busy(), busy(), busy());
      const kept = await createStringClient({ fetchImpl: none.impl }, noSleep).search({ query: "q", linkWaitMs: 0 });
      expect(kept.hits.every((h) => isSearchLink(h.url))).toBe(true);
      expect(none.sent).toHaveLength(1);
    });

    it.each([
      ["the link fails", new Error("socket hang up")],
      ["the link does not redirect", new Response("gone", { status: 410 })],
      ["the link leads to something that is not a web page", redirect("javascript:alert(1)")],
      ["the link leads to another redirect link", redirect("https://request.usestring.ai/v1/search/link/v1.x.y")],
    ])("keeps the link as it came when %s", async (_label, answer) => {
      const { impl } = fakeFetch(json(wrapped), answer);
      const res = await createStringClient({ fetchImpl: impl }, noSleep).search({ query: "q" });
      expect(res.ok).toBe(true);
      expect(res.hits[0].url).toBe(LINK);
      expect(isSearchLink(res.hits[0].url)).toBe(true);
    });

    it("follows nothing when no result is a redirect link", async () => {
      const { impl, sent } = fakeFetch(json(results));
      await createStringClient({ fetchImpl: impl }, noSleep).search({ query: "q" });
      expect(sent).toHaveLength(1);
    });
  });

  it("sends country and searchCount only with a key", async () => {
    const { impl, sent } = fakeFetch(json(results));
    await createStringClient({ apiKey: KEY, fetchImpl: impl }, noSleep).search({ query: "q", country: "US", limit: 20 });
    expect(sent[0].body).toEqual({ query: "q", country: "US", searchCount: 20 });
  });
});

describe("integration", () => {
  it("needs a key", async () => {
    const client = createStringClient({ fetchImpl: fakeFetch(json({})).impl }, noSleep);
    await expect(client.integration("googlehotels", "search", {})).rejects.toBeInstanceOf(StringKeyRequiredError);
  });

  it("posts the body to /integrations/{site}/{action} and counts the requests it billed", async () => {
    const envelope = {
      envelopeVersion: 1,
      data: [{ name: "Hotel A" }],
      failures: [],
      requests: [{ url: "", requestType: "request_standard" }, { url: "", requestType: "request_standard" }],
    };
    const { impl, sent } = fakeFetch(json(envelope));
    const client = createStringClient({ apiKey: KEY, fetchImpl: impl }, noSleep);
    const calls = collect(client);
    const res = await client.integration<{ name: string }[]>("googlehotels", "search", { query: "Penn Station" });
    expect(sent[0].url).toBe("https://request.usestring.ai/v1/integrations/googlehotels/search");
    expect(sent[0].body).toEqual({ query: "Penn Station" });
    expect(res).toMatchObject({ ok: true, status: 200, data: [{ name: "Hotel A" }] });
    expect(calls[0]).toMatchObject({ surface: "integration", target: "googlehotels/search", credits: 2 });
  });

  it("returns null data when every input failed", async () => {
    const { impl } = fakeFetch(json({ data: [], error: "Every input failed" }, 502));
    const res = await createStringClient({ apiKey: KEY, fetchImpl: impl }, noSleep).integration("g", "a", {});
    expect(res).toMatchObject({ ok: false, status: 502, data: null });
  });
});

describe("browser", () => {
  function fakeBrowser() {
    const page = { setDefaultTimeout: vi.fn(), setDefaultNavigationTimeout: vi.fn() };
    type Handler = (route: { request: () => { resourceType: () => string }; abort: (code?: string) => Promise<void>; fallback: () => Promise<void> }) => unknown;
    const routes: { pattern: string; handler: Handler }[] = [];
    const context = {
      pages: () => [page],
      route: vi.fn(async (pattern: string, handler: Handler) => {
        routes.push({ pattern, handler });
      }),
    };
    const browser = {
      newBrowserCDPSession: async () => ({
        send: async (method: string) => {
          expect(method).toBe("String.getSessionInfo");
          return { sessionId: "ses_1", watchUrl: "https://iad.browser.usestring.ai/watch/ses_1#t" };
        },
        detach: async () => undefined,
      }),
      contexts: () => [context],
      close: vi.fn(async () => undefined),
    };
    return { browser, page, context, routes };
  }

  it("never loads images, video or fonts, and lets everything the page needs through", async () => {
    const { browser, routes } = fakeBrowser();
    const { impl } = fakeFetch(json({ id: "lnk", type: "replay", url: "https://iad.browser.usestring.ai/replay/x" }, 201));
    const client = createStringClient({ apiKey: KEY, fetchImpl: impl }, { ...noSleep, connect: async () => browser as unknown as Browser });
    let routedBeforeUse = false;
    await client.browser({ label: "x" }, async () => {
      routedBeforeUse = routes.length === 1;
    });
    expect(routedBeforeUse).toBe(true);
    expect(routes[0].pattern).toBe("**/*");
    const decide = async (type: string) => {
      const abort = vi.fn(async () => undefined);
      const fallback = vi.fn(async () => undefined);
      await routes[0].handler({ request: () => ({ resourceType: () => type }), abort, fallback });
      return abort.mock.calls.length ? "blocked" : fallback.mock.calls.length ? "loaded" : "none";
    };
    for (const type of ["image", "media", "font"]) expect(await decide(type), type).toBe("blocked");
    for (const type of ["document", "script", "stylesheet", "xhr", "fetch", "websocket", "other"]) expect(await decide(type), type).toBe("loaded");
  });

  it("needs a key", async () => {
    await expect(createStringClient().browser({ label: "x" }, async () => 1)).rejects.toBeInstanceOf(
      StringKeyRequiredError,
    );
  });

  it("connects with options in the URL and the key in a header, reports the live view, and records a replay", async () => {
    const { browser, page } = fakeBrowser();
    const connect = vi.fn(async () => browser as unknown as Browser);
    const { impl, sent } = fakeFetch(json({ id: "lnk", type: "replay", url: "https://iad.browser.usestring.ai/replay/x" }, 201));
    const client = createStringClient({ apiKey: KEY, fetchImpl: impl }, { ...noSleep, connect });
    const calls = collect(client);
    const onSession = vi.fn();

    const result = await client.browser({ label: "HotelsByDay NYC listing", timeout: "4m", onSession }, async (s) => {
      expect(s.page).toBe(page);
      expect(s.sessionId).toBe("ses_1");
      return 42;
    });

    expect(result).toBe(42);
    const [endpoint, options] = connect.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    const url = new URL(endpoint);
    expect(url.origin + url.pathname).toBe("wss://browser.usestring.ai/v1/connect");
    expect(url.searchParams.get("timeout")).toBe("4m");
    expect(url.searchParams.get("record")).toBe("true");
    expect(endpoint).not.toContain(KEY);
    expect(options.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(onSession).toHaveBeenCalledWith({ sessionId: "ses_1", watchUrl: "https://iad.browser.usestring.ai/watch/ses_1#t" });
    expect(browser.close).toHaveBeenCalledOnce();
    expect(sent[0].url).toBe("https://browser.usestring.ai/v1/sessions/ses_1/links");
    expect(sent[0].body).toEqual({ type: "replay" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      surface: "browser",
      target: "HotelsByDay NYC listing",
      ok: true,
      sessionId: "ses_1",
      replayUrl: "https://iad.browser.usestring.ai/replay/x",
      credits: 10,
    });
    expect(JSON.stringify(calls)).not.toContain(KEY);
  });

  it("closes the browser and reports the error when the step fails; a missing replay does not matter", async () => {
    const { browser } = fakeBrowser();
    const { impl } = fakeFetch(new Response("", { status: 500 }));
    const client = createStringClient(
      { apiKey: KEY, fetchImpl: impl },
      { ...noSleep, connect: async () => browser as unknown as Browser },
    );
    const calls = collect(client);
    await expect(
      client.browser({ label: "BYHOURS" }, async () => {
        throw new Error("Timeout 30000ms exceeded");
      }),
    ).rejects.toThrow("Timeout");
    expect(browser.close).toHaveBeenCalledOnce();
    expect(calls[0]).toMatchObject({ ok: false, error: "Timeout 30000ms exceeded", sessionId: "ses_1" });
    expect(calls[0].replayUrl).toBeUndefined();
  });
});
