/** Test harness: a Map-backed Store, injected deps, a cookie-keeping visitor and an SSE parser. */
import { vi } from "vitest";
import type { Store, StringClient } from "../../../engine";
import { invoke, type ApiHandler } from "../lib/app";
import { DEFAULT_AI_LIMITS, type Deps } from "../lib/deps";
import { previewMailer } from "../lib/mail";
import { NOW, smallDataset } from "./builders";

export const PASSCODE = "correct horse battery";

export class MapStore implements Store {
  readonly data = new Map<string, unknown>();
  readonly reads: string[] = [];
  async get<T>(key: string): Promise<T | null> {
    this.reads.push(key);
    return this.data.has(key) ? (structuredClone(this.data.get(key)) as T) : null;
  }
  async set<T>(key: string, value: T): Promise<void> {
    this.data.set(key, structuredClone(value));
    this.bump(key);
  }
  async list(prefix: string): Promise<string[]> {
    this.reads.push(`list:${prefix}`);
    return [...this.data.keys()].filter((key) => key.startsWith(prefix)).sort();
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
    this.versions.delete(key);
  }
  /** Versions for the conditional writes. A key put into `data` directly reads as version "direct". */
  readonly versions = new Map<string, string>();
  private writes = 0;
  private bump(key: string): void {
    this.versions.set(key, `v${++this.writes}`);
  }
  async setIfAbsent<T>(key: string, value: T): Promise<boolean> {
    if (this.data.has(key)) return false;
    this.data.set(key, structuredClone(value));
    this.bump(key);
    return true;
  }
  async getVersioned<T>(key: string): Promise<{ value: T; version: string } | null> {
    this.reads.push(key);
    if (!this.data.has(key)) return null;
    return { value: structuredClone(this.data.get(key)) as T, version: this.versions.get(key) ?? "direct" };
  }
  async setIfVersion<T>(key: string, value: T, version: string): Promise<boolean> {
    if (!this.data.has(key) || (this.versions.get(key) ?? "direct") !== version) return false;
    this.data.set(key, structuredClone(value));
    this.bump(key);
    return true;
  }
}

export function testDeps(overrides: Partial<Deps> = {}): Deps & { store: MapStore } {
  return {
    store: new MapStore(),
    config: { loginEmail: "demo@nappr.test", passcode: PASSCODE, sessionSecret: "test-session-secret", localDev: false, ...DEFAULT_AI_LIMITS },
    now: () => NOW,
    seed: async () => smallDataset(),
    devPrivateInventory: async () => null,
    // The engine is faked, so the client is only passed through to it.
    stringClient: () => ({ hasKey: false }) as StringClient,
    llm: () => null,
    llmConfigured: () => false,
    startCrawl: vi.fn(async () => {}),
    mailer: previewMailer(),
    emailFinder: () => null,
    whop: null,
    ...overrides,
  } as Deps & { store: MapStore };
}

/** Keeps cookies between calls like a browser would, per visitor. */
export class Visitor {
  private readonly jar = new Map<string, string>();
  constructor(
    private readonly deps: Deps,
    readonly ip = "203.0.113.7",
  ) {}

  async call(handler: ApiHandler, path: string, init: RequestInit = {}, params: Record<string, string> = {}) {
    const headers = new Headers(init.headers);
    if (this.jar.size > 0) headers.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await invoke(handler, new Request(`http://localhost${path}`, { ...init, headers }), this.deps, {
      params,
      ip: this.ip,
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const value = pair.slice(eq + 1);
      if (/Max-Age=0/.test(setCookie)) this.jar.delete(pair.slice(0, eq));
      else this.jar.set(pair.slice(0, eq), value);
    }
    return res;
  }

  cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** Splits an SSE body into its events. */
export function parseSse(text: string): { event: string; data: unknown }[] {
  return text
    .split("\n\n")
    .filter((block) => block.trim() !== "")
    .map((block) => {
      const lines = block.split("\n");
      const event = lines.find((l) => l.startsWith("event: "))?.slice(7) ?? "message";
      const data = lines
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      return { event, data: JSON.parse(data) };
    });
}

