/**
 * Small records that many requests change at once: the AI budget, the guests' daily allowances, sign-in failures.
 * A plain read then write lets parallel requests all read the same count and all pass, so every change here is a
 * compare-and-set: read the value with its version, write only if nobody wrote in between, otherwise read again.
 * After a few lost races the change is refused rather than forced, so a burst can be refused but never let past a cap.
 */
import type { Store } from "../../../engine";

/** Compare-and-set attempts before a change is refused. Each lost race means another request committed, so a cap is reached quickly. */
export const CAS_TRIES = 10;

/** `declined`: `change` returned null (a cap was reached), nothing written. `busy`: too many writers at once. */
export type Update<T> = { status: "written"; value: T } | { status: "declined" } | { status: "busy" };

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Applies `change` to the JSON at `key` atomically. `change` sees the current value (null when there is none) and
 * returns the next one, or null to write nothing. It may run more than once, so it must not have side effects.
 */
export async function updateJson<T>(store: Store, key: string, change: (current: T | null) => T | null): Promise<Update<T>> {
  // Every shipped store (Blobs, memory, file) has conditional writes. One without them fails closed, as lib/whop.ts
  // does: a plain write would let a cap go soft without anyone noticing.
  if (!store.getVersioned || !store.setIfVersion || !store.setIfAbsent) throw new Error("The store has no conditional writes");
  for (let attempt = 0; attempt < CAS_TRIES; attempt++) {
    // A short random wait after a lost race spreads the writers out, so fewer of them collide again.
    if (attempt > 0) await pause(Math.random() * 10 * attempt);
    const found = await store.getVersioned<T>(key);
    const next = change(found ? found.value : null);
    if (next === null) return { status: "declined" };
    const written = found ? await store.setIfVersion(key, next, found.version) : await store.setIfAbsent(key, next);
    if (written) return { status: "written", value: next };
  }
  return { status: "busy" };
}

export interface Count {
  count: number;
}

/**
 * Takes one of `limit` slots at `key` (a `Count`, usually one per UTC day). `full` when all are taken, `busy` when the
 * write could not be committed; either way nothing was taken and the caller must refuse.
 */
export async function takeSlot(store: Store, key: string, limit: number): Promise<"taken" | "full" | "busy"> {
  const result = await updateJson<Count>(store, key, (current) => {
    const count = current?.count ?? 0;
    return count < limit ? { count: count + 1 } : null;
  });
  return result.status === "written" ? "taken" : result.status === "declined" ? "full" : "busy";
}

/**
 * Gives back one slot at `key` (work that turned out to cost nothing), keeping the record's other fields. Best effort:
 * never throws.
 */
export async function releaseSlot(store: Store, key: string): Promise<void> {
  try {
    await updateJson<Count>(store, key, (current) => (current && current.count > 0 ? { ...current, count: current.count - 1 } : null));
  } catch (error) {
    console.error(`Could not give back a slot at ${key}:`, error instanceof Error ? error.message : String(error));
  }
}
