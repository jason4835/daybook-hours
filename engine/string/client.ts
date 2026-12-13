/**
 * The one door to the web. Fetch, Search and Site integrations over String's Web Access API, and String Browser
 * sessions over CDP. Shapes follow reference/string-openapi.json and the docs at docs.usestring.ai.
 *
 * Every call is cached per UTC day in the Store, counted against a credit budget, and reported to `onCall`
 * listeners as a StringCall. The API key only ever travels in the Authorization header: it is never put in a
 * StringCall, an error message or the cache.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Browser, BrowserContext } from "playwright-core";
import type { StringCall, StringSurface } from "../../shared/types";
import {
  KEYS,
  StringBudgetError,
  StringKeyRequiredError,
  type StringBrowserOptions,
  type StringBrowserSession,
  type StringClient,
  type StringClientOptions,
  type StringFetchRequest,
  type StringFetchResult,
  type StringIntegrationResult,
  type StringSearchHit,
  type StringSearchRequest,
  type StringSearchResult,
} from "../types";
import { scrubCommissionDeep } from "./scrub";
import { connectOverCDP, connectUrl, createReplayLink, readSessionInfo, type ConnectFn } from "./browser";
import { wideFetch } from "./transport";

export const STRING_API = "https://request.usestring.ai/v1";

const REQUEST_TIMEOUT_MS = 45_000;
/** Integrations are synchronous and may make many requests (googlehotels/search: up to 19 per page). */
const INTEGRATION_TIMEOUT_MS = 120_000;
const RETRY_DELAYS_MS = [1_000, 3_000];
const MAX_RETRY_AFTER_MS = 10_000;

/**
 * Budget units. These are String's keyless credit prices (get-started/authentication#without-a-key): a plain fetch
 * costs 1, a search or a browser-rendered fetch 5. With a key String bills in dollars, so the same scale is used as
 * this client's own unit and one budget works in both modes. Integrations cost the requests they report; a browser
 * session (billed by time and bandwidth) is counted as a flat 10.
 */
export const CREDITS = { fetch: 1, renderedFetch: 5, search: 5, integrationEstimate: 5, browserSession: 10 } as const;

/** Thrown by `browser()` in offline mode: a live session cannot be served from the cache. */
export class StringOfflineError extends Error {
  constructor(what: string) {
    super(`${what} is not available offline`);
    this.name = "StringOfflineError";
  }
}

/** Seams for tests. Production code never passes these. */
export interface ClientInternals {
  sleep?: (ms: number) => Promise<void>;
  connect?: ConnectFn;
  now?: () => Date;
}

type Stored<T> = Omit<T, "cached" | "ms">;

interface Parsed<T> {
  value: Stored<T>;
  ok: boolean;
  httpStatus: number;
  credits: number;
  bytes: number;
  error?: string;
}

interface Exchange<T> {
  surface: StringSurface;
  target: string;
  /** Normalized request: the cache key is computed from it, and it is the request body unless `payload` is set. */
  request: Record<string, unknown>;
  payload?: Record<string, unknown>;
  url: string;
  timeoutMs: number;
  estimate: number;
  fresh?: boolean;
  failed: Stored<T>;
  parse: (res: Response, text: string) => Parsed<T>;
}

