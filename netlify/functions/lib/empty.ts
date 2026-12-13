import type { Dataset } from "../../../engine";

/** A valid dataset with nothing in it: what the API serves before the first crawl or seed. */
export function emptyDataset(capturedAt: string): Dataset {
  return {
    snapshot: { date: capturedAt.slice(0, 10), capturedAt, inventoryMode: "demo", hotels: [], listings: [] },
    inventory: null,
    leads: [],
    radar: {
      generatedAt: capturedAt,
      inventoryMode: "demo",
      platforms: [],
      coverage: [],
      gaps: [],
      prices: [],
      slots: [],
    },
    alerts: [],
    brief: null,
    runs: [],
  };
}
