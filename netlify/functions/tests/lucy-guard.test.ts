/**
 * Lucy's step guard and the re-reads around a unit: a store without conditional writes, a guard that vanishes, a
 * release that fails, and a conversation that moves on (stopped, reset) while a unit runs. Each must leave the
 * conversation consistent and never run a unit twice.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LucyConversation, LucyResponse, LucyTurn } from "../../../shared/lucy";
import { handle as lucy } from "../lucy";
import { handle as step } from "../lucy-step";
import { API_KEYS } from "../lib/keys";
import { lucyLockKey } from "../lib/lucy";
import { NOW } from "./builders";
import { jsonInit, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));
vi.mock("../../../engine/markets", async () => (await import("../../../engine/lucy/markets-fake.test-helper")).fakeMarkets);

afterEach(() => vi.restoreAllMocks());

type Deps = ReturnType<typeof testDeps>;
const lastTurn = (body: LucyResponse): LucyTurn => body.conversation!.turns[body.conversation!.turns.length - 1];
const ask = async (v: Visitor, message: string) =>
  (await (await v.call(lucy, "/api/lucy", jsonInit("POST", { message }))).json()) as LucyResponse;
const stepOnce = async (v: Visitor, turnId: string, stop?: boolean) =>
  (await (await v.call(step, "/api/lucy/step", jsonInit("POST", { turnId, ...(stop ? { stop } : {}) }))).json()) as LucyResponse;

/** A guest with a two-step turn under way. */
async function underWay(deps: Deps) {
  const v = new Visitor(deps);
  const turn = lastTurn(await ask(v, "Find the top 2 prospects in New York and how many drafts are there"));
  expect(turn.status).toBe("working");
  const workspace = [...deps.store.data.keys()].find((k) => k.endsWith("/state"))!.split("/")[1];
  return { v, turn, workspace, lockKey: lucyLockKey(workspace, turn.id), convKey: API_KEYS.lucyConversation(workspace) };
}

/** Lets a test change what the n-th read of the conversation (after the guard is taken) returns. */
function onConversationRead(deps: Deps, convKey: string, lockKey: string, change: (n: number, value: LucyConversation | null) => LucyConversation | null) {
  let locked = false;
  let reads = 0;
  const setIfAbsent = deps.store.setIfAbsent.bind(deps.store);
  deps.store.setIfAbsent = async (key, value) => {
    const ok = await setIfAbsent(key, value);
    if (key === lockKey && ok) locked = true;
    return ok;
  };
  const get = deps.store.get.bind(deps.store);
  deps.store.get = async <T,>(key: string) => {
    const value = await get<T>(key);
    if (key !== convKey || !locked) return value;
    reads += 1;
    return change(reads, value as LucyConversation | null) as T;
  };
}

describe("a store without conditional writes", () => {
  it("still guards a unit with a plain read and write, and removes its own guard after", async () => {
    const deps = testDeps();
    const { v, turn, lockKey } = await underWay(deps);
    const plain = deps.store as unknown as Record<string, unknown>;
    plain.setIfAbsent = undefined;
    plain.getVersioned = undefined;
    plain.setIfVersion = undefined;
    const after = lastTurn(await stepOnce(v, turn.id));
    expect(after.steps[0].status).toBe("done");
    expect(after.status).toBe("working");
    expect(deps.store.data.has(lockKey)).toBe(false);
  });

  it("turns a second request away while another holds the guard, whatever its age", async () => {
    const deps = testDeps();
    const { v, turn, lockKey } = await underWay(deps);
    const plain = deps.store as unknown as Record<string, unknown>;
    plain.setIfAbsent = undefined;
    plain.getVersioned = undefined;
    plain.setIfVersion = undefined;
    await deps.store.set(lockKey, { turnId: turn.id, since: "2020-01-01T00:00:00.000Z", token: "other" });
    expect(lastTurn(await stepOnce(v, turn.id)).steps[0].status).toBe("pending");
    // Not ours, so not released.
    expect(deps.store.data.get(lockKey)).toMatchObject({ token: "other" });
  });
});

