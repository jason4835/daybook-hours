import { getStore } from "@netlify/blobs";
import { KEYS, type Store } from "../../../engine";
import { STORE_NAME } from "./keys";

/**
 * Consistency, decided per key:
 * - `eventual` for the dataset and cached String responses. They are written by the background crawl, never read back
 *   in the same request flow, and they are the largest blobs, so they gain the most from edge caching. A new crawl
 *   becomes visible within Blobs' propagation window, which is fine for a daily dataset.
 * - `strong` for everything a visitor writes and then reads straight back: outreach drafts, contacts after an enrich,
 *   runs right after "Run now", the uploaded inventory, settings, briefs.
 */
function consistencyFor(key: string): "strong" | "eventual" {
  return key === KEYS.dataset || key.startsWith("raw/") ? "eventual" : "strong";
}

/** The engine's `Store` over a site-wide Netlify Blobs store. Call it inside a request: Blobs reads its context then. */
export function blobsStore(): Store {
  // Strong at the store level because `list` takes no per-call consistency: an eventual list misses keys written a
  // moment ago, so drafts Lucy had just prepared were absent from Leads and from her own count for up to a minute.
  // Each `get` still chooses its own consistency below.
  const blobs = getStore({ name: STORE_NAME, consistency: "strong" });
  return {
    async get<T>(key: string): Promise<T | null> {
      return ((await blobs.get(key, { type: "json", consistency: consistencyFor(key) })) as T | null) ?? null;
    },
    async set<T>(key: string, value: T): Promise<void> {
      await blobs.setJSON(key, value);
    },
    async list(prefix: string): Promise<string[]> {
      const { blobs: entries } = await blobs.list({ prefix });
      return entries.map((entry) => entry.key).sort();
    },
    async delete(key: string): Promise<void> {
      await blobs.delete(key);
    },
    // Blobs' own conditional writes (@netlify/blobs 11: `onlyIfNew`, `onlyIfMatch` with an ETag; the result says
    // `modified`). The ETag is the version.
    async setIfAbsent<T>(key: string, value: T): Promise<boolean> {
      const { modified } = await blobs.setJSON(key, value, { onlyIfNew: true });
      return modified;
    },
    async getVersioned<T>(key: string): Promise<{ value: T; version: string } | null> {
      const found = await blobs.getWithMetadata(key, { type: "json", consistency: "strong" });
      if (!found || found.etag === undefined) return null;
      return { value: found.data as T, version: found.etag };
    },
    async setIfVersion<T>(key: string, value: T, version: string): Promise<boolean> {
      const { modified } = await blobs.setJSON(key, value, { onlyIfMatch: version });
      return modified;
    },
  };
}

/**
 * One request's view of a store: each key (and each list prefix) is read over the network once, however many loaders
 * ask for it. Any write drops the whole cache, so a read after a write is fresh. Callers get their own copy, so one
 * loader mutating a value cannot leak into another. Use per request only: a long-running job would see stale values.
 */
export function memoReads(store: Store): Store {
  let gets = new Map<string, Promise<unknown>>();
  let lists = new Map<string, Promise<string[]>>();
  const drop = <R>(write: Promise<R>): Promise<R> => {
    gets = new Map();
    lists = new Map();
    return write;
  };
  const memo = <V>(cache: Map<string, Promise<V>>, key: string, read: () => Promise<V>): Promise<V> => {
    let hit = cache.get(key);
    if (!hit) {
      hit = read();
      cache.set(key, hit);
      hit.catch(() => cache.get(key) === hit && cache.delete(key));
    }
    return hit.then((value) => structuredClone(value));
  };
  return {
    ...store,
    get: <T>(key: string) => memo(gets, key, () => store.get(key)) as Promise<T | null>,
    list: (prefix) => memo(lists, prefix, () => store.list(prefix)),
    set: (key, value) => drop(store.set(key, value)),
    delete: (key) => drop(store.delete(key)),
    ...(store.setIfAbsent && { setIfAbsent: (key, value) => drop(store.setIfAbsent!(key, value)) }),
    ...(store.setIfVersion && { setIfVersion: (key, value, v) => drop(store.setIfVersion!(key, value, v)) }),
  };
}
