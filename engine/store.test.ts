import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileStore, MemoryStore } from "./store";
import type { Store } from "./types";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function fileStore(): Promise<FileStore> {
  const dir = await mkdtemp(join(tmpdir(), "daybook-store-"));
  dirs.push(dir);
  return new FileStore(dir);
}

describe.each([
  ["MemoryStore", async () => new MemoryStore() as Store],
  ["FileStore", fileStore as () => Promise<Store>],
])("%s", (_name, make) => {
  it("round-trips JSON values and returns null for missing keys", async () => {
    const store = await make();
    expect(await store.get("runs/missing")).toBeNull();
    await store.set("runs/r1", { a: 1, b: ["x"] });
    expect(await store.get("runs/r1")).toEqual({ a: 1, b: ["x"] });
  });

  it("does not leak mutations of returned values back into the store", async () => {
    const store = await make();
    await store.set("k", { n: 1 });
    const v = (await store.get<{ n: number }>("k"))!;
    v.n = 2;
    expect(await store.get("k")).toEqual({ n: 1 });
  });

  it("lists keys with a prefix, nested keys included, sorted", async () => {
    const store = await make();
    await store.set("raw/2026-12-11/bb", 1);
    await store.set("raw/2026-12-11/aa", 1);
    await store.set("raw/2026-12-10/zz", 1);
    await store.set("runs/r1", 1);
    expect(await store.list("raw/")).toEqual(["raw/2026-12-10/zz", "raw/2026-12-11/aa", "raw/2026-12-11/bb"]);
    expect(await store.list("raw/2026-12-11/")).toEqual(["raw/2026-12-11/aa", "raw/2026-12-11/bb"]);
    expect(await store.list("nothing/")).toEqual([]);
  });

  it("conditional writes: only if absent, and only if the version is unchanged", async () => {
    const store = await make();
    const [a, b] = await Promise.all([store.setIfAbsent!("locks/x", { by: "a" }), store.setIfAbsent!("locks/x", { by: "b" })]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const winner = (await store.get<{ by: string }>("locks/x"))!.by;
    expect(winner).toBe(a ? "a" : "b");
    const v = (await store.getVersioned!<{ by: string }>("locks/x"))!;
    expect(v.value.by).toBe(winner);
    expect(await store.setIfVersion!("locks/x", { by: "c" }, v.version)).toBe(true);
    // The version changed with that write: a second writer holding the old one is refused.
    expect(await store.setIfVersion!("locks/x", { by: "d" }, v.version)).toBe(false);
    expect(await store.get("locks/x")).toEqual({ by: "c" });
    expect(await store.getVersioned!("locks/missing")).toBeNull();
    expect(await store.setIfVersion!("locks/missing", 1, v.version)).toBe(false);
    expect(await store.list("locks/")).toEqual(["locks/x"]);
  });

  it("deletes keys, and deleting a missing key is fine", async () => {
    const store = await make();
    await store.set("contacts/h1", []);
    await store.delete("contacts/h1");
    await store.delete("contacts/h1");
    expect(await store.get("contacts/h1")).toBeNull();
    expect(await store.list("contacts/")).toEqual([]);
  });
});

describe("FileStore", () => {
  it("encodes unusual characters in key segments and leaves no temp files behind", async () => {
    const store = await fileStore();
    await store.set("outreach/ws 1/hotel:é", { ok: true });
    expect(await store.list("outreach/")).toEqual(["outreach/ws 1/hotel:é"]);
    expect(await store.get("outreach/ws 1/hotel:é")).toEqual({ ok: true });
    const files = await readdir(join(store.dir, "outreach", encodeURIComponent("ws 1")));
    expect(files.every((f) => f.endsWith(".json"))).toBe(true);
  });

  it("rejects keys that could escape the directory", async () => {
    const store = await fileStore();
    await expect(store.set("../x", 1)).rejects.toThrow(/Invalid store key/);
    await expect(store.get("a//b")).rejects.toThrow(/Invalid store key/);
  });

  it("lists nothing when the directory does not exist yet", async () => {
    const store = new FileStore(join(tmpdir(), `daybook-missing-${Date.now()}`));
    expect(await store.list("")).toEqual([]);
  });
});
