import type { Config } from "@netlify/functions";
import { buildClock, hotelHours } from "../../engine/clock";
import type { ClockBrush, ClockResponse, CountedClockFinding } from "../../shared/api";
import { ZONE_ORDER, ZONES } from "../../shared/constants";
import type { HotelHours, ZoneId } from "../../shared/types";
import { brushCounts, parseHoursParam, type HourRange } from "../../shared/hours";
import { netlify, type ApiHandler } from "./lib/app";
import { loadView } from "./lib/data";
import { allowMethods, badRequest, json } from "./lib/http";

/**
 * Where a citywide stretch's leads are: the fewest zones, at most 3, largest first, holding more than half of them.
 * Undefined when none would fill it or no 3 zones hold half. Counted per zone by the same function as `wouldFill`.
 */
export function mostlyIn(leadHours: readonly (HotelHours & { zone: ZoneId })[], range: HourRange): CountedClockFinding["mostlyIn"] {
  const byZone = new Map<ZoneId, (HotelHours & { zone: ZoneId })[]>();
  for (const h of leadHours) byZone.set(h.zone, [...(byZone.get(h.zone) ?? []), h]);
  const counts = [...byZone]
    .map(([zone, list]) => ({ zone, label: ZONES[zone]?.label ?? zone, hotels: brushCounts(list, range).wouldFill }))
    .filter((z) => z.hotels > 0)
    .sort((a, b) => b.hotels - a.hotels || ZONE_ORDER.indexOf(a.zone) - ZONE_ORDER.indexOf(b.zone));
  const total = counts.reduce((n, z) => n + z.hotels, 0);
  if (total === 0) return undefined;
  const out: NonNullable<CountedClockFinding["mostlyIn"]> = [];
  let held = 0;
  for (const z of counts.slice(0, 3)) {
    out.push(z);
    held += z.hotels;
    if (held * 2 > total) return out;
  }
  return undefined;
}

/** The market clock over what this session sees: the public dataset, or private mode when signed in. */
export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET");
  const query = new URL(req.url).searchParams;
  const range = query.has("hours") ? parseHoursParam(query.get("hours")) : null;
  if (query.has("hours") && !range) {
    throw badRequest('hours must be "FROM-TO" in whole hours, 0 <= FROM < TO <= 24, e.g. "18-22".', "bad_hours");
  }
  const view = await loadView(deps, session);
  const engineClock = buildClock(view.hotels, view.mode, view.radar.generatedAt);
  // Each finding carries the count behind its link to Leads: the leads /api/leads lists for `?hours=` (and `&zone=`
  // for a zone's finding), counted by the shared function from the same rows' hours, so the link and the list agree.
  // (Leads leave out hotels Nappr already sells direct; the clock's cells and `brush` below count every hotel.)
  const leadHours = view.leads.map((lead) => ({ zone: lead.hotel.zone.id, ...hotelHours(lead.hotel) }));
  const clock = {
    ...engineClock,
    findings: engineClock.findings.map((f): CountedClockFinding => {
      const wouldFill = brushCounts(f.zone === "all" ? leadHours : leadHours.filter((h) => h.zone === f.zone), f).wouldFill;
      const where = f.zone === "all" ? mostlyIn(leadHours, f) : undefined;
      return where ? { ...f, wouldFill, mostlyIn: where } : { ...f, wouldFill };
    }),
  };
  const body: ClockResponse = { clock, freshness: view.freshness };
  // Without `?hours=` the counts are for the first finding's stretch.
  const first = clock.findings[0];
  const stretch = range ?? (first ? { fromHour: first.fromHour, toHour: first.toHour } : null);
  if (stretch) {
    // The same hotels as the clock's cells (every hotel with an hour on a room site or Nappr; the others add
    // nothing), counted once by the shared function, so the brushed sentence and the findings cannot disagree.
    const hours = view.hotels.map(hotelHours).filter((h) => (h.market | h.nappr) !== 0);
    body.brush = { fromHour: stretch.fromHour, toHour: stretch.toHour, ...brushCounts(hours, stretch) } satisfies ClockBrush;
  }
  return json<ClockResponse>(body);
};

export default netlify(handle);

export const config: Config = {
  path: "/api/clock",
  // Read-only, but each call is a metered function run: a generous 120 per minute per visitor IP.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
