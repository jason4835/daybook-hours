/**
 * `fetch` for String's API with room for large response headers.
 *
 * With an API key, String Fetch passes the target site's own response headers through, and some sites send a
 * Content-Security-Policy of 20 KB or more (DayBreakHotels does). Node's built-in fetch rejects any response whose
 * headers pass 16 KB (UND_ERR_HEADERS_OVERFLOW) and has no option to raise that, so String calls go over node:https,
 * where the limit can be set per request. Covers what the client uses: a string body, headers, a signal, no redirects.
 *
 * node:https does not decompress, and String can hand back the target's bytes still compressed (it does when the
 * request names an Accept-Encoding, even "identity"), so no Accept-Encoding is sent and a body that arrives with a
 * Content-Encoding is decoded here.
 */
import http from "node:http";
import https from "node:https";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

/** Ten times the largest header block seen so far (24 KB). */
export const MAX_HEADER_BYTES = 256 * 1024;

const DECODERS: Record<string, (body: Buffer) => Buffer> = {
  gzip: gunzipSync,
  "x-gzip": gunzipSync,
  deflate: inflateSync,
  br: brotliDecompressSync,
};

export const wideFetch: typeof fetch = (input, init = {}) =>
  new Promise<Response>((resolve, reject) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const { body, signal } = init;
    if (body != null && typeof body !== "string") {
      reject(new TypeError("wideFetch sends string bodies only"));
      return;
    }
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    delete headers["accept-encoding"];
    if (body != null) headers["content-length"] = String(Buffer.byteLength(body));

    const request = (url.startsWith("http:") ? http : https).request(
      url,
      { method: init.method ?? "GET", headers, maxHeaderSize: MAX_HEADER_BYTES, signal: signal ?? undefined },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const out = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
              try {
                out.append(key, one);
              } catch {
                // A passed-through header that is not valid for `Headers` is dropped; String's own are plain ASCII.
              }
            }
          }
          const status = res.statusCode ?? 502;
          const empty = status === 204 || status === 205 || status === 304;
          try {
            let bytes: Buffer = Buffer.concat(chunks);
            const decode = DECODERS[(out.get("content-encoding") ?? "").trim().toLowerCase()];
            if (decode && bytes.length > 0) {
              bytes = decode(bytes);
              // The headers now describe the decoded body.
              out.delete("content-encoding");
              out.delete("content-length");
            }
            resolve(new Response(empty ? null : new Uint8Array(bytes), { status, statusText: res.statusMessage, headers: out }));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on("error", reject);
    request.end(body ?? undefined);
  });
