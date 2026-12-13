/**
 * Claude for drafts and summaries, through the Netlify AI Gateway in production or a direct key.
 *
 * Opus 5.5 rules: adaptive thinking (cannot be disabled), effort in `output_config`, no sampling parameters, no
 * prefill, no forced tool choice. Every call streams and reads the final message; `stop_reason` is checked before
 * content. Refusals opt into server-side fallbacks; if a gateway rejects that beta with a 400, the call is retried
 * once without it and later calls skip it.
 */
import type { BetaMessage, BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Llm, LlmJsonRequest, LlmTextRequest, LlmTextResult } from "./types";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** The slice of the SDK this module uses (`client.beta.messages`), so tests can pass a fake. */
/** Per-request options passed to the SDK (`timeout`, `maxRetries`); omitted fields keep the SDK's defaults. */
export interface StreamOptions {
  timeout?: number;
  maxRetries?: number;
}

export interface MessagesApi {
  stream(body: BetaMessageStreamParams, options?: StreamOptions): {
    on(event: "text", listener: (delta: string) => void): unknown;
    finalMessage(): Promise<BetaMessage>;
  };
}

export class LlmRefusalError extends Error {
  constructor(readonly category?: string | null) {
    super(`Claude declined the request${category ? ` (${category})` : ""}`);
    this.name = "LlmRefusalError";
  }
}

/** Thrown by `budgetedLlm().text` when the AI budget refuses the call; the model was not called. */
export class LlmBudgetError extends Error {
  constructor() {
    super("The AI call allowance is used up; the model was not called");
    this.name = "LlmBudgetError";
  }
}

/** Token counts of one model response, for the usage log. Never carries prompt or response text. */
export interface LlmUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export class LlmTruncatedError extends Error {
  constructor() {
    super("Claude's reply hit max_tokens before it finished");
    this.name = "LlmTruncatedError";
  }
}

/** The SDK's APIError carries the HTTP status; checked structurally so the SDK itself can be loaded lazily. */
function isBadRequest(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { status?: unknown }).status === 400;
}

/** Throws on refusal or truncation; otherwise returns the concatenated text blocks. */
function readText(message: BetaMessage): string {
  if (message.stop_reason === "refusal") throw new LlmRefusalError(message.stop_details?.category);
  if (message.stop_reason === "max_tokens") throw new LlmTruncatedError();
  return message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
}

/**
 * `onUsage` is told the token counts of every model response that arrives (refusals, truncated and unparseable
 * replies included, since they are billed too); a request that fails before a response arrives reports nothing.
 */
export function createClaudeLlm(
  messages: MessagesApi,
  model: string = DEFAULT_MODEL,
  onUsage?: (usage: LlmUsage) => void,
): Llm {
  let useFallbacks = true;

  async function run(
    base: BetaMessageStreamParams,
    onDelta?: (text: string) => void,
    limits: { timeoutMs?: number; maxRetries?: number } = {},
  ): Promise<BetaMessage> {
    // Only what the caller set: existing callers keep the SDK's defaults, and their calls look exactly as before.
    const options: StreamOptions | undefined =
      limits.timeoutMs === undefined && limits.maxRetries === undefined
        ? undefined
        : {
            ...(limits.timeoutMs !== undefined ? { timeout: limits.timeoutMs } : {}),
            ...(limits.maxRetries !== undefined ? { maxRetries: limits.maxRetries } : {}),
          };
    const attempt = async (withFallbacks: boolean) => {
      const body: BetaMessageStreamParams = withFallbacks ? { ...base, betas: [FALLBACK_BETA], fallbacks: "default" } : base;
      const stream = options ? messages.stream(body, options) : messages.stream(body);
      if (onDelta) stream.on("text", onDelta);
      const message = await stream.finalMessage();
      onUsage?.({
        model: message.model,
        inputTokens: message.usage?.input_tokens ?? 0,
        outputTokens: message.usage?.output_tokens ?? 0,
      });
      return message;
    };
    if (!useFallbacks) return attempt(false);
    try {
      return await attempt(true);
    } catch (err) {
      if (!isBadRequest(err)) throw err;
      useFallbacks = false;
      return attempt(false);
    }
  }

  return {
    model,

    async text(req: LlmTextRequest): Promise<LlmTextResult> {
      const message = await run(
        {
          model,
          max_tokens: req.maxTokens ?? 64000,
          thinking: { type: "adaptive" },
          output_config: { effort: req.effort ?? "low" },
          system: req.system,
          messages: [{ role: "user", content: req.prompt }],
        },
        req.onDelta,
        { timeoutMs: req.timeoutMs, maxRetries: req.maxRetries },
      );
      return { text: readText(message), stopReason: message.stop_reason ?? "end_turn", model: message.model };
    },

    async json<T>(req: LlmJsonRequest): Promise<T | null> {
      const message = await run(
        {
          model,
          max_tokens: req.maxTokens ?? 16000,
          thinking: { type: "adaptive" },
          output_config: { effort: "low", format: { type: "json_schema", schema: req.schema } },
          system: req.system,
          messages: [{ role: "user", content: req.prompt }],
        },
        undefined,
        { timeoutMs: req.timeoutMs, maxRetries: req.maxRetries },
      );
      if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") return null;
      try {
        return JSON.parse(readText(message)) as T;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Claude client. Returns null when no credentials are configured (no ANTHROPIC_API_KEY in `env`), so callers
 * fall back to templates. On Netlify the AI Gateway injects ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL.
 */
export function createLlm(
  env: Record<string, string | undefined> = process.env,
  onUsage?: (usage: LlmUsage) => void,
): Llm | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  return createClaudeLlm(lazyMessages(env), env.DAYBOOK_MODEL || DEFAULT_MODEL, onUsage);
}

/**
 * Wraps a client so every call first reserves one unit of the AI budget. When `reserve` says no, the model is not
 * called: `json` returns null and `text` throws `LlmBudgetError`, which callers already treat as "use the fallback".
 * A reserved unit is never refunded, even if the call then fails.
 */
export function budgetedLlm(inner: Llm, reserve: () => Promise<boolean>): Llm {
  return {
    get model() {
      return inner.model;
    },

    async text(req: LlmTextRequest): Promise<LlmTextResult> {
      if (!(await reserve())) throw new LlmBudgetError();
      return inner.text(req);
    },

    async json<T>(req: LlmJsonRequest): Promise<T | null> {
      if (!(await reserve())) return null;
      return inner.json<T>(req);
    },
  };
}

/**
 * The SDK is imported on the first request rather than at module load: most function invocations never talk to
 * Claude, and loading the SDK on every one of them costs more than the request itself.
 */
function lazyMessages(env: Record<string, string | undefined>): MessagesApi {
  let loading: Promise<MessagesApi> | undefined;
  const load = () =>
    (loading ??= import("@anthropic-ai/sdk").then(
      ({ default: Anthropic }) =>
        new Anthropic({
          apiKey: env.ANTHROPIC_API_KEY,
          baseURL: env.ANTHROPIC_BASE_URL || undefined,
          timeout: 25_000, // inside Netlify's ~26s function limit; per-call options still override
          maxRetries: 1,
        }).beta.messages,
    ));
  return {
    stream(body, options) {
      const listeners: ((delta: string) => void)[] = [];
      const started = load().then((messages) => {
        const stream = options ? messages.stream(body, options) : messages.stream(body);
        for (const listener of listeners) stream.on("text", listener);
        return stream;
      });
      return {
        on(_event, listener) {
          listeners.push(listener);
          return this;
        },
        finalMessage: () => started.then((stream) => stream.finalMessage()),
      };
    },
  };
}
