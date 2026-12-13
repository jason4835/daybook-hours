import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage, BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { describe, expect, it, vi } from "vitest";
import {
  budgetedLlm,
  createClaudeLlm,
  createLlm,
  DEFAULT_MODEL,
  FALLBACK_BETA,
  LlmBudgetError,
  LlmRefusalError,
  LlmTruncatedError,
  type LlmUsage,
  type MessagesApi,
} from "./llm";
import type { Llm } from "./types";

type Reply = { text?: string; stop?: BetaMessage["stop_reason"]; error?: unknown; deltas?: string[]; usage?: { input_tokens: number; output_tokens: number } };

/** Fake `client.beta.messages`: records every request body and answers from a script. */
function fakeMessages(replies: Reply[]): MessagesApi & { calls: BetaMessageStreamParams[]; options: unknown[] } {
  const calls: BetaMessageStreamParams[] = [];
  const options: unknown[] = [];
  return {
    calls,
    options,
    stream(body, ...rest) {
      calls.push(body);
      options.push(rest.length ? rest[0] : "none");
      const reply = replies.shift() ?? { text: "" };
      let listener: ((d: string) => void) | undefined;
      return {
        on(_event, l) {
          listener = l;
          return this;
        },
        async finalMessage() {
          if (reply.error) throw reply.error;
          for (const d of reply.deltas ?? []) listener?.(d);
          return {
            id: "msg_test",
            type: "message",
            role: "assistant",
            model: body.model,
            content: reply.text === undefined ? [] : [{ type: "text", text: reply.text, citations: null }],
            stop_reason: reply.stop ?? "end_turn",
            stop_sequence: null,
            stop_details: reply.stop === "refusal" ? { type: "refusal", category: "cyber", explanation: null } : null,
            usage: reply.usage ?? { input_tokens: 1, output_tokens: 1 },
          } as unknown as BetaMessage;
        },
      };
    },
  };
}

const badRequest = () => new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "unknown beta" } }, "unknown beta", new Headers());

describe("per-call timeout and retries", () => {
  it("passes timeoutMs and maxRetries to the SDK per request, and nothing when they are omitted", async () => {
    const messages = fakeMessages([{ text: "a" }, { text: "{}" }, { text: "b" }]);
    const llm = createClaudeLlm(messages);
    await llm.text({ system: "s", prompt: "p", timeoutMs: 20_000, maxRetries: 0 });
    await llm.json({ system: "s", prompt: "p", schema: {}, timeoutMs: 20_000, maxRetries: 0 });
    await llm.text({ system: "s", prompt: "p" });
    expect(messages.options).toEqual([{ timeout: 20_000, maxRetries: 0 }, { timeout: 20_000, maxRetries: 0 }, "none"]);
  });
});

describe("createLlm", () => {
  it("returns null without an API key", () => {
    expect(createLlm({})).toBeNull();
    expect(createLlm({ ANTHROPIC_API_KEY: "" })).toBeNull();
  });

  it("uses DAYBOOK_MODEL when set, the default model otherwise", () => {
    expect(createLlm({ ANTHROPIC_API_KEY: "test-key-not-real" })?.model).toBe(DEFAULT_MODEL);
    expect(createLlm({ ANTHROPIC_API_KEY: "test-key-not-real", DAYBOOK_MODEL: "claude-sonnet-5-5" })?.model).toBe("claude-sonnet-5-5");
  });
});

