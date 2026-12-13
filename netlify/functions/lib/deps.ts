import { createHmac } from "node:crypto";
import { purgeCache } from "@netlify/functions";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createLlm,
  createStringClient,
  parseInventoryCsv,
  parseNapprProviders,
  type Dataset,
  type Llm,
  type Store,
  type StringClient,
} from "../../../engine";
import { createEmailFinder, type EmailFinder } from "../../../engine";
import type { NapprInventory, NapprProviders } from "../../../shared/types";
import type { DeployStatus } from "../../../shared/api";
import { budgetedClaude } from "./ai-budget";
import { readDeployStatus } from "./deploy-status";
import { emptyDataset } from "./empty";
import { createMailer, type Mailer } from "./mail";
import { blobsStore } from "./store";
import { whopSender, type Whop } from "./whop";

export interface ServerConfig {
  /** DAYBOOK_PASSWORD (DAYBOOK_PASSCODE is a legacy environment alias). */
  passcode?: string;
  /** Shared login identity until individual accounts are introduced. */
  loginEmail?: string;
  /** DAYBOOK_SESSION_SECRET. Signs session cookies and derives the internal token for the background crawl. */
  sessionSecret?: string;
  /**
   * DAYBOOK_REQUIRE_LOGIN=1: every workspace screen and data API needs the shared login (lib/app.ts protectedHandler).
   * Unset or anything else: guests use the public workspace as before, and the team can still sign in.
   */
  requireLogin?: boolean;
  /** Running under `vite` with @netlify/vite-plugin (or `netlify dev`) on a developer's machine. */
  localDev: boolean;
  stringApiKey?: string;
  /**
   * DAYBOOK_NAPPR_PROVIDERS ("code=platformId,code=platformId"): a Nappr hotel URL carries a provider code; a deployment
   * may map codes to platforms. Empty when unset: hotels on Nappr through an aggregator do not name it.
   */
  napprProviders?: NapprProviders;
  /** DAYBOOK_PUBLIC_SUPPLIERS=1: the client approved naming suppliers (and the supplier trace) in the public demo. */
  publicSuppliers?: boolean;
  /** DAYBOOK_AI_CALLS_PER_31_DAYS: Claude calls allowed over any 31 UTC days, everyone together. 0 turns Claude off. */
  aiCallsPer31Days: number;
  /** DAYBOOK_AI_GUEST_CALLS_PER_DAY: Claude calls all guests together may use per UTC day. */
  aiGuestCallsPerDay: number;
  /**
   * DAYBOOK_AI_GUEST_CALLS_PER_31_DAYS: Claude calls all guests together may use over the same 31 days, inside the
   * total. The rest of the total is kept for signed-in people and scheduled work. Default: a third of the total.
   */
  aiGuestCallsPer31Days: number;
  /** DAYBOOK_AI_SYSTEM_CALLS_PER_DAY: Claude calls scheduled work may use per UTC day. */
  aiSystemCallsPerDay: number;
  /** DAYBOOK_DAILY_CRAWL=0: the scheduled daily crawl is paused (a crawl can still be started by hand). */
  dailyCrawlPaused?: boolean;
  /**
   * WHOP_API_KEY and WHOP_COMPANY_ID (biz_…), both valid, and a session secret to key the hotel hash with; otherwise
   * Whop is off. WHOP_ENVIRONMENT=sandbox for sandbox keys. WHOP_MAX_ATTEMPTS: attempts per event, default 6.
   */
  whop?: WhopConfig;
  /** DAYBOOK_FOLLOWUP_DEMO=1: follow-up waits are minutes instead of days, for a demo. Sequences keep the value they started with. */
  followUpDemo?: boolean;
}

/** Defaults for the AI budget when the variables are unset or invalid. */
export const DEFAULT_AI_LIMITS = { aiCallsPer31Days: 30, aiGuestCallsPerDay: 4, aiGuestCallsPer31Days: 10, aiSystemCallsPerDay: 2 } as const;

/** The guests' share of the 31-day total when DAYBOOK_AI_GUEST_CALLS_PER_31_DAYS is unset: a third, rounded down. */
export const guestShareOf = (callsPer31Days: number) => Math.floor(callsPer31Days / 3);

/** Who a model call is made for: a guest visitor, a signed-in person, or scheduled work. */
export type AiCaller = "guest" | "member" | "system";

