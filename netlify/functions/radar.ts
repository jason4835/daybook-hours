import type { Config } from "@netlify/functions";
import type { MapHotel, RadarResponse } from "../../shared/api";
import { netlify, type ApiHandler } from "./lib/app";
import { loadView } from "./lib/data";
import { allowMethods, json } from "./lib/http";
import { fromPriceOf, platformsOf } from "./lib/rows";
import { buildSupplierTrace, hideSuppliers, suppliersVisible } from "./lib/suppliers";
import { hotelHours } from "../../engine/clock";

export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET");
  const view = await loadView(deps, session);
  const scores = new Map(view.leads.map((lead) => [lead.id, lead.score.total]));
  const map: MapHotel[] = view.hotels.flatMap((hotel) =>
    hotel.lat === undefined || hotel.lng === undefined
      ? []
      : [
          {
            id: hotel.id,
            name: hotel.name,
            lat: hotel.lat,
            lng: hotel.lng,
            zone: hotel.zone.id,
            napprStatus: hotel.napprStatus,
            platforms: platformsOf(hotel),
            score: scores.get(hotel.id),
            fromPrice: fromPriceOf(hotel),
            hours: hotelHours(hotel),
          },
        ],
  );
  if (suppliersVisible(deps, view.mode)) {
    const supplierTrace = buildSupplierTrace(view.hotels, view.radar.prices);
    return json<RadarResponse>({ radar: view.radar, freshness: view.freshness, map, supplierTrace });
  }
  return json<RadarResponse>(hideSuppliers({ radar: view.radar, freshness: view.freshness, map }));
};

export default netlify(handle);

export const config: Config = {
  path: "/api/radar",
  // Read-only, but each call is a metered function run: a generous 120 per minute per visitor IP.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
