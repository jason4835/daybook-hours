/**
 * The production wiring the other API tests replace with fakes: the Blobs store, `productionDeps` (config from the
 * environment, the bundled seed, the background-crawl hand-off) and the functions' default exports. Netlify Blobs and
 * the file system are faked here, so nothing touches the network and private-data/ is never read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Dataset } from "../../../engine";
import { NOW, smallDataset } from "./builders";

// --- A Netlify Blobs store in memory, with etags and the conditional writes @netlify/blobs 11 offers. ---
const blobs = vi.hoisted(() => {
  const data = new Map<string, { value: string; etag: string }>();
  const reads: { key: string; consistency?: string }[] = [];
  let n = 0;
  const store = {
    async get(key: string, opts: { type: string; consistency?: string }) {
      reads.push({ key, consistency: opts.consistency });
      const found = data.get(key);
      return found ? JSON.parse(found.value) : null;
    },
    async setJSON(key: string, value: unknown, opts: { onlyIfNew?: boolean; onlyIfMatch?: string } = {}) {
      const found = data.get(key);
      if (opts.onlyIfNew && found) return { modified: false };
      if (opts.onlyIfMatch !== undefined && found?.etag !== opts.onlyIfMatch) return { modified: false };
      const etag = `"e${++n}"`;
      data.set(key, { value: JSON.stringify(value), etag });
      return { modified: true, etag };
    },
    async list({ prefix }: { prefix: string }) {
      return { blobs: [...data.keys()].filter((k) => k.startsWith(prefix)).reverse().map((key) => ({ key, etag: data.get(key)!.etag })) };
    },
    async delete(key: string) {
      data.delete(key);
    },
    async getWithMetadata(key: string, opts: { consistency?: string }) {
      reads.push({ key, consistency: opts.consistency });
      const found = data.get(key);
      return found ? { data: JSON.parse(found.value), etag: found.etag, metadata: {} } : null;
    },
  };
  return { data, reads, store, names: [] as string[] };
});
vi.mock("@netlify/blobs", () => ({
  getStore: (name: string) => {
    blobs.names.push(name);
    return blobs.store;
  },
}));

// --- Files: the seed is whatever a test puts here; private-data/ serves synthetic rows or fails, never the real CSVs. ---
const files = vi.hoisted(() => ({ seed: undefined as string | undefined, read: [] as string[], fakePrivate: null as Record<string, string> | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = async (path: unknown, ...rest: unknown[]) => {
    const p = String(path).replace(/\\/g, "/");
    files.read.push(p);
    if (p.includes("/private-data/")) {
      // Synthetic stand-ins only, by file name; the real files are never opened.
      const name = p.slice(p.lastIndexOf("/") + 1);
      if (files.fakePrivate?.[name] !== undefined) return files.fakePrivate[name];
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }
    if (p.endsWith("/seed/seed.json")) {
      if (files.seed === undefined) throw Object.assign(new Error("ENOENT: seed"), { code: "ENOENT" });
      return files.seed;
    }
    return (actual.readFile as (...args: unknown[]) => unknown)(path, ...rest);
  };
  return { ...actual, readFile, default: { ...actual, readFile } };
});

const BASE_ENV = {
  DAYBOOK_PASSCODE: "",
  DAYBOOK_SESSION_SECRET: "",
  NETLIFY_LOCAL: "",
  CONTEXT: "",
  STRING_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  HUNTER_API_KEY: "",
  DAYBOOK_EMAIL_MODE: "",
  RESEND_API_KEY: "",
  DAYBOOK_MAIL_FROM: "",
  WHOP_API_KEY: "",
  WHOP_COMPANY_ID: "",
  DAYBOOK_DAILY_CRAWL: "",
  DAYBOOK_REQUIRE_LOGIN: "",
};
function env(values: Record<string, string> = {}) {
  for (const [k, v] of Object.entries({ ...BASE_ENV, ...values })) vi.stubEnv(k, v);
}

beforeEach(() => {
  vi.resetModules();
  blobs.data.clear();
  blobs.reads.length = 0;
  files.seed = JSON.stringify(smallDataset());
  files.read.length = 0;
  files.fakePrivate = null;
  env();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("blobsStore", () => {
  it("reads the dataset and raw String responses eventually consistent, and everything a visitor writes strongly", async () => {
    const { blobsStore } = await import("../lib/store");
    const store = blobsStore();
    // Strong at the store level: `list` takes no per-call consistency, and must see keys written a moment ago.
    expect(blobs.names.at(-1)).toEqual({ name: "daybook", consistency: "strong" });
    await store.set("dataset/current", { a: 1 });
    await store.set("raw/string/abc", { b: 2 });
    await store.set("outreach/nappr/aliz", { c: 3 });
    expect(await store.get("dataset/current")).toEqual({ a: 1 });
    expect(await store.get("raw/string/abc")).toEqual({ b: 2 });
    expect(await store.get("outreach/nappr/aliz")).toEqual({ c: 3 });
    expect(await store.get("missing")).toBeNull();
    expect(blobs.reads.map((r) => `${r.key}:${r.consistency}`)).toEqual([
      "dataset/current:eventual",
      "raw/string/abc:eventual",
      "outreach/nappr/aliz:strong",
      "missing:strong",
    ]);
  });

  it("lists keys under a prefix in order and deletes", async () => {
    const { blobsStore } = await import("../lib/store");
    const store = blobsStore();
    for (const key of ["runs/b", "runs/a", "other/x"]) await store.set(key, 1);
    expect(await store.list("runs/")).toEqual(["runs/a", "runs/b"]);
    await store.delete("runs/a");
    expect(await store.list("runs/")).toEqual(["runs/b"]);
  });

  it("writes conditionally: only if new, and only if the version (ETag) still matches", async () => {
    const { blobsStore } = await import("../lib/store");
    const store = blobsStore();
    expect(await store.setIfAbsent!("k", { v: 1 })).toBe(true);
    expect(await store.setIfAbsent!("k", { v: 2 })).toBe(false);
    const found = await store.getVersioned!<{ v: number }>("k");
    expect(found?.value).toEqual({ v: 1 });
    expect(await store.setIfVersion!("k", { v: 3 }, found!.version)).toBe(true);
    expect(await store.setIfVersion!("k", { v: 4 }, found!.version)).toBe(false);
    expect(await store.get("k")).toEqual({ v: 3 });
    expect(await store.getVersioned!("nothing")).toBeNull();
    expect(blobs.reads.filter((r) => r.key === "k").every((r) => r.consistency === "strong")).toBe(true);
  });

  it("treats a blob without an ETag as unversioned", async () => {
    const { blobsStore } = await import("../lib/store");
    const store = blobsStore();
    const spy = vi.spyOn(blobs.store, "getWithMetadata").mockResolvedValueOnce({ data: { v: 1 }, etag: undefined, metadata: {} } as never);
    expect(await store.getVersioned!("k")).toBeNull();
    spy.mockRestore();
  });
});

describe("isLocalDev", () => {
  it("needs both NETLIFY_LOCAL=true and CONTEXT=dev", async () => {
    const { isLocalDev } = await import("../lib/deps");
    expect(isLocalDev({ NETLIFY_LOCAL: "true", CONTEXT: "dev" })).toBe(true);
    expect(isLocalDev({ NETLIFY_LOCAL: "true", CONTEXT: "production" })).toBe(false);
    expect(isLocalDev({ CONTEXT: "dev" })).toBe(false);
    expect(isLocalDev({})).toBe(false);
  });
});

describe("productionDeps", () => {
  it("reads its configuration from the environment, with everything optional off by default", async () => {
    const { productionDeps } = await import("../lib/deps");
    const deps = productionDeps();
    expect(deps.config).toMatchObject({ passcode: undefined, sessionSecret: undefined, localDev: false, stringApiKey: undefined });
    expect(deps.mailer.mode).toBe("preview");
    expect(deps.whop).toBeNull();
    expect(deps.llm("guest")).toBeNull();
    expect(deps.llmConfigured()).toBe(false);
    expect(deps.emailFinder()).toBeNull();
    expect(deps.stringClient().hasKey).toBe(false);
    expect(Math.abs(deps.now().getTime() - Date.now())).toBeLessThan(5_000);
  });

  it("turns on Claude, the email finder, String, live email and Whop only when their variables are set", async () => {
    env({
      DAYBOOK_SESSION_SECRET: "s3cret",
      ANTHROPIC_API_KEY: "test-not-a-key",
      STRING_ENRICH_KEY: "test-not-a-key",
      STRING_API_KEY: "test-not-a-key",
      DAYBOOK_EMAIL_MODE: "live",
      RESEND_API_KEY: "test-not-a-key",
      DAYBOOK_MAIL_FROM: "jared@nappr.example",
      WHOP_API_KEY: "test-not-a-key",
      WHOP_COMPANY_ID: "biz_test01",
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { productionDeps } = await import("../lib/deps");
    const deps = productionDeps();
    expect(deps.llmConfigured()).toBe(true);
    expect(deps.llm("member")).not.toBeNull();
    expect(deps.emailFinder()).not.toBeNull();
    expect(deps.stringClient(5).hasKey).toBe(true);
    expect(deps.mailer).toMatchObject({ mode: "live", from: "jared@nappr.example" });
    expect(deps.whop?.companyId).toBe("biz_test01");
    // Building all of that made no request.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the bundled seed once per instance", async () => {
    const { productionDeps } = await import("../lib/deps");
    const deps = productionDeps();
    const [a, b] = await Promise.all([deps.seed(), deps.seed()]);
    expect(a.snapshot.capturedAt).toBe(NOW.toISOString());
    expect(b).toBe(a);
    expect(await productionDeps().seed()).toBe(a);
    expect(files.read.filter((p) => p.endsWith("/seed/seed.json"))).toHaveLength(1);
  });

  it("serves an empty dataset when the seed is missing, and says so in the log", async () => {
    files.seed = undefined;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { productionDeps } = await import("../lib/deps");
    const seed: Dataset = await productionDeps().seed();
    expect(seed.snapshot.hotels).toEqual([]);
    expect(seed.leads).toEqual([]);
    expect(error).toHaveBeenCalledWith("seed/seed.json is missing or invalid:", expect.stringContaining("ENOENT"));
  });

  it("serves an empty dataset when the seed is not JSON", async () => {
    files.seed = "{ not json";
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { productionDeps } = await import("../lib/deps");
    expect((await productionDeps().seed()).snapshot.hotels).toEqual([]);
  });

  it("never looks for the private CSVs on a deployment, or locally once a passcode is set", async () => {
    const { productionDeps } = await import("../lib/deps");
    expect(await productionDeps().devPrivateInventory()).toBeNull();
    env({ NETLIFY_LOCAL: "true", CONTEXT: "dev", DAYBOOK_PASSCODE: "pass" });
    expect(await productionDeps().devPrivateInventory()).toBeNull();
    expect(files.read.some((p) => p.includes("private-data"))).toBe(false);
  });

  it("in local dev without a passcode, falls back quietly when the CSVs are not there, naming no file", async () => {
    env({ NETLIFY_LOCAL: "true", CONTEXT: "dev" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { productionDeps } = await import("../lib/deps");
    const deps = productionDeps();
    expect(deps.config.localDev).toBe(true);
    expect(deps.config.sessionSecret).toBeTruthy();
    expect(await deps.devPrivateInventory()).toBeNull();
    expect(await deps.devPrivateInventory()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/nyc_|\.csv/);
  });

  it("in local dev without a passcode, parses the CSVs once when they are there (synthetic rows here)", async () => {
    env({ NETLIFY_LOCAL: "true", CONTEXT: "dev" });
    files.fakePrivate = {
      "nyc_hotels.csv": "hotel_id,hotel_name,address,city,state,zip,latitude,longitude,google_rating,review_count,currency,source,listing_url\n9001,Fictional Harbor Hotel,1 Example St,Manhattan,NY,10018,40.754,-73.987,4.2,10,USD,HotelsByDay,\n",
      "nyc_hotel_rates.csv":
        "hotel_id,hotel_name,check_in_date,captured_at_utc,room_id,room_name,product_category,available_from_utc,available_to_utc,amount_available,rate_type,payment_type,currency,base_price,price,tax,service_fee,total_price,source\n" +
        "9001,Fictional,2026-12-12,2026-12-11T22:47:14.587415+00:00,1,Day use room,leisure,2026-12-12T15:00:00.000000Z,2026-12-12T21:00:00.000000Z,2,basic,pay_at_hotel,USD,150.00,150.00,20.00,0.00,170.00,HotelsByDay\n",
    };
    const { productionDeps } = await import("../lib/deps");
    const deps = productionDeps();
    const inventory = await deps.devPrivateInventory();
    expect(inventory?.mode).toBe("private");
    expect(inventory?.hotels.map((h) => h.name)).toEqual(["Fictional Harbor Hotel"]);
    expect(await deps.devPrivateInventory()).toBe(inventory);
    expect(files.read.filter((p) => p.includes("/private-data/"))).toHaveLength(2);
  });

  describe("startCrawl", () => {
    it("posts the run id to the background function with the internal token", async () => {
      env({ DAYBOOK_SESSION_SECRET: "s3cret" });
      const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
      vi.stubGlobal("fetch", fetchMock);
      const { productionDeps, internalToken, INTERNAL_HEADER } = await import("../lib/deps");
      const deps = productionDeps();
      await deps.startCrawl("run-1", "https://daybook.example");
      const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
      expect(String(url)).toBe("https://daybook.example/.netlify/functions/crawl-background");
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>)[INTERNAL_HEADER]).toBe(internalToken(deps.config));
      expect(JSON.parse(String(init.body))).toEqual({ runId: "run-1" });
    });

    it("refuses without a session secret, before any request", async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const { productionDeps } = await import("../lib/deps");
      await expect(productionDeps().startCrawl("run-1", "https://daybook.example")).rejects.toThrow(/DAYBOOK_SESSION_SECRET/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("throws when the background function does not accept the run", async () => {
      env({ DAYBOOK_SESSION_SECRET: "s3cret" });
      vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
      const { productionDeps } = await import("../lib/deps");
      await expect(productionDeps().startCrawl("run-1", "https://daybook.example")).rejects.toThrow(/answered 500/);
    });
  });
});

describe("default exports", () => {
  it("an API function answers through the production deps", async () => {
    const { default: clock } = await import("../clock");
    const open = await clock(new Request("http://localhost/api/clock"), { params: {}, ip: "203.0.113.1" } as never);
    expect(open.status).toBe(200);
    vi.stubEnv("DAYBOOK_REQUIRE_LOGIN", "1");
    const denied = await clock(new Request("http://localhost/api/clock"), { params: {}, ip: "203.0.113.1" } as never);
    expect(denied.status).toBe(401);
    vi.stubEnv("DAYBOOK_REQUIRE_LOGIN", "");
    const { default: session } = await import("../session");
    const res = await session(new Request("http://localhost/api/session"), { params: {}, ip: "203.0.113.1" } as never);
    expect(res.status).toBe(200);
    // A first visit gets a guest workspace cookie.
    expect(res.headers.get("set-cookie")).toMatch(/^daybook_ws=g-[0-9a-f]{32};/);
  });

  it("whop-drain returns quietly while Whop is not configured", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { default: drain } = await import("../whop-drain");
    await drain();
    expect(log).not.toHaveBeenCalled();
  });

  it("whop-drain logs the counts when it did something", async () => {
    env({ DAYBOOK_SESSION_SECRET: "s3cret", WHOP_API_KEY: "test-not-a-key", WHOP_COMPANY_ID: "biz_test01" });
    blobs.data.set("whop/outbox/daybook_old", {
      value: JSON.stringify({ eventId: "daybook_old", hotelId: "aliz", stage: "qualified", createdAt: "2026-01-01T00:00:00.000Z", status: "delivered", attempts: 1, nextAttemptAt: "2026-01-01T00:00:00.000Z", doneAt: "2026-01-01T00:00:00.000Z" }),
      etag: '"e0"',
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { default: drain } = await import("../whop-drain");
    await drain();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"pruned":1'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cron-weekly saves a brief for the current week", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { default: weekly } = await import("../cron-weekly");
    await weekly();
    expect([...blobs.data.keys()].some((k) => k.startsWith("briefs/"))).toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^Weekly brief for \d{4}-\d{2}-\d{2} saved$/));
  });

  it("cron-daily queues a crawl against the site's URL", async () => {
    env({ DAYBOOK_SESSION_SECRET: "s3cret" });
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { default: daily } = await import("../cron-daily");
    await daily(new Request("http://localhost/.netlify/functions/cron-daily"), { site: { url: "https://daybook.example" } } as never);
    expect(String((fetchMock.mock.calls[0] as unknown as [URL])[0])).toBe("https://daybook.example/.netlify/functions/crawl-background");
  });

  it("cron-daily falls back to the request's origin without a site URL", async () => {
    env({ DAYBOOK_SESSION_SECRET: "s3cret" });
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { default: daily } = await import("../cron-daily");
    await daily(new Request("https://preview.daybook.example/.netlify/functions/cron-daily"), {} as never);
    expect(String((fetchMock.mock.calls[0] as unknown as [URL])[0])).toBe("https://preview.daybook.example/.netlify/functions/crawl-background");
  });

  it("crawl-background ignores a call without the internal token", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { default: background } = await import("../crawl-background");
    await background(new Request("http://localhost/.netlify/functions/crawl-background", { method: "POST", body: "{}" }));
    expect(warn).toHaveBeenCalledWith("crawl-background: ignored a call without the internal token");
  });
});
