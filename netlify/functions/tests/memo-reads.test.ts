import { describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../../../engine/store";
import { memoReads } from "../lib/store";

describe("memoReads", () => {
  it("reads each key once, hands out copies, and drops the cache on a write", async () => {
    const inner = new MemoryStore();
    await inner.set("k", { n: 1 });
    const get = vi.spyOn(inner, "get");
    const store = memoReads(inner);

    const a = await store.get<{ n: number }>("k");
    a!.n = 99;
    expect(await store.get("k")).toEqual({ n: 1 });
    expect(get).toHaveBeenCalledTimes(1);

    await store.set("k", { n: 2 });
    expect(await store.get("k")).toEqual({ n: 2 });
    expect(get).toHaveBeenCalledTimes(2);
  });
});
