/**
 * Radar desk: coverage, prices, slots, alerts and the weekly brief.
 */
import type { Hotel, Lead, NapprInventory, Radar } from "../../shared/types";
import { coverageCells, coverageGaps, platformSummaries } from "./coverage";
import { priceComparisons, slotComparisons } from "./prices";

export { diffSnapshots, sortAlerts } from "./alerts";
export { buildBrief, withCurrentLeads, writeBriefSummary } from "./brief";
export { coverageCells, coverageGaps, platformSummaries } from "./coverage";
export { dayPrices, dayRatio, priceComparisons, pricePoints, slotComparisons, slotFlags, tonightMarket, windowOf } from "./prices";

/**
 * Coverage, price and slot comparisons. Nappr's side comes from each hotel's `nappr` presence, which
 * `resolveHotels` built from `inventory`; `inventory` here only sets the mode the radar reports.
 */
export function buildRadar(hotels: Hotel[], inventory: NapprInventory | null, leads?: Lead[]): Radar {
  return {
    generatedAt: new Date().toISOString(),
    inventoryMode: inventory?.mode ?? "demo",
    platforms: platformSummaries(hotels),
    coverage: coverageCells(hotels),
    gaps: coverageGaps(hotels, leads),
    prices: priceComparisons(hotels),
    slots: slotComparisons(hotels),
  };
}
