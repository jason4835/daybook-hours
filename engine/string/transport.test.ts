import http from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_HEADER_BYTES, wideFetch } from "./transport";

/** A local server that answers like String Fetch with a key: the target's huge headers passed through. */
let server: http.Server;
let base: string;
const seen: { method?: string; headers: http.IncomingHttpHeaders; body: string }[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      seen.push({ method: req.method, headers: req.headers, body });
      if (req.url === "/slow") return; // never answers
      if (req.url === "/empty") {
        res.writeHead(204).end();
        return;
      }
      if (req.url === "/gzip" || req.url === "/br") {
        const packed = req.url === "/gzip" ? gzipSync("<html>packed</html>") : brotliCompressSync("<html>packed</html>");
        res.writeHead(200, { "content-encoding": req.url === "/gzip" ? "gzip" : "br", "content-length": packed.length });
        res.end(packed);
        return;
      }
      if (req.url === "/broken-gzip") {
        res.writeHead(200, { "content-encoding": "gzip" });
        res.end("not gzip at all");
        return;
      }
      const status = req.url === "/refused" ? 429 : 200;
      res.writeHead(status, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `default-src ${"https://cdn.example.test ".repeat(1000)}`, // about 25 KB
        "x-final-url": "https://hotel.example.test/",
        "set-cookie": ["a=1", "b=2"],
      });
      res.end("<html>day rooms</html>");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("wideFetch", () => {
  it("reads a response whose headers are too large for the built-in fetch", async () => {
    await expect(fetch(`${base}/page`)).rejects.toThrow();
    const res = await wideFetch(`${base}/page`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test" },
      body: JSON.stringify({ url: "https://hotel.example.test/" }),
    });
    expect(res.status).toBe(200);
    expect(res.ok).toBe(true);
    expect(res.headers.get("x-final-url")).toBe("https://hotel.example.test/");
    expect(res.headers.get("content-security-policy")!.length).toBeGreaterThan(16 * 1024);
    expect(res.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(await res.text()).toBe("<html>day rooms</html>");
    const sent = seen.at(-1)!;
    expect(sent).toMatchObject({ method: "POST", body: '{"url":"https://hotel.example.test/"}' });
    expect(sent.headers).toMatchObject({ authorization: "Bearer test", "content-type": "application/json" });
    // Naming any encoding, even identity, makes String return the target's bytes still compressed.
    expect(sent.headers["accept-encoding"]).toBeUndefined();
    expect(MAX_HEADER_BYTES).toBeGreaterThan(64 * 1024);
  });

  it("passes error statuses through with their headers and body", async () => {
    const res = await wideFetch(`${base}/refused`, { method: "POST", body: "{}" });
    expect(res.status).toBe(429);
    expect(res.ok).toBe(false);
    expect(await res.text()).toContain("day rooms");
  });

  it.each(["/gzip", "/br"])("decodes a body that arrives compressed (%s)", async (path) => {
    const res = await wideFetch(`${base}${path}`, { headers: { "Accept-Encoding": "gzip" } });
    expect(await res.text()).toBe("<html>packed</html>");
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("content-length")).toBeNull();
    expect(seen.at(-1)!.headers["accept-encoding"]).toBeUndefined();
  });

  it("rejects a body that claims an encoding it is not in", async () => {
    await expect(wideFetch(`${base}/broken-gzip`)).rejects.toThrow();
  });

  it("handles a response with no body", async () => {
    const res = await wideFetch(`${base}/empty`);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("rejects when the signal times out or the server is unreachable", async () => {
    await expect(wideFetch(`${base}/slow`, { signal: AbortSignal.timeout(50) })).rejects.toThrow();
    await expect(wideFetch("http://127.0.0.1:1/nothing")).rejects.toThrow();
  });

  it("refuses a body it cannot send", async () => {
    await expect(wideFetch(`${base}/page`, { method: "POST", body: new Uint8Array(2) })).rejects.toThrow(/string bodies/);
  });
});