/** Everything a handler touches outside itself. Production wires Blobs and the engine; tests pass fakes. */
export interface Deps {
  store: Store;
  config: ServerConfig;
  now: () => Date;
  /** The bundled public dataset (`seed/seed.json`). */
  seed: () => Promise<Dataset>;
  /** Jared's CSVs read from `private-data/` on disk. Local dev without a passcode only (see `devPrivateInventory`). */
  devPrivateInventory: () => Promise<NapprInventory | null>;
  stringClient: (budgetCredits?: number) => StringClient;
  /**
   * Claude for one caller, or null when no credentials are configured. Every call through it first reserves one unit
   * of the AI budget (lib/ai-budget.ts) and is skipped, for the caller's fallback, when the budget says no.
   */
  llm: (who: AiCaller) => Llm | null;
  /** The email finder (String Enrich, STRING_ENRICH_KEY), or null. */
  emailFinder: () => EmailFinder | null;
  /** Whether Claude credentials are configured. Reserves nothing. */
  llmConfigured: () => boolean;
  /** Hands a queued run to the background function. */
  startCrawl: (runId: string, origin: string) => Promise<void>;
  /** Email on approval: a preview that never sends, unless live sending is configured (lib/mail.ts). */
  mailer: Mailer;
  /** Whop's Conversion API, or null when Whop is not configured (lib/whop.ts). */
  whop: Whop | null;
  /** What this deploy's build checked (lib/deploy-status.ts). Absent in tests; null in local dev. */
  deployStatus?: () => Promise<DeployStatus | null>;
  /** Purges CDN responses by cache tag. Absent in tests; does nothing where Netlify gives no purge token (local dev). */
  purgeCacheTags?: (tags: string[]) => Promise<void>;
}

export const DEV_PASSCODE = "daybook-dev";
export const DEV_LOGIN_EMAIL = "demo@nappr.test";
const DEV_SESSION_SECRET = "daybook-local-dev-session-secret";
export const INTERNAL_HEADER = "x-daybook-internal";
const CRAWL_PATH = "/.netlify/functions/crawl-background";

/**
 * Local dev detection. Netlify's local runtime (what @netlify/vite-plugin and `netlify dev` share, via @netlify/config)
 * sets NETLIFY_LOCAL=true and CONTEXT=dev in the functions' environment; checked on this project's dev server.
 * Deployed functions get neither: NETLIFY_LOCAL only exists in local tooling, and a deploy's context is
 * production, deploy-preview or branch-deploy. Both must hold, so one stray variable cannot turn dev mode on.
 */
export function isLocalDev(env: Record<string, string | undefined>): boolean {
  return env.NETLIFY_LOCAL === "true" && env.CONTEXT === "dev";
}

/** DAYBOOK_DAILY_CRAWL=0 pauses the scheduled daily crawl; unset or anything else runs it. */
export function dailyCrawlPaused(env: Record<string, string | undefined>): boolean {
  return env.DAYBOOK_DAILY_CRAWL?.trim() === "0";
}

export function readConfig(env: Record<string, string | undefined>, localDev: boolean): ServerConfig {
  const value = (name: string) => env[name]?.trim() || undefined;
  /** A non-negative whole number, or the default when unset or anything else. */
  const count = (name: string, fallback: number) => {
    const raw = value(name);
    return raw !== undefined && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : fallback;
  };
  const aiCallsPer31Days = count("DAYBOOK_AI_CALLS_PER_31_DAYS", DEFAULT_AI_LIMITS.aiCallsPer31Days);
  return {
    passcode: env.DAYBOOK_PASSWORD || value("DAYBOOK_PASSCODE"),
    loginEmail: value("DAYBOOK_LOGIN_EMAIL")?.toLowerCase(),
    sessionSecret: value("DAYBOOK_SESSION_SECRET") ?? (localDev ? DEV_SESSION_SECRET : undefined),
    requireLogin: value("DAYBOOK_REQUIRE_LOGIN") === "1",
    localDev,
    stringApiKey: value("STRING_API_KEY"),
    publicSuppliers: value("DAYBOOK_PUBLIC_SUPPLIERS") === "1",
    napprProviders: parseNapprProviders(value("DAYBOOK_NAPPR_PROVIDERS")),
    dailyCrawlPaused: dailyCrawlPaused(env),
    aiCallsPer31Days,
    aiGuestCallsPerDay: count("DAYBOOK_AI_GUEST_CALLS_PER_DAY", DEFAULT_AI_LIMITS.aiGuestCallsPerDay),
    aiGuestCallsPer31Days: count("DAYBOOK_AI_GUEST_CALLS_PER_31_DAYS", guestShareOf(aiCallsPer31Days)),
    aiSystemCallsPerDay: count("DAYBOOK_AI_SYSTEM_CALLS_PER_DAY", DEFAULT_AI_LIMITS.aiSystemCallsPerDay),
    whop: readWhopConfig(env, value("DAYBOOK_SESSION_SECRET") ?? (localDev ? DEV_SESSION_SECRET : undefined)),
    followUpDemo: value("DAYBOOK_FOLLOWUP_DEMO") === "1",
  };
}

