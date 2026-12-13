/**
 * Engine-side interfaces (I/O seams). Owned by the lead: do not edit; report needed changes.
 * Domain shapes live in ../shared/types.ts.
 */
import type { Page } from "playwright-core";
import type { EmailFinder } from "./contacts/finder";
import type {
  Alert,
  Brief,
  Lead,
  NapprInventory,
  NapprProviders,
  PlatformId,
  Radar,
  Run,
  RunStep,
  RunTrigger,
  Snapshot,
  StringCall,
} from "../shared/types";

// ---------------------------------------------------------------------------------------------
// Store: tiny async JSON key-value store. Backed by Netlify Blobs in production, memory or files elsewhere.
// ---------------------------------------------------------------------------------------------

export interface Store {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
  /** Keys that start with `prefix`, sorted ascending. */
  list(prefix: string): Promise<string[]>;
  delete(key: string): Promise<void>;
  /**
   * Conditional writes, for locks and for records that must never be overwritten. Optional so a wrapper that does not
   * need them (scripts/seed.ts) still type-checks; the Blobs, memory and file stores implement all three.
   */
  /** Writes only if the key does not exist. True when this call wrote it. */
  setIfAbsent?<T>(key: string, value: T): Promise<boolean>;
  /** The value and an opaque version that changes on every write; null when the key does not exist. */
  getVersioned?<T>(key: string): Promise<{ value: T; version: string } | null>;
  /** Writes only if the key still has `version` (no write in between). True when this call wrote it. */
  setIfVersion?<T>(key: string, value: T, version: string): Promise<boolean>;
}

/** Every store key in one place so the pipeline and the API agree. */
export const KEYS = {
  /** Cached String response. `hash` covers surface + request. */
  raw: (utcDate: string, hash: string) => `raw/${utcDate}/${hash}`,
  /** The current public dataset (see `Dataset`). */
  dataset: "dataset/current",
  snapshot: (date: string) => `snapshots/${date}`,
  contacts: (hotelId: string) => `contacts/${hotelId}`,
  /** A guest's own lookup: shown to that guest workspace only, never to everyone. */
  guestContacts: (workspace: string, hotelId: string) => `guest-contacts/${workspace}/${hotelId}`,
  guestContactsPrefix: "guest-contacts/",
  /** When that guest workspace last stored a lookup (ISO time): skips the list for guests with none, dates the prune. */
  guestLookup: (workspace: string) => `guest-lookups/${workspace}`,
  guestLookupsPrefix: "guest-lookups/",
  outreach: (workspace: string, hotelId: string) => `outreach/${workspace}/${hotelId}`,
  outreachPrefix: (workspace: string) => `outreach/${workspace}/`,
  run: (runId: string) => `runs/${runId}`,
  runsPrefix: "runs/",
  alerts: (date: string) => `alerts/${date}`,
  alertsPrefix: "alerts/",
  brief: (weekOf: string) => `briefs/${weekOf}`,
  briefsPrefix: "briefs/",
  /** Jared's uploaded CSVs, parsed. Private: only ever read for passcode sessions. */
  inventoryPrivate: "inventory/private",
  settings: (workspace: string) => `settings/${workspace}`,
} as const;

/**
 * Everything the read API needs, computed by one pipeline run from PUBLIC data only.
 * `seed/seed.json` is one of these. Never put private inventory in a Dataset.
 */
export interface Dataset {
  snapshot: Snapshot;
  /** Nappr inventory in demo mode: built from Nappr's public listing. */
  inventory: NapprInventory | null;
  leads: Lead[];
  radar: Radar;
  /** Most recent first. */
  alerts: Alert[];
  brief: Brief | null;
  /** Most recent first. The run that produced this dataset is runs[0]. */
  runs: Run[];
}

// ---------------------------------------------------------------------------------------------
// String client (https://docs.usestring.ai). All web access goes through this.
// ---------------------------------------------------------------------------------------------

export interface StringFetchRequest {
  url: string;
  /** Default "raw". */
  format?: "raw" | "markdown" | "json";
  executeJS?: boolean;
  jsonSchema?: unknown;
  /** Bypass the store cache. */
  fresh?: boolean;
}

export interface StringFetchResult {
  ok: boolean;
  status: number;
  finalUrl: string;
  /** Response body as text (HTML or markdown). Empty string on failure. */
  body: string;
  /** Parsed JSON when `format: "json"`. */
  json?: unknown;
  cached: boolean;
  ms: number;
}

export interface StringSearchRequest {
  query: string;
  country?: string;
  limit?: number;
  fresh?: boolean;
  /**
   * How long to spend turning String's redirect links into real addresses (each can take 10 to 25 seconds).
   * Default 8 seconds, which suits an on-demand lookup; a crawl can afford more.
   */
  linkWaitMs?: number;
}

export interface StringSearchHit {
  position: number;
  title: string;
  url: string;
  displayUrl?: string;
  snippet: string;
}

export interface StringSearchResult {
  ok: boolean;
  hits: StringSearchHit[];
  cached: boolean;
  ms: number;
}

export interface StringIntegrationResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  cached: boolean;
  ms: number;
}

export interface StringBrowserOptions {
  /** Shown on the Runs page, e.g. "HotelsByDay NYC listing". */
  label: string;
  /** Session timeout, e.g. "3m". */
  timeout?: string;
  record?: boolean;
  /** Called as soon as the session exists, so a live view can be shown while it runs. */
  onSession?: (info: { sessionId?: string; watchUrl?: string }) => void;
}

export interface StringBrowserSession {
  page: Page;
  sessionId?: string;
  watchUrl?: string;
}

