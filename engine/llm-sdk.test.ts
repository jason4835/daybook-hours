/**
 * `createLlm` over the real wiring to the SDK, with the SDK module itself faked: it is loaded on the first call only,
 * once, with the key and base URL from the environment, and stream listeners attach to the SDK's stream. No network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => {
  const constructed: { apiKey?: string; baseURL?: string }[] = [];
  const calls: { body: Record<string, unknown>; options?: unknown }[] = [];
  let reply: Record<string, unknown> = {};
  const deltas: string[] = [];
  class Anthropic {
    beta = {
      messages: {
        stream: (body: Record<string, unknown>, options?: unknown) => {
          calls.push({ body, options });
          const listeners: ((d: string) => void)[] = [];
          return {
            on(_event: string, listener: (d: string) => void) {
              listeners.push(listener);
              return this;
            },
            async finalMessage() {
              for (const d of deltas) for (const l of listeners) l(d);
              return reply;
            },
          };
        },
      },
    };
    constructor(opts: { apiKey?: string; baseURL?: string }) {
      constructed.push(opts);
    }
  }
  return { Anthropic, constructed, calls, deltas, setReply: (r: Record<string, unknown>) => (reply = r) };
});
vi.mock("@anthropic-ai/sdk", () => ({ default: sdk.Anthropic }));

import { createLlm, DEFAULT_MODEL, LlmRefusalError } from "./llm";

afterEach(() => {
  sdk.constructed.length = 0;
  sdk.calls.length = 0;
  sdk.deltas.length = 0;
});

const message = (text: string, over: Record<string, unknown> = {}) => ({
  model: "claude-opus-5-5",
  stop_reason: "end_turn",
  content: [{ type: "text", text }],
  usage: { input_tokens: 10, output_tokens: 3 },
  ...over,
});

describe("createLlm", () => {
  it("is null without a key", () => {
    expect(createLlm({})).toBeNull();
  });

  it("loads the SDK on the first call only, with the key and base URL, and streams text to the caller", async () => {
    const usage: unknown[] = [];
    const llm = createLlm({ ANTHROPIC_API_KEY: "test-not-a-key", ANTHROPIC_BASE_URL: "https://gateway.example" }, (u) => usage.push(u))!;
    expect(llm.model).toBe(DEFAULT_MODEL);
    expect(sdk.constructed).toEqual([]);
    sdk.setReply(message("Hello there."));
    sdk.deltas.push("Hello ", "there.");
    const seen: string[] = [];
    const out = await llm.text({ system: "s", prompt: "p", onDelta: (d) => seen.push(d), timeoutMs: 5_000 });
    expect(out).toEqual({ text: "Hello there.", stopReason: "end_turn", model: "claude-opus-5-5" });
    expect(seen).toEqual(["Hello ", "there."]);
    expect(sdk.constructed).toEqual([{ apiKey: "test-not-a-key", baseURL: "https://gateway.example", timeout: 25_000, maxRetries: 1 }]);
    expect(sdk.calls[0].options).toEqual({ timeout: 5_000 });
    expect(usage).toEqual([{ model: "claude-opus-5-5", inputTokens: 10, outputTokens: 3 }]);
    await llm.json({ system: "s", prompt: "p", schema: {} });
    expect(sdk.constructed).toHaveLength(1);
  });

  it("uses the default model setting, the SDK's own base URL when none is set, and no options when none are given", async () => {
    const llm = createLlm({ ANTHROPIC_API_KEY: "test-not-a-key", DAYBOOK_MODEL: "claude-test-model" })!;
    expect(llm.model).toBe("claude-test-model");
    sdk.setReply(message('{"a":1}'));
    expect(await llm.json<{ a: number }>({ system: "s", prompt: "p", schema: {} })).toEqual({ a: 1 });
    expect(sdk.constructed[0].baseURL).toBeUndefined();
    expect(sdk.calls[0].options).toBeUndefined();
    expect(sdk.calls[0].body).toMatchObject({ model: "claude-test-model" });
  });

  it("passes only maxRetries when only that is set, and counts a response without usage as zero tokens", async () => {
    const usage: unknown[] = [];
    const llm = createLlm({ ANTHROPIC_API_KEY: "test-not-a-key" }, (u) => usage.push(u))!;
    sdk.setReply(message("ok", { usage: undefined }));
    await llm.text({ system: "s", prompt: "p", maxRetries: 0 });
    expect(sdk.calls[0].options).toEqual({ maxRetries: 0 });
    expect(usage).toEqual([{ model: "claude-opus-5-5", inputTokens: 0, outputTokens: 0 }]);
  });

  it("reports a refusal without a category, and a missing stop reason as end_turn", async () => {
    const llm = createLlm({ ANTHROPIC_API_KEY: "test-not-a-key" })!;
    sdk.setReply(message("", { stop_reason: "refusal" }));
    const error = await llm.text({ system: "s", prompt: "p" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmRefusalError);
    expect((error as Error).message).toBe("Claude declined the request");
    sdk.setReply(message("fine", { stop_reason: null }));
    expect((await llm.text({ system: "s", prompt: "p" })).stopReason).toBe("end_turn");
  });

  it("reads JSON from text blocks only, and null for a reply that is not JSON", async () => {
    const llm = createLlm({ ANTHROPIC_API_KEY: "test-not-a-key" })!;
    sdk.setReply(message("", { content: [{ type: "thinking", thinking: "..." }, { type: "text", text: '{"ok":true}' }] }));
    expect(await llm.json({ system: "s", prompt: "p", schema: {} })).toEqual({ ok: true });
    sdk.setReply(message("not json"));
    expect(await llm.json({ system: "s", prompt: "p", schema: {} })).toBeNull();
  });
});