export interface WhopConfig {
  apiKey: string;
  companyId: string;
  environment: "production" | "sandbox";
  maxAttempts: number;
}

/**
 * Whop is on only with a key, a company id and a session secret: the hotel id is hashed with the session secret and
 * never with anything else, so without one nothing is sent (or queued).
 */
export function readWhopConfig(env: Record<string, string | undefined>, sessionSecret: string | undefined): WhopConfig | undefined {
  const value = (name: string) => env[name]?.trim() || undefined;
  const apiKey = value("WHOP_API_KEY");
  const companyId = value("WHOP_COMPANY_ID");
  if (!apiKey || !companyId || !/^biz_\w+$/.test(companyId) || !sessionSecret) return undefined;
  const attempts = Number(value("WHOP_MAX_ATTEMPTS"));
  return {
    apiKey,
    companyId,
    environment: value("WHOP_ENVIRONMENT") === "sandbox" ? "sandbox" : "production",
    maxAttempts: Number.isInteger(attempts) && attempts >= 1 && attempts <= 20 ? attempts : DEFAULT_WHOP_MAX_ATTEMPTS,
  };
}

/** Attempts per Whop event when WHOP_MAX_ATTEMPTS is unset or invalid (1 to 20). */
export const DEFAULT_WHOP_MAX_ATTEMPTS = 6;

/** Token the background crawl requires. Derived from the session secret so the deploy needs no extra variable. */
export function internalToken(config: ServerConfig): string | null {
  if (!config.sessionSecret) return null;
  return createHmac("sha256", config.sessionSecret).update("daybook:crawl-background").digest("base64url");
}

let seedMemo: Promise<Dataset> | null = null;

/**
 * Reads a file under the site root (the functions' cwd, locally and on Netlify). The path arrives as segments on
 * purpose: the function bundler traces static `join(process.cwd(), "dir", …)` expressions and ships whatever they
 * point at, which must never include private-data/. Files a function needs at runtime are declared explicitly instead
 * (`included_files` in netlify.toml, `includedFiles` in a function's config).
 */
export function readSiteFile(...segments: string[]): Promise<string> {
  return readFile(join(process.cwd(), ...segments), "utf8");
}

/** `seed/seed.json` ships with the functions through `included_files` in netlify.toml. */
function readSeed(): Promise<Dataset> {
  seedMemo ??= readSiteFile("seed", "seed.json")
    .then((text) => JSON.parse(text) as Dataset)
    .catch((error: unknown) => {
      console.error("seed/seed.json is missing or invalid:", error instanceof Error ? error.message : String(error));
      return emptyDataset(new Date().toISOString());
    });
  return seedMemo;
}

let devInventoryMemo: Promise<NapprInventory | null> | null = null;

function readDevPrivateInventory(): Promise<NapprInventory | null> {
  devInventoryMemo ??= Promise.all([
    readSiteFile("private-data", "nyc_hotels.csv"),
    readSiteFile("private-data", "nyc_hotel_rates.csv"),
  ])
    .then(([hotels, rates]) => parseInventoryCsv(hotels, rates))
    .catch(() => {
      // No file names or contents in the log: just that the dev convenience is unavailable.
      console.warn("Local private inventory is unavailable; upload the CSVs under Settings instead.");
      return null;
    });
  return devInventoryMemo;
}

export function productionDeps(): Deps {
  const config = readConfig(process.env, isLocalDev(process.env));
  const store = blobsStore();
  const deps: Deps = {
    store,
    config,
    now: () => new Date(),
    seed: readSeed,
    devPrivateInventory: () =>
      config.localDev && !config.passcode ? readDevPrivateInventory() : Promise.resolve(null),
    stringClient: (budgetCredits) => createStringClient({ apiKey: config.stringApiKey, store, budgetCredits }),
    llm: (who) => budgetedClaude(deps, who, process.env),
    emailFinder: () => createEmailFinder(process.env),
    llmConfigured: () => createLlm(process.env) !== null,
    mailer: createMailer(process.env),
    whop: config.whop ? whopSender(config.whop) : null,
    deployStatus: readDeployStatus,
    async purgeCacheTags(tags) {
      // Netlify sets the token in deployed functions only.
      if (process.env.NETLIFY_PURGE_API_TOKEN) await purgeCache({ tags });
    },
    async startCrawl(runId, origin) {
      const token = internalToken(config);
      if (!token) throw new Error("DAYBOOK_SESSION_SECRET is not set, so the background crawl cannot be authorized");
      const res = await fetch(new URL(CRAWL_PATH, origin), {
        method: "POST",
        headers: { "content-type": "application/json", [INTERNAL_HEADER]: token },
        body: JSON.stringify({ runId }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`crawl-background answered ${res.status}`);
    },
  };
  return deps;
}
