import { link, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Store } from "./types";

/** In-memory store for tests. Values are copied in and out, as a real store would serialize them. */
export class MemoryStore implements Store {
  private readonly data = new Map<string, string>();
  /** Version per key; a counter shared by all keys, so a deleted and re-created key never reuses one. */
  private readonly versions = new Map<string, number>();
  private writes = 0;

  async get<T>(key: string): Promise<T | null> {
    const raw = this.data.get(key);
    return raw === undefined ? null : (JSON.parse(raw) as T);
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.data.set(key, JSON.stringify(value));
    this.versions.set(key, ++this.writes);
  }

  async list(prefix: string): Promise<string[]> {
    return [...this.data.keys()].filter((k) => k.startsWith(prefix)).sort();
  }

  async delete(key: string): Promise<void> {
    this.data.delete(key);
    this.versions.delete(key);
  }

  // Each check and write below runs without an await in between, so it is atomic in one process.
  async setIfAbsent<T>(key: string, value: T): Promise<boolean> {
    if (this.data.has(key)) return false;
    await this.set(key, value);
    return true;
  }

  async getVersioned<T>(key: string): Promise<{ value: T; version: string } | null> {
    const raw = this.data.get(key);
    return raw === undefined ? null : { value: JSON.parse(raw) as T, version: String(this.versions.get(key)) };
  }

  async setIfVersion<T>(key: string, value: T, version: string): Promise<boolean> {
    if (!this.data.has(key) || String(this.versions.get(key)) !== version) return false;
    await this.set(key, value);
    return true;
  }
}

/**
 * JSON files under a directory, for the CLI and the seed script. A key's `/`-separated segments become
 * directories, each segment URI-encoded, so `raw/2026-12-11/ab12` is `<dir>/raw/2026-12-11/ab12.json`.
 * Writes go to a temporary file first and are renamed into place, so a reader never sees half a file.
 */
export class FileStore implements Store {
  constructor(public readonly dir: string) {}

  async get<T>(key: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(this.pathFor(key), "utf8")) as T;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async set<T>(key: string, value: T): Promise<void> {
    const file = this.pathFor(key);
    await mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(value), "utf8");
    await rename(tmp, file);
  }

  /**
   * An exclusive create of a whole file: the value is written to a temporary file, then hard-linked into place, which
   * fails with EEXIST when the key exists (the same guarantee as opening with the `wx` flag, without a reader ever
   * seeing half a file).
   */
  async setIfAbsent<T>(key: string, value: T): Promise<boolean> {
    const file = this.pathFor(key);
    await mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(value), "utf8");
    try {
      await link(tmp, file);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EEXIST") return false;
      throw err;
    } finally {
      await rm(tmp, { force: true });
    }
  }

  /** The version is a hash of the file's content. */
  async getVersioned<T>(key: string): Promise<{ value: T; version: string } | null> {
    try {
      const text = await readFile(this.pathFor(key), "utf8");
      return { value: JSON.parse(text) as T, version: contentVersion(text) };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  /**
   * Compare, then replace. Not atomic across processes (the file store serves the CLI and local scripts, one process
   * at a time); the Blobs store's version of this is.
   */
  async setIfVersion<T>(key: string, value: T, version: string): Promise<boolean> {
    const current = await this.getVersioned(key);
    if (!current || current.version !== version) return false;
    await this.set(key, value);
    return true;
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    await this.walk(this.dir, keys);
    return keys.filter((k) => k.startsWith(prefix)).sort();
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  private pathFor(key: string): string {
    const segments = key.split("/");
    if (segments.some((s) => s === "" || s === "." || s === "..")) throw new Error(`Invalid store key: ${key}`);
    return join(this.dir, ...segments.map(encodeURIComponent)) + ".json";
  }

  private async walk(dir: string, out: string[]): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (isNotFound(err)) return;
      throw err;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await this.walk(full, out);
      else if (entry.name.endsWith(".json")) {
        const rel = relative(this.dir, full).slice(0, -".json".length);
        out.push(rel.split(sep).map(decodeURIComponent).join("/"));
      }
    }
  }
}

function contentVersion(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

/**
 * Writes `value` only if `key` is absent, with the store's own conditional write when it has one. A store without one
 * (none of the shipped stores) falls back to read-then-write, which is not atomic.
 */
export async function setIfAbsent<T>(store: Store, key: string, value: T): Promise<boolean> {
  if (store.setIfAbsent) return store.setIfAbsent(key, value);
  if ((await store.get(key)) !== null) return false;
  await store.set(key, value);
  return true;
}

function isNotFound(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === "ENOENT";
}
