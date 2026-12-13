/**
 * String Browser: a stealth Chromium session driven with Playwright over CDP.
 * Docs: string-browser (quickstart), string-browser/configuration (session options),
 * string-browser/connect#session-id (String.getSessionInfo), string-browser/api#replay (replay links).
 */
import type { Browser, ConnectOverCDPOptions } from "playwright-core";

export const BROWSER_CONNECT_URL = "wss://browser.usestring.ai/v1/connect";
export const BROWSER_API = "https://browser.usestring.ai/v1";

export type ConnectFn = (endpoint: string, options: ConnectOverCDPOptions) => Promise<Browser>;

/**
 * Playwright is loaded on first use, and by a computed name so bundlers leave it out of functions that never open a
 * browser. The crawl function ships it explicitly (`external_node_modules` for `crawl-background` in netlify.toml).
 */
const PLAYWRIGHT_MODULE = ["playwright", "core"].join("-");
export const connectOverCDP: ConnectFn = async (endpoint, options) => {
  const { chromium } = (await import(/* @vite-ignore */ PLAYWRIGHT_MODULE)) as typeof import("playwright-core");
  return chromium.connectOverCDP(endpoint, options);
};

/** Session options go on the connect URL as query parameters; the key never does (it goes in a header). */
export function connectUrl(opts: { timeout?: string; record?: boolean; label?: string }): string {
  const params = new URLSearchParams({ timeout: opts.timeout ?? "5m" });
  if (opts.record) params.set("record", "true");
  params.set("labels.app", "daybook");
  if (opts.label) params.set("labels.step", opts.label.slice(0, 256));
  return `${BROWSER_CONNECT_URL}?${params}`;
}

export interface SessionInfo {
  sessionId?: string;
  watchUrl?: string;
}

/** `String.getSessionInfo` is answered by String itself on a browser-level CDP session. */
export async function readSessionInfo(browser: Browser): Promise<SessionInfo> {
  const cdp = await browser.newBrowserCDPSession();
  try {
    // The String domain is not in Playwright's protocol types.
    const info = (await cdp.send("String.getSessionInfo" as never)) as { sessionId?: unknown; watchUrl?: unknown };
    return {
      sessionId: typeof info.sessionId === "string" ? info.sessionId : undefined,
      watchUrl: typeof info.watchUrl === "string" ? info.watchUrl : undefined,
    };
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/**
 * Shareable replay of a recorded session: `POST /v1/sessions/{id}/links {"type":"replay"}` answers 201 with
 * `{ id, type, url, expiresAt }`. The first video segment can lag the session's end by a moment, so a 404
 * (`recording_not_found`) is retried a few times. Returns undefined on any failure.
 */
export async function createReplayLink(
  sessionId: string,
  apiKey: string,
  deps: { fetchImpl: typeof fetch; sleep: (ms: number) => Promise<void> },
): Promise<string | undefined> {
  for (const wait of [0, 2000, 5000]) {
    if (wait) await deps.sleep(wait);
    try {
      const res = await deps.fetchImpl(`${BROWSER_API}/sessions/${encodeURIComponent(sessionId)}/links`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "replay" }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404) continue;
      if (!res.ok) return undefined;
      const link = (await res.json()) as { url?: unknown };
      return typeof link.url === "string" ? link.url : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