export function createStringClient(opts: StringClientOptions = {}, internals: ClientInternals = {}): StringClient {
  const apiKey = opts.apiKey || undefined;
  // Not the built-in fetch: String passes a site's response headers through, and they can pass its 16 KB limit.
  const fetchImpl = opts.fetchImpl ?? wideFetch;
  const sleep = internals.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const connect = internals.connect ?? connectOverCDP;
  const now = internals.now ?? (() => new Date());
  const budget = opts.budgetCredits ?? (apiKey ? 2000 : 60);
  const listeners = new Set<(call: StringCall) => void>();
  let spent = 0;
  /** String's own count of today's keyless allowance, from `x-keyless-credits-remaining`. */
  let keylessRemaining = Number.POSITIVE_INFINITY;

  const budgetRemaining = () => Math.max(0, Math.min(budget - spent, keylessRemaining));

  function reserve(credits: number): void {
    if (credits > budgetRemaining()) throw new StringBudgetError();
  }

  function emit(call: StringCall): void {
    for (const listener of listeners) {
      try {
        listener(call);
      } catch {
        // A broken listener must not break the crawl.
      }
    }
  }

  function redact(message: string): string {
    const firstLine = message.split("\n")[0].slice(0, 300);
    return apiKey ? firstLine.split(apiKey).join("[redacted]") : firstLine;
  }

  function headers(): Record<string, string> {
    // Keyless mode: no Authorization header at all. Any value, even an empty one, is checked as a key.
    return apiKey
      ? { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` }
      : { "Content-Type": "application/json" };
  }

  function noteKeyless(res: Response): void {
    const remaining = res.headers.get("x-keyless-credits-remaining");
    if (remaining !== null && Number.isFinite(Number(remaining))) keylessRemaining = Number(remaining);
  }

  /** Answers whose body, not headers, said today's keyless allowance is gone (see `noteQuotaBody`). */
  const quotaAnswers = new WeakSet<Response>();

  function allowanceUsedUp(res: Response): boolean {
    return (
      !apiKey &&
      (quotaAnswers.has(res) ||
        res.headers.get("x-keyless-requests-remaining") === "0" ||
        res.headers.get("x-keyless-credits-remaining") === "0")
    );
  }

  /**
   * String can refuse a keyless call with a 429 whose only sign of a used-up allowance is the error code in its
   * body (`keyless_quota_exhausted`), with a Retry-After that would make us wait and ask twice more. Read a copy of
   * the body so that answer is never retried, and remember it: `budgetRemaining()` is zero from then on.
   */
  async function noteQuotaBody(res: Response): Promise<void> {
    if (apiKey || res.status !== 429) return;
    if (!allowanceUsedUp(res)) {
      const text = await res
        .clone()
        .text()
        .catch(() => "");
      if (/quota_exhausted|allowance.{0,20}(used up|exhausted)/i.test(text.slice(0, 2000))) quotaAnswers.add(res);
    }
    if (allowanceUsedUp(res)) keylessRemaining = 0;
  }

  /** POST with retries on 429, 5xx and network errors (never on other 4xx). */
  async function post(url: string, body: unknown, timeoutMs: number): Promise<Response | { networkError: string }> {
    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < RETRY_DELAYS_MS.length;
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        noteKeyless(res);
        await noteQuotaBody(res);
        const retryable = (res.status === 429 || res.status >= 500) && !allowanceUsedUp(res);
        if (!retryable || !canRetry) return res;
        await res.body?.cancel().catch(() => undefined);
        await sleep(retryAfterMs(res) ?? RETRY_DELAYS_MS[attempt]);
      } catch (err) {
        if (!canRetry) return { networkError: redact(err instanceof Error ? err.message : String(err)) };
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  async function exchange<T>(x: Exchange<T>): Promise<Stored<T> & { cached: boolean; ms: number }> {
    const started = Date.now();
    const call = (fields: Partial<StringCall>): StringCall => ({
      id: randomUUID(),
      at: now().toISOString(),
      surface: x.surface,
      target: x.target,
      ok: false,
      ms: Date.now() - started,
      cached: false,
      keyless: !apiKey,
      ...fields,
    });
    const cacheKey = KEYS.raw(now().toISOString().slice(0, 10), hashRequest(x.surface, x.request));

    if (opts.store && !x.fresh) {
      const hit = await opts.store.get<Stored<T>>(cacheKey);
      if (hit) {
        emit(call({ ok: true, cached: true, credits: 0 }));
        return { ...hit, cached: true, ms: Date.now() - started };
      }
    }
    if (opts.offline) {
      emit(call({ error: "offline and not in the cache" }));
      return { ...x.failed, cached: false, ms: Date.now() - started };
    }

    reserve(x.estimate);
    const res = await post(x.url, x.payload ?? x.request, x.timeoutMs);
    if ("networkError" in res) {
      emit(call({ error: res.networkError }));
      return { ...x.failed, cached: false, ms: Date.now() - started };
    }
    let parsed: Parsed<T>;
    try {
      const text = await res.text();
      parsed = x.parse(res, text);
    } catch {
      parsed = { value: x.failed, ok: false, httpStatus: res.status, credits: 0, bytes: 0, error: "unreadable response" };
    }
    spent += parsed.credits;
    // Nothing commission-related is kept (a data rule): scrubbed before it is cached or parsed.
    parsed.value = scrubCommissionDeep(parsed.value);
    if (parsed.ok && opts.store) await opts.store.set(cacheKey, parsed.value);
    emit(
      call({
        ok: parsed.ok,
        httpStatus: parsed.httpStatus,
        credits: parsed.credits,
        bytes: parsed.bytes,
        error: parsed.error,
      }),
    );
    return { ...parsed.value, cached: false, ms: Date.now() - started };
  }

  /**
   * Where one of String's search links leads: its single redirect, read without following it. String works the
   * destination out when the link is first asked for, which can take 10 to 25 seconds, and answers 503 ("retry")
   * when asked for many at once.
   */
  async function resolveSearchLink(url: string, timeoutMs: number): Promise<{ url?: string; retry: boolean }> {
    try {
      const res = await fetchImpl(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      const location = res.headers.get("location");
      if (res.status === 503 || res.status === 429) return { retry: true };
      if (res.status < 300 || res.status >= 400 || !location) return { retry: false };
      const target = new URL(location, url);
      return { url: /^https?:$/.test(target.protocol) && !isSearchLink(target.href) ? target.href : undefined, retry: false };
    } catch {
      return { retry: false };
    }
  }

  /** Resolves the redirect links among `hits`, two at a time, for at most `waitMs`; what is left keeps its link. */
  async function resolveSearchLinks(hits: StringSearchHit[], waitMs: number): Promise<StringSearchHit[]> {
    const until = Date.now() + waitMs;
    const out = [...hits];
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < out.length; i = next++) {
        if (!isSearchLink(out[i].url)) continue;
        for (let attempt = 0; attempt < 3; attempt++) {
          const left = until - Date.now();
          if (left < 250) return;
          const answer = await resolveSearchLink(out[i].url, Math.min(LINK_TIMEOUT_MS, left));
          if (answer.url) out[i] = { ...out[i], url: answer.url };
          if (!answer.retry) break;
          await sleep(1_000);
        }
      }
    };
    await Promise.all([worker(), worker()]);
    return out;
  }

  function httpError(res: Response): string {
    if (allowanceUsedUp(res)) return `HTTP ${res.status}: keyless daily allowance used up`;
    const refusal = res.headers.get("x-string-refusal");
    return refusal ? `HTTP ${res.status} (${refusal})` : `HTTP ${res.status}`;
  }

  return {
    hasKey: Boolean(apiKey),

    async fetch(req: StringFetchRequest): Promise<StringFetchResult> {
      if (!apiKey && req.jsonSchema !== undefined) throw new StringKeyRequiredError("Fetch with jsonSchema");
      const format = req.format ?? "raw";
      const request: Record<string, unknown> = { url: req.url, format };
      if (req.executeJS) request.executeJS = true;
      if (req.jsonSchema !== undefined) request.jsonSchema = req.jsonSchema;
      const failed: Stored<StringFetchResult> = { ok: false, status: 0, finalUrl: req.url, body: "" };

      return exchange<StringFetchResult>({
        surface: "fetch",
        target: req.url,
        request,
        url: `${STRING_API}/fetch`,
        timeoutMs: REQUEST_TIMEOUT_MS,
        estimate: req.executeJS ? CREDITS.renderedFetch : CREDITS.fetch,
        fresh: req.fresh,
        failed,
        parse(res, text) {
          const finalUrl = res.headers.get("x-final-url") ?? req.url;
          const statusHeader = res.headers.get("x-status-code");
          const billed = res.headers.get("x-billed-request-type");
          const credits = billed ? billedCredits(billed) : res.ok ? (req.executeJS ? 5 : 1) : 0;
          const bytes = Buffer.byteLength(text);
          if (!res.ok) {
            const status = statusHeader ? Number(statusHeader) : res.status;
            return { value: { ...failed, status, finalUrl }, ok: false, httpStatus: res.status, credits, bytes, error: httpError(res) };
          }
          let value: Stored<StringFetchResult>;
          if (format === "json") {
            const envelope = JSON.parse(text) as Record<string, unknown>;
            if (res.headers.get("x-json-schema-applied") === "true") {
              value = { ok: true, status: 200, finalUrl, body: "", json: envelope };
            } else {
              const data = envelope.data;
              const status = typeof envelope.statusCode === "number" ? envelope.statusCode : 200;
              value = {
                ok: status < 400,
                status,
                finalUrl: typeof envelope.finalUrl === "string" ? envelope.finalUrl : finalUrl,
                body: typeof data === "string" ? data : "",
                ...(typeof data === "string" ? {} : { json: data }),
              };
            }
          } else {
            const status = statusHeader ? Number(statusHeader) : 200;
            value = { ok: status < 400, status, finalUrl, body: text };
          }
          if (!value.ok) value.body = "";
          return {
            value,
            ok: value.ok,
            httpStatus: res.status,
            credits,
            bytes,
            error: value.ok ? undefined : `destination answered ${value.status}`,
          };
        },
      });
    },

    async search(req: StringSearchRequest): Promise<StringSearchResult> {
      // Without a key /search accepts only `query` and a few filters, so country and count need a key.
      const request: Record<string, unknown> = { query: req.query };
      if (apiKey && req.country) request.country = req.country;
      if (apiKey && req.limit) request.searchCount = req.limit;
      const pages = request.searchCount ? Math.ceil(Number(request.searchCount) / 10) : 1;

      const result = await exchange<StringSearchResult>({
        surface: "search",
        target: req.query,
        request,
        url: `${STRING_API}/search`,
        timeoutMs: REQUEST_TIMEOUT_MS,
        estimate: CREDITS.search * pages,
        fresh: req.fresh,
        failed: { ok: false, hits: [] },
        parse(res, text) {
          const bytes = Buffer.byteLength(text);
          if (!res.ok) return { value: { ok: false, hits: [] }, ok: false, httpStatus: res.status, credits: 0, bytes, error: httpError(res) };
          const body = JSON.parse(text) as { results?: unknown; paging?: { pages?: unknown } };
          const hits = toHits(body.results).slice(0, req.limit ?? Number.POSITIVE_INFINITY);
          const billedPages = typeof body.paging?.pages === "number" ? body.paging.pages : 1;
          return { value: { ok: true, hits }, ok: true, httpStatus: res.status, credits: CREDITS.search * billedPages, bytes };
        },
      });
      if (!result.ok || opts.offline || !result.hits.some((h) => isSearchLink(h.url))) return result;
      // Some results arrive as String's own short-lived redirect link instead of the page's address. Follow each one
      // hop to the real address now, while the link is valid, and keep that in the cache too.
      const hits = await resolveSearchLinks(result.hits, req.linkWaitMs ?? DEFAULT_LINK_WAIT_MS);
      if (opts.store && hits.some((h, i) => h.url !== result.hits[i].url)) {
        await opts.store.set(KEYS.raw(now().toISOString().slice(0, 10), hashRequest("search", request)), { ok: true, hits });
      }
      return { ...result, hits };
    },

    async integration<T = unknown>(
      site: string,
      action: string,
      body: Record<string, unknown>,
    ): Promise<StringIntegrationResult<T>> {
      if (!apiKey) throw new StringKeyRequiredError(`Site integration ${site}/${action}`);
      return exchange<StringIntegrationResult<T>>({
        surface: "integration",
        target: `${site}/${action}`,
        request: { site, action, body },
        payload: body,
        url: `${STRING_API}/integrations/${encodeURIComponent(site)}/${encodeURIComponent(action)}`,
        timeoutMs: INTEGRATION_TIMEOUT_MS,
        estimate: CREDITS.integrationEstimate,
        failed: { ok: false, status: 0, data: null },
        parse(res, text) {
          const bytes = Buffer.byteLength(text);
          let envelope: { data?: unknown; requests?: unknown } = {};
          try {
            envelope = JSON.parse(text);
          } catch {
            // Error bodies are JSON too, but a proxy in between may not be.
          }
          const credits = Array.isArray(envelope.requests)
            ? envelope.requests.reduce<number>((sum, r) => sum + billedCredits((r as { requestType?: string }).requestType), 0)
            : 0;
          const ok = res.ok && Array.isArray(envelope.data);
          return {
            value: { ok, status: res.status, data: ok ? (envelope.data as T) : null },
            ok,
            httpStatus: res.status,
            credits,
            bytes,
            error: ok ? undefined : httpError(res),
          };
        },
      });
    },

    async browser<T>(bopts: StringBrowserOptions, fn: (session: StringBrowserSession) => Promise<T>): Promise<T> {
      if (!apiKey) throw new StringKeyRequiredError("String Browser");
      if (opts.offline) throw new StringOfflineError("String Browser");
      reserve(CREDITS.browserSession);
      const record = bopts.record ?? true;
      const started = Date.now();
      const call: StringCall = {
        id: randomUUID(),
        at: now().toISOString(),
        surface: "browser",
        target: bopts.label,
        ok: false,
        ms: 0,
        cached: false,
        keyless: false,
      };
      let browser: Browser | undefined;
      try {
        browser = await connect(connectUrl({ timeout: bopts.timeout, record, label: bopts.label }), {
          headers: { Authorization: `Bearer ${apiKey}` },
          timeout: 60_000,
        });
        spent += CREDITS.browserSession;
        call.credits = CREDITS.browserSession;
        const info = await readSessionInfo(browser).catch(() => ({}) as { sessionId?: string; watchUrl?: string });
        call.sessionId = info.sessionId;
        call.watchUrl = info.watchUrl;
        bopts.onSession?.(info);
        const context = browser.contexts()[0] ?? (await browser.newContext());
        // On the context, so a tab the page opens is covered too.
        await blockHeavyResources(context);
        const page = context.pages()[0] ?? (await context.newPage());
        page.setDefaultTimeout(30_000);
        page.setDefaultNavigationTimeout(60_000);
        const result = await fn({ page, sessionId: info.sessionId, watchUrl: info.watchUrl });
        call.ok = true;
        return result;
      } catch (err) {
        call.error = redact(err instanceof Error ? err.message : String(err));
        // Playwright errors can echo the endpoint and call log; only the redacted first line travels on.
        throw err instanceof StringBudgetError ? err : new Error(call.error);
      } finally {
        await browser?.close().catch(() => undefined);
        if (record && call.sessionId) {
          call.replayUrl = await createReplayLink(call.sessionId, apiKey, { fetchImpl, sleep });
        }
        call.ms = Date.now() - started;
        emit(call);
      }
    },

    budgetRemaining,

    onCall(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * Requests a String Browser session never loads. Parsers read text and page data only, and browser traffic is billed per
 * GiB (residential proxy by default), so pictures, video and fonts are pure cost. Scripts, styles and data still load:
 * the sites need them to render and to load more results as the page scrolls.
 */
export const BLOCKED_RESOURCE_TYPES: ReadonlySet<string> = new Set(["image", "media", "font"]);

/** Applies BLOCKED_RESOURCE_TYPES to every page of a browser context (String Browser, or a local Chrome dry run). */
export async function blockHeavyResources(context: Pick<BrowserContext, "route">): Promise<void> {
  await context.route("**/*", (route) =>
    BLOCKED_RESOURCE_TYPES.has(route.request().resourceType()) ? route.abort("blockedbyclient") : route.fallback(),
  );
}

/** Credits for one billed request, from `x-billed-request-type` / `requests[].requestType`. */
function billedCredits(type: string | undefined): number {
  if (!type) return 0;
  if (type.startsWith("browser")) return CREDITS.renderedFetch;
  if (type === "search") return CREDITS.search;
  return CREDITS.fetch;
}

function retryAfterMs(res: Response): number | undefined {
  const value = Number(res.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? Math.min(value * 1000, MAX_RETRY_AFTER_MS) : undefined;
}

/**
 * String Search sometimes gives a result's address as its own redirect link (`/v1/search/link/<token>`), which expires
 * within a day and says nothing about where it leads. Never a source to show a person.
 */
export const SEARCH_LINK_PREFIX = `${STRING_API}/search/link/`;
const DEFAULT_LINK_WAIT_MS = 8_000;
const LINK_TIMEOUT_MS = 30_000;

export function isSearchLink(url: string): boolean {
  return url.startsWith(SEARCH_LINK_PREFIX);
}

function toHits(results: unknown): StringSearchHit[] {
  if (!Array.isArray(results)) return [];
  const hits: StringSearchHit[] = [];
  for (const r of results as Record<string, unknown>[]) {
    if (!r || typeof r.url !== "string" || typeof r.title !== "string") continue;
    hits.push({
      position: typeof r.position === "number" ? r.position : hits.length + 1,
      title: r.title,
      url: r.url,
      displayUrl: typeof r.displayUrl === "string" ? r.displayUrl : undefined,
      snippet: typeof r.snippet === "string" ? r.snippet : "",
    });
  }
  return hits;
}

/** Cache key: surface plus the normalized request, with object keys sorted so equal requests hash equally. */
export function hashRequest(surface: StringSurface, request: Record<string, unknown>): string {
  return createHash("sha256").update(stableStringify({ surface, request })).digest("hex").slice(0, 40);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