describe("the guard", () => {
  it("is created on a second try when it vanished after the first was refused", async () => {
    const deps = testDeps();
    const { v, turn, lockKey } = await underWay(deps);
    const setIfAbsent = deps.store.setIfAbsent.bind(deps.store);
    let refused = false;
    deps.store.setIfAbsent = async (key, value) => {
      if (key === lockKey && !refused) {
        refused = true;
        return false;
      }
      return setIfAbsent(key, value);
    };
    expect(lastTurn(await stepOnce(v, turn.id)).steps[0].status).toBe("done");
    expect(refused).toBe(true);
  });

  it("turns the request away when the guard is refused twice", async () => {
    const deps = testDeps();
    const { v, turn, lockKey } = await underWay(deps);
    const setIfAbsent = deps.store.setIfAbsent.bind(deps.store);
    deps.store.setIfAbsent = async (key, value) => (key === lockKey ? false : setIfAbsent(key, value));
    expect(lastTurn(await stepOnce(v, turn.id)).steps[0].status).toBe("pending");
  });

  it("a release that fails is logged and the step still answers", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = testDeps();
    const { v, turn, lockKey } = await underWay(deps);
    const getVersioned = deps.store.getVersioned.bind(deps.store);
    deps.store.getVersioned = async (key) => {
      if (key === lockKey) throw new Error("blobs unavailable");
      return getVersioned(key);
    };
    expect(lastTurn(await stepOnce(v, turn.id)).steps[0].status).toBe("done");
    expect(error).toHaveBeenCalledWith("Lucy: the step guard could not be released:", "blobs unavailable");
  });

  it("a release that fails with a non-Error is logged as text", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = testDeps();
    const { v, turn, lockKey } = await underWay(deps);
    const getVersioned = deps.store.getVersioned.bind(deps.store);
    deps.store.getVersioned = async (key) => {
      if (key === lockKey) throw "down";
      return getVersioned(key);
    };
    await stepOnce(v, turn.id);
    expect(error).toHaveBeenCalledWith("Lucy: the step guard could not be released:", "down");
  });

  it("is not released when it was taken over meanwhile", async () => {
    const deps = testDeps();
    const { v, turn, lockKey } = await underWay(deps);
    const setIfAbsent = deps.store.setIfAbsent.bind(deps.store);
    deps.store.setIfAbsent = async (key, value) => {
      const ok = await setIfAbsent(key, value);
      // Someone else takes the guard over right after we took it.
      if (key === lockKey && ok) await deps.store.set(lockKey, { turnId: turn.id, since: NOW.toISOString(), token: "taker" });
      return ok;
    };
    await stepOnce(v, turn.id);
    expect(deps.store.data.get(lockKey)).toMatchObject({ token: "taker" });
  });

  it("a finished turn whose guard cannot be deleted still finishes", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    const turn = lastTurn(await ask(v, "what's the pipeline status"));
    deps.store.delete = async () => {
      throw new Error("delete failed");
    };
    expect(lastTurn(await stepOnce(v, turn.id)).status).not.toBe("working");
  });
});

