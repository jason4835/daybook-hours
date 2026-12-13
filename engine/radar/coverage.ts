/**
 * Coverage: who lists which hotels, by zone, and which competitor hotels Nappr does not have.
 */
import { MIN_ROOM_PRICE, PLATFORM_ORDER, PRIORITY_ZONES, ZONE_ORDER } from "../../shared/constants";
import type { CoverageCell, CoverageGap, Hotel, Lead, PlatformId, PlatformSummary } from "../../shared/types";

export const COMPETITORS: PlatformId[] = ["dayuse", "hotelsbyday", "byhours", "daybreak", "resortpass"];

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round(((s[mid - 1] + s[mid]) / 2) * 100) / 100;
}

function listedOn(hotels: Hotel[], platform: PlatformId): Hotel[] {
  return hotels.filter((h) => h.presence.some((p) => p.platform === platform));
}

export function platformSummaries(hotels: Hotel[]): PlatformSummary[] {
  return PLATFORM_ORDER.flatMap((platform): PlatformSummary[] => {
    const listed = listedOn(hotels, platform);
    if (listed.length === 0) return [];
    const presences = listed.map((h) => h.presence.find((p) => p.platform === platform)!);
    return [{
      platform,
      total: listed.length,
      notOnNappr: listed.filter((h) => h.napprStatus === "not_on_nappr").length,
      onNapprViaAggregator: listed.filter((h) => h.napprStatus === "via_aggregator").length,
      // A "from" price under MIN_ROOM_PRICE is a parking pass or an add-on, not a room.
      medianFromPrice: median(presences.flatMap((p) => (p.fromPrice !== undefined && p.fromPrice >= MIN_ROOM_PRICE ? [p.fromPrice] : []))),
      capturedAt: presences.reduce((acc, p) => (p.capturedAt > acc ? p.capturedAt : acc), ""),
    }];
  });
}

/** Full platform x zone grid for every platform that lists at least one hotel, so the matrix has no holes. */
export function coverageCells(hotels: Hotel[]): CoverageCell[] {
  const cells: CoverageCell[] = [];
  for (const platform of PLATFORM_ORDER) {
    const listed = listedOn(hotels, platform);
    if (listed.length === 0) continue;
    for (const zone of ZONE_ORDER) {
      const inZone = listed.filter((h) => h.zone.id === zone);
      cells.push({ platform, zone, listed: inZone.length, notOnNappr: inZone.filter((h) => h.napprStatus === "not_on_nappr").length });
    }
  }
  return cells;
}

/** Hotels a competitor sells that Nappr does not, priority zones first, then Dayuse first, then lead score. */
export function coverageGaps(hotels: Hotel[], leads: Lead[] = []): CoverageGap[] {
  const scoreById = new Map(leads.map((l) => [l.id, l.score.total]));
  const gaps: CoverageGap[] = hotels
    .filter((h) => h.napprStatus === "not_on_nappr")
    .map((h) => {
      const platforms = h.presence.map((p) => p.platform).filter((p) => COMPETITORS.includes(p));
      const prices = h.presence
        .filter((p) => COMPETITORS.includes(p.platform) && p.fromPrice !== undefined && p.fromPrice >= MIN_ROOM_PRICE)
        .map((p) => p.fromPrice as number);
      return {
        hotelId: h.id,
        name: h.name,
        zone: h.zone.id,
        platforms,
        fromPrice: prices.length ? Math.min(...prices) : undefined,
        rating: h.rating,
        stars: h.stars,
        leadScore: scoreById.get(h.id),
      };
    })
    .filter((g) => g.platforms.length > 0);
  const priority = (g: CoverageGap) => (PRIORITY_ZONES.includes(g.zone) ? 0 : 1);
  const onDayuse = (g: CoverageGap) => (g.platforms.includes("dayuse") ? 0 : 1);
  return gaps.sort(
    (a, b) =>
      priority(a) - priority(b) ||
      onDayuse(a) - onDayuse(b) ||
      (b.leadScore ?? -1) - (a.leadScore ?? -1) ||
      b.platforms.length - a.platforms.length ||
      a.name.localeCompare(b.name),
  );
}
