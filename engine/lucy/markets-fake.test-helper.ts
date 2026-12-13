/** A stand-in for `engine/markets` (built in parallel): a few markets and a resolver, for Lucy's tests. */
import { vi } from "vitest";
import type { MarketRef, MarketRow, ProspectRow } from "../../shared/lucy";

export const NEW_YORK: MarketRef = { id: "new-york", name: "New York", state: "NY", crawled: true };
export const PHILADELPHIA: MarketRef = { id: "philadelphia", name: "Philadelphia", state: "PA", crawled: false };
export const CHICAGO: MarketRef = { id: "chicago", name: "Chicago", state: "IL", crawled: false };

const NAMES: [RegExp, MarketRef][] = [
  [/\b(philadelphia|philly)\b/i, PHILADELPHIA],
  [/\bchicago\b/i, CHICAGO],
  [/\b(new york|nyc|new-york)\b/i, NEW_YORK],
];

export function prospect(id: string, onNappr: ProspectRow["onNappr"] = "no"): ProspectRow {
  return { id, name: `Hotel ${id}`, listings: [{ platform: "dayuse", fromPrice: 99 }], onNappr, score: 70, reasons: ["Listed on Dayuse"] };
}

export function marketRow(market: MarketRef, gap: number): MarketRow {
  return {
    market,
    counts: { dayuse: 30 },
    competitorHotels: 30,
    napprPublic: 30 - gap,
    gap,
    text: `30 hotels sell day rooms in ${market.name}; Nappr’s page shows ${30 - gap}.`,
    source: "saved",
    readOn: "2026-12-11",
  };
}

export const fakeMarkets = {
  NEW_YORK,
  listMarkets: vi.fn(() => [NEW_YORK, CHICAGO, PHILADELPHIA]),
  resolveMarket: vi.fn((text: string): MarketRef | null => NAMES.find(([re]) => re.test(text))?.[1] ?? null),
  scanMarket: vi.fn(async (market: MarketRef) => ({
    market,
    rows: [prospect("a"), prospect("b", "yes"), prospect("c")],
    sites: [{ platform: "dayuse" as const, source: "live" as const, hotels: 3 }],
    unread: [{ platform: "byhours" as const, reason: "The page could not be read." }],
    readOn: "2026-12-12",
    cost: { stringCalls: 2, stringCredits: 6 },
  })),
  crawlCounts: vi.fn((snapshot: { date: string; hotels: unknown[] }) => ({ sites: { nappr: snapshot.hotels.length }, readOn: snapshot.date })),
  // With the crawl's counts New York leads, labelled "dataset", as the real module does with a big enough gap.
  rankMarkets: vi.fn(async (limit: number, newYork?: { sites: { nappr?: number | null }; readOn: string } | null) => ({
    rows: [
      ...(newYork ? [{ ...marketRow(NEW_YORK, 30 - (newYork.sites.nappr ?? 0)), source: "dataset" as const, readOn: newYork.readOn }] : []),
      marketRow(CHICAGO, 12),
      marketRow(PHILADELPHIA, 8),
    ].slice(0, limit),
    readOn: "2026-12-11",
  })),
};