describe("the conversation moving on", () => {
  it("under the guard: a turn that stopped meanwhile runs no unit", async () => {
    const deps = testDeps();
    const { v, turn, convKey, lockKey } = await underWay(deps);
    onConversationRead(deps, convKey, lockKey, (n, value) =>
      n === 1 && value ? { ...value, turns: value.turns.map((t) => ({ ...t, status: "stopped" as const })) } : value,
    );
    const body = await stepOnce(v, turn.id);
    expect(lastTurn(body).status).toBe("stopped");
    expect(lastTurn(body).steps[0].status).toBe("pending");
  });

  it("during the unit: a reset in the meantime discards the unit's result", async () => {
    const deps = testDeps();
    const { v, turn, convKey, lockKey } = await underWay(deps);
    onConversationRead(deps, convKey, lockKey, (n, value) => (n === 2 ? null : value));
    const body = await stepOnce(v, turn.id);
    expect(body.conversation).toBeNull();
    // The unit's result was not written over the stored conversation.
    expect((deps.store.data.get(convKey) as LucyConversation).turns[0].steps[0].status).toBe("pending");
  });

  it("stopping a turn that ended between the two reads changes nothing", async () => {
    const deps = testDeps();
    const { v, turn, convKey } = await underWay(deps);
    let reads = 0;
    const get = deps.store.get.bind(deps.store);
    deps.store.get = async <T,>(key: string) => {
      const value = await get<T>(key);
      if (key === convKey && ++reads === 2 && value) {
        const c = value as unknown as LucyConversation;
        return { ...c, turns: c.turns.map((t) => ({ ...t, status: "done" as const })) } as T;
      }
      return value;
    };
    const body = await stepOnce(v, turn.id, true);
    expect(lastTurn(body).status).toBe("done");
    expect((deps.store.data.get(convKey) as LucyConversation).turns[0].status).toBe("working");
  });
});

describe("a turn reset just before stopping", () => {
  it("answers with no conversation", async () => {
    const deps = testDeps();
    const { v, turn, convKey } = await underWay(deps);
    let reads = 0;
    const get = deps.store.get.bind(deps.store);
    deps.store.get = async <T,>(key: string) => (key === convKey && ++reads === 2 ? null : get<T>(key));
    expect((await stepOnce(v, turn.id, true)).conversation).toBeNull();
  });
});

describe("the closing note", () => {
  it("is not written by Claude once the turn is no longer the one under way", async () => {
    const llm = {
      model: "claude-opus-5-5",
      json: vi.fn(async () => null),
      text: vi.fn(async () => ({ text: "A note.", stopReason: "end_turn", model: "m" })),
    };
    const deps = testDeps({ llm: vi.fn(() => llm) as never, llmConfigured: () => true });
    const v = new Visitor(deps);
    const turn = lastTurn(await ask(v, "what's the pipeline status"));
    const workspace = [...deps.store.data.keys()].find((k) => k.endsWith("/state"))!.split("/")[1];
    const stateKey = API_KEYS.lucyState(workspace);
    // The step unit reads the state once; the closing-note unit reads it under the guard and again in saveState,
    // just before the Claude call. That last read sees another turn under way (a new request came in).
    const get = deps.store.get.bind(deps.store);
    let reads = 0;
    deps.store.get = async <T,>(key: string) => {
      const value = await get<T>(key);
      if (key !== stateKey || ++reads !== 3 || !value) return value;
      return { ...(value as object), turn: { turnId: "another", claudeCalls: 0 } } as T;
    };
    let after = lastTurn(await stepOnce(v, turn.id));
    for (let i = 0; i < 5 && after.status === "working"; i++) after = lastTurn(await stepOnce(v, turn.id));
    expect(after.status).toBe("done");
    expect(reads).toBeGreaterThanOrEqual(3);
    expect(llm.text).not.toHaveBeenCalled();
  });
});

describe("reset", () => {
  it("removes the conversation, the state and every guard, and keeps routines", async () => {
    const deps = testDeps();
    const { v, turn, workspace, lockKey, convKey } = await underWay(deps);
    await deps.store.set(lockKey, { turnId: turn.id, since: NOW.toISOString(), token: "x" });
    await deps.store.set(API_KEYS.lucyRoutines, [{ id: "r" }]);
    const res = (await (await v.call(lucy, "/api/lucy", { method: "DELETE" })).json()) as LucyResponse;
    expect(res.conversation).toBeNull();
    expect(deps.store.data.has(lockKey)).toBe(false);
    expect(deps.store.data.has(convKey)).toBe(false);
    expect(deps.store.data.has(API_KEYS.lucyState(workspace))).toBe(false);
    expect(deps.store.data.get(API_KEYS.lucyRoutines)).toEqual([{ id: "r" }]);
  });
});
