import { describe, expect, it } from "vitest";
import { invoke, type ApiHandler } from "../lib/app";
import { json } from "../lib/http";
import { testDeps } from "./fakes";

// A returning guest: no cookie is set, so the response is cacheable.
const GUEST = `daybook_ws=g-${"0".repeat(32)}`;
const handler: ApiHandler = async () => json({ rows: [1, 2, 3] });
const get = (headers: Record<string, string> = {}, method = "GET") =>
  invoke(handler, new Request("https://example.com/api/x", { method, headers: { cookie: GUEST, ...headers } }), testDeps());

describe("ETag revalidation", () => {
  it("tags a GET's JSON and answers a matching If-None-Match with an empty 304", async () => {
    const first = await get();
    const etag = first.headers.get("etag")!;
    expect(first.status).toBe(200);
    expect(etag).toMatch(/^"[\w-]+"$/);
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    expect(await first.json()).toEqual({ rows: [1, 2, 3] });

    const again = await get({ "if-none-match": `W/${etag}` });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    expect(again.headers.get("etag")).toBe(etag);

    expect((await get({ "if-none-match": '"stale"' })).status).toBe(200);
  });

  it("leaves other methods uncached", async () => {
    const res = await get({}, "POST");
    expect(res.headers.get("etag")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});
