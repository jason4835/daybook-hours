/**
 * `engine/markets` is loaded on first use, not at import time: every function imports the engine's index, and none of
 * them should fail to load because of Lucy's market steps. A market step whose module cannot load becomes a failed
 * step with a plain note. This does not keep the saved pages out of the other functions: the bundler inlines the
 * dynamic import, so every function carries `snapshot.json`. That is harmless (they are public city-page counts and
 * names), only some size.
 */
import type { MarketRef } from "../../shared/lucy";

export type MarketsModule = typeof import("../markets");

/** What the planners need from the markets module. */
export interface MarketsApi {
  listMarkets(): MarketRef[];
  resolveMarket(text: string): MarketRef | null;
}

/** Same value as `NEW_YORK` in engine/markets, kept here so nothing needs that module just to name New York. */
export const NEW_YORK: MarketRef = { id: "new-york", name: "New York", state: "NY", crawled: true };

/** New York alone: what the planners know when the markets module could not be loaded. */
export const NEW_YORK_ONLY: MarketsApi = {
  listMarkets: () => [NEW_YORK],
  resolveMarket: (text) => (/\b(new york|nyc|new-york)\b/i.test(text) ? NEW_YORK : null),
};

let loading: Promise<MarketsModule> | null = null;

export function loadMarkets(): Promise<MarketsModule> {
  loading ??= import("../markets").catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** The markets module's planner functions, or New York alone when it cannot be loaded. */
export async function marketsApi(): Promise<MarketsApi> {
  try {
    const m = await loadMarkets();
    return { listMarkets: () => m.listMarkets(), resolveMarket: (text) => m.resolveMarket(text) };
  } catch (error) {
    console.error("Lucy: the markets module could not be loaded:", error instanceof Error ? error.message : String(error));
    return NEW_YORK_ONLY;
  }
}