describe("createClaudeLlm.text", () => {
  it("streams with adaptive thinking, low effort, server-side fallbacks and no sampling parameters", async () => {
    const api = fakeMessages([{ text: "Hello there", deltas: ["Hello", " there"] }]);
    const deltas: string[] = [];
    const llm = createClaudeLlm(api);
    const result = await llm.text({ system: "sys", prompt: "hi", onDelta: (d) => deltas.push(d) });
    expect(result).toEqual({ text: "Hello there", stopReason: "end_turn", model: DEFAULT_MODEL });
    expect(deltas).toEqual(["Hello", " there"]);
    const body = api.calls[0];
    expect(body).toMatchObject({
      model: DEFAULT_MODEL,
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("tool_choice");
  });

  it("retries once without fallbacks after a 400 and remembers it", async () => {
    const api = fakeMessages([{ error: badRequest() }, { text: "first" }, { text: "second" }]);
    const llm = createClaudeLlm(api);
    expect((await llm.text({ system: "s", prompt: "p" })).text).toBe("first");
    expect((await llm.text({ system: "s", prompt: "p" })).text).toBe("second");
    expect(api.calls.map((c) => "fallbacks" in c)).toEqual([true, false, false]);
  });

  it("does not retry other errors", async () => {
    const api = fakeMessages([{ error: new Error("network down") }]);
    await expect(createClaudeLlm(api).text({ system: "s", prompt: "p" })).rejects.toThrow("network down");
    expect(api.calls).toHaveLength(1);
  });

  it("rejects refusals and truncated replies before reading content", async () => {
    await expect(createClaudeLlm(fakeMessages([{ text: "partial", stop: "refusal" }])).text({ system: "s", prompt: "p" })).rejects.toBeInstanceOf(
      LlmRefusalError,
    );
    await expect(createClaudeLlm(fakeMessages([{ text: "partial", stop: "max_tokens" }])).text({ system: "s", prompt: "p" })).rejects.toBeInstanceOf(
      LlmTruncatedError,
    );
  });
});

describe("createClaudeLlm.json", () => {
  const schema = { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false };

  it("asks for structured output and parses it", async () => {
    const api = fakeMessages([{ text: '{"a":"ok"}' }]);
    expect(await createClaudeLlm(api).json<{ a: string }>({ system: "s", prompt: "p", schema })).toEqual({ a: "ok" });
    expect(api.calls[0].output_config).toEqual({ effort: "low", format: { type: "json_schema", schema } });
  });

  it.each([
    ["a refusal", { text: '{"a":"x"}', stop: "refusal" as const }],
    ["a truncated reply", { text: '{"a":', stop: "max_tokens" as const }],
    ["unparseable output", { text: "not json" }],
  ])("returns null on %s", async (_label, reply) => {
    expect(await createClaudeLlm(fakeMessages([reply])).json({ system: "s", prompt: "p", schema })).toBeNull();
  });
});

describe("onUsage", () => {
  const schema = { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false };

  it("reports the model and token counts of each text and json response", async () => {
    const seen: LlmUsage[] = [];
    const api = fakeMessages([
      { text: "Hello", usage: { input_tokens: 120, output_tokens: 45 } },
      { text: '{"a":"ok"}', usage: { input_tokens: 300, output_tokens: 20 } },
    ]);
    const llm = createClaudeLlm(api, "claude-test", (u) => seen.push(u));
    await llm.text({ system: "s", prompt: "p" });
    await llm.json({ system: "s", prompt: "p", schema });
    expect(seen).toEqual([
      { model: "claude-test", inputTokens: 120, outputTokens: 45 },
      { model: "claude-test", inputTokens: 300, outputTokens: 20 },
    ]);
  });

  it("reports a json reply that fails to parse, and only the response that arrived after a 400 retry", async () => {
    const seen: LlmUsage[] = [];
    const api = fakeMessages([{ error: badRequest() }, { text: "not json", usage: { input_tokens: 7, output_tokens: 9 } }]);
    expect(await createClaudeLlm(api, DEFAULT_MODEL, (u) => seen.push(u)).json({ system: "s", prompt: "p", schema })).toBeNull();
    expect(seen).toEqual([{ model: DEFAULT_MODEL, inputTokens: 7, outputTokens: 9 }]);
  });

  it("reports nothing when the request fails before a response", async () => {
    const onUsage = vi.fn();
    await expect(createClaudeLlm(fakeMessages([{ error: new Error("network down") }]), DEFAULT_MODEL, onUsage).text({ system: "s", prompt: "p" })).rejects.toThrow();
    expect(onUsage).not.toHaveBeenCalled();
  });
});

describe("budgetedLlm", () => {
  const inner = () => {
    const text = vi.fn(async () => ({ text: "hi", stopReason: "end_turn", model: "claude-test" }));
    const json = vi.fn(async (): Promise<unknown> => ({ a: "ok" }));
    const llm: Llm = { model: "claude-test", text, json: json as Llm["json"] };
    return Object.assign(llm, { text, json });
  };
  const schema = { type: "object" };

  it("never calls the model when the budget refuses: json gives null, text throws LlmBudgetError", async () => {
    const model = inner();
    const reserve = vi.fn(async () => false);
    const llm = budgetedLlm(model, reserve);
    expect(llm.model).toBe("claude-test");
    expect(await llm.json({ system: "s", prompt: "p", schema })).toBeNull();
    await expect(llm.text({ system: "s", prompt: "p" })).rejects.toBeInstanceOf(LlmBudgetError);
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(model.json).not.toHaveBeenCalled();
    expect(model.text).not.toHaveBeenCalled();
  });

  it("reserves once per call, before calling the model", async () => {
    const order: string[] = [];
    const model = inner();
    model.json.mockImplementation(async () => (order.push("json"), { a: "ok" }));
    const llm = budgetedLlm(model, async () => (order.push("reserve"), true));
    expect(await llm.json({ system: "s", prompt: "p", schema })).toEqual({ a: "ok" });
    expect((await llm.text({ system: "s", prompt: "p" })).text).toBe("hi");
    expect(order).toEqual(["reserve", "json", "reserve"]);
    expect(model.text).toHaveBeenCalledTimes(1);
  });
});
