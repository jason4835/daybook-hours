/**
 * Supplier fixtures for the privacy tests. The bundled dataset names no supplier, so a test that proves suppliers are
 * hidden first gives the dataset one, for each room platform in turn: no platform is singled out, and the behaviour is
 * proved for all of them.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Dataset } from "../../../engine";
import { NAPPR_ORIGIN } from "../../../engine/adapters/nappr";
import { PLATFORMS, ROOM_PLATFORMS } from "../../../shared/constants";
import type { CompetitorId, Hotel, PlatformPresence, PriceComparison } from "../../../shared/types";

/** Every platform Nappr could get a hotel through in these tests. */
export const SUPPLIERS: CompetitorId[] = ROOM_PLATFORMS.filter((p) => p !== "direct");

/** A provider code for the tests' own mapping. */
export const TEST_PROVIDER_CODE = "7";

/** A Nappr hotel page as Nappr builds them: `/hotel/{id}/{provider}/{country}/{city}/{slug}`. */
export function napprHotelUrl(id: string, code = TEST_PROVIDER_CODE, slug = "hotel-example"): string {
  return `${NAPPR_ORIGIN}/hotel/${id}/${code}/us/new-york-ny-usa/${slug}?date=2026-12-13`;
}

/** A platform label next to supplier wording, for every platform label but Nappr's. */
export const SUPPLIER_STATEMENT = (() => {
  const label = Object.values(PLATFORMS)
    .map((p) => p.label)
    .filter((l) => l !== "Nappr")
    .join("|");
  return new RegExp(`\\b(?:via|through)\\s+(?:${label})\\b|\\b(?:${label})\\b[^.;"]{0,40}\\b(?:source|supplier)\\b[^.;"]{0,20}\\bNappr`, "i");
})();

let seedMemo: Promise<Dataset> | null = null;
/** A fresh copy of the bundled dataset. */
export function seed(): Promise<Dataset> {
  seedMemo ??= readFile(join(process.cwd(), "seed", "seed.json"), "utf8").then((text) => JSON.parse(text) as Dataset);
  return seedMemo.then((d) => structuredClone(d));
}

/**
 * The dataset as a private crawl with a provider mapping would leave it, with `supplier` as the platform Nappr gets its
 * hotels through: every hotel on Nappr through an aggregator and listed on `supplier` gets `napprVia`, its Nappr
 * listing carries the supplier's id and a Nappr hotel link, and Radar compares its Nappr price with the supplier's.
 * Mutates and returns `dataset`.
 */
export function withSupplier(dataset: Dataset, supplier: CompetitorId): Dataset {
  const supplied = new Map<string, PlatformPresence>();
  const supply = (h: Hotel) => {
    if (h.napprStatus !== "via_aggregator") return;
    const own = h.presence.find((p) => p.platform === supplier);
    const nappr = h.presence.find((p) => p.platform === "nappr");
    if (!own || !nappr) return;
    h.napprVia = supplier;
    const id = own.platformHotelId ?? `${supplier}-${h.id}`;
    own.platformHotelId = id;
    nappr.platformHotelId = id;
    nappr.url = napprHotelUrl(id, TEST_PROVIDER_CODE, h.id);
    supplied.set(h.id, own);
  };
  dataset.snapshot.hotels.forEach(supply);
  dataset.leads.forEach((l) => supply(l.hotel));

  const template = dataset.radar.prices[0];
  for (const [hotelId, own] of supplied) {
    const existing = dataset.radar.prices.find((p) => p.hotelId === hotelId && p.competitor.platform === supplier);
    const nappr = dataset.snapshot.hotels.find((h) => h.id === hotelId)!.presence.find((p) => p.platform === "nappr")!;
    if (existing) {
      existing.nappr = { ...existing.nappr, url: nappr.url, platformHotelId: nappr.platformHotelId } as PriceComparison["nappr"];
      continue;
    }
    if (!template) continue;
    const name = dataset.snapshot.hotels.find((h) => h.id === hotelId)!.name;
    dataset.radar.prices.push({
      ...structuredClone(template),
      hotelId,
      name,
      nappr: { ...structuredClone(template.nappr), url: nappr.url, platformHotelId: nappr.platformHotelId } as PriceComparison["nappr"],
      competitor: { ...structuredClone(template.competitor), platform: supplier, url: own.url },
    });
  }
  return dataset;
}

/** A supplied hotel's id, for tests that need one. */
export function suppliedHotels(dataset: Dataset): Hotel[] {
  return dataset.snapshot.hotels.filter((h) => h.napprStatus === "via_aggregator" && h.napprVia);
}