/** Thrown by `browser` and `integration` when there is no API key. The pipeline turns it into a skipped step. */
export class StringKeyRequiredError extends Error {
  constructor(what: string) {
    super(`${what} needs STRING_API_KEY`);
    this.name = "StringKeyRequiredError";
  }
}

/** Thrown when the per-run credit budget is used up. The pipeline turns it into a skipped step. */
export class StringBudgetError extends Error {
  constructor(message = "String credit budget for this run is used up") {
    super(message);
    this.name = "StringBudgetError";
  }
}

export interface StringClient {
  /** False = keyless mode (Fetch and Search only, small daily allowance). */
  readonly hasKey: boolean;
  fetch(req: StringFetchRequest): Promise<StringFetchResult>;
  search(req: StringSearchRequest): Promise<StringSearchResult>;
  /** POST /v1/integrations/{site}/{action}. Needs a key. */
  integration<T = unknown>(site: string, action: string, body: Record<string, unknown>): Promise<StringIntegrationResult<T>>;
  /** Run `fn` against a page in a String Browser (stealth Chromium over CDP) session. Needs a key. Always closes. */
  browser<T>(opts: StringBrowserOptions, fn: (session: StringBrowserSession) => Promise<T>): Promise<T>;
  /** Credits left in this client's budget (Infinity when unlimited). */
  budgetRemaining(): number;
  /** Subscribe to every call this client makes. Returns an unsubscribe function. */
  onCall(listener: (call: StringCall) => void): () => void;
}

export interface StringClientOptions {
  /** Omit for keyless mode. */
  apiKey?: string;
  /** Cache for responses, keyed with KEYS.raw. Omit to disable caching. */
  store?: Store;
  /** Max credits to spend through this client. Default: 60 keyless, 2000 with a key. */
  budgetCredits?: number;
  /** Never touch the network: serve from cache or fail. For tests and offline rebuilds. */
  offline?: boolean;
  /** Injected for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

// ---------------------------------------------------------------------------------------------
// LLM (Claude through the Netlify AI Gateway or a direct key). Optional everywhere.
// ---------------------------------------------------------------------------------------------

export interface LlmTextRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
  /** Receives text as it is generated. */
  onDelta?: (text: string) => void;
  /** Per-call limit on the whole request, in milliseconds. Omitted: the SDK's default (10 minutes). */
  timeoutMs?: number;
  /** Per-call automatic retries by the SDK. Omitted: the SDK's default (2). */
  maxRetries?: number;
}

export interface LlmTextResult {
  text: string;
  stopReason: string;
  model: string;
}

export interface LlmJsonRequest {
  system: string;
  prompt: string;
  /** JSON Schema for the response object. */
  schema: Record<string, unknown>;
  maxTokens?: number;
  /** Per-call limit on the whole request, in milliseconds. Omitted: the SDK's default (10 minutes). */
  timeoutMs?: number;
  /** Per-call automatic retries by the SDK. Omitted: the SDK's default (2). */
  maxRetries?: number;
}

export interface Llm {
  readonly model: string;
  /** Rejects on API errors and refusals; callers fall back to templates. */
  text(req: LlmTextRequest): Promise<LlmTextResult>;
  /** Returns null when the model refuses or the output does not parse. */
  json<T>(req: LlmJsonRequest): Promise<T | null>;
}

// ---------------------------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------------------------

export interface PipelineOptions {
  trigger: RunTrigger;
  runId?: string;
  /** Local date to crawl for. Default: today in New York. */
  date?: string;
  /** Which platforms to read. Default: all of them. */
  sources?: PlatformId[];
  /** Dayuse hotel pages to open for per-slot offers (best leads first). Default 20. */
  maxDetailFetches?: number;
  /** Hotels to check for selling day-use on their own site. Default 8. */
  maxDirectChecks?: number;
  /** Top leads to look up decision-makers for. Default 25. */
  maxContactLookups?: number;
  /** Google Hotels queries for whitespace hotels in priority zones (key only). Default 5. */
  maxWhitespaceQueries?: number;
  /** Email-finder lookups per run (each can cost a credit with the provider). Default 20. */
  maxEmailLookups?: number;
  /** Google Hotels neighbourhood queries, read for known hotels' websites (key only). Default all 12. */
  maxNeighbourhoodQueries?: number;
  /** Best leads with a Google Hotels match whose overnight rate is read, in one call (key only). Default 40; 0 skips. */
  maxOvernightLeads?: number;
  /**
   * Public listing pages captured earlier, used ONLY when a stealth-browser step cannot run (no API key).
   * The step is then marked `skipped` with a reason that says the saved page from `capturedAt` was used.
   */
  /**
   * The deployment's mapping from the provider code in Nappr's hotel URLs to platforms (DAYBOOK_NAPPR_PROVIDERS, read
   * with `parseNapprProviders`). Unset: no mapping, so no Nappr hotel names where it comes from.
   */
  napprProviders?: NapprProviders;
  fallbackHtml?: {
    capturedAt: string;
    hotelsbyday?: string;
    byhours?: string;
    /**
     * The scrubbed `/api/search` response the BYHOURS page loaded when it was saved (fixtures/byhours-search.json,
     * `{ url, capturedOn, body }`). Parsed together with `byhours` through the same merge as the live crawl.
     */
    byhoursData?: string;
    nappr?: string;
  };
}

export interface PipelineDeps {
  store: Store;
  string: StringClient;
  llm?: Llm | null;
  /** Finds business emails for the decision-makers found. Without one, only published and guessed addresses. */
  emailFinder?: EmailFinder | null;
  /** Called every time a step changes, so the caller can persist progress for the Runs page. */
  onProgress?: (run: Run, step: RunStep) => void | Promise<void>;
  /** The pause between tries of a listing page that failed. Tests pass one that does not wait. */
  pause?: (ms: number) => Promise<void>;
}
