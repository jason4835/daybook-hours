/**
 * Priority-zone outlines for the Radar map, from ZONE_GEO. Pure; returns GeoJSON.
 */
import { ZONE_GEO, ZONES } from "@shared/constants";
import type { ZoneId } from "@shared/types";

type Ring = [number, number][];

/** Circle polygon around a centre, radius in metres (equirectangular approximation, fine at city scale). */
export function circleRing(lat: number, lng: number, radiusM: number, steps = 64): Ring {
  const ring: Ring = [];
  const dLat = radiusM / 111_320;
  const dLng = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    ring.push([round(lng + dLng * Math.cos(t)), round(lat + dLat * Math.sin(t))]);
  }
  return ring;
}

function round(n: number) {
  return Math.round(n * 1e6) / 1e6;
}

function box(lngMin: number, latMin: number, lngMax: number, latMax: number): Ring {
  return [
    [lngMin, latMin],
    [lngMax, latMin],
    [lngMax, latMax],
    [lngMin, latMax],
    [lngMin, latMin],
  ];
}

export interface ZoneFeature {
  type: "Feature";
  properties: { id: ZoneId; label: string };
  geometry: { type: "Polygon"; coordinates: Ring[] };
}

export function priorityZoneFeatures(): { type: "FeatureCollection"; features: ZoneFeature[] } {
  const g = ZONE_GEO;
  const f = (id: ZoneId, ring: Ring): ZoneFeature => ({ type: "Feature", properties: { id, label: ZONES[id].label }, geometry: { type: "Polygon", coordinates: [ring] } });
  return {
    type: "FeatureCollection",
    features: [
      // Midtown: 34th to 59th St across Manhattan's width (approximate river-to-river longitudes).
      f("midtown", box(-74.008, g.midtown.latMin, -73.958, g.midtown.latMax)),
      f("penn", circleRing(g.penn.lat, g.penn.lng, g.penn.radiusM)),
      f("fidi", box(g.fidi.lngMin, 40.7, g.fidi.lngMax, g.fidi.latMax)),
      f("jfk", circleRing(g.jfk.lat, g.jfk.lng, g.jfk.radiusM)),
      f("lga", circleRing(g.lga.lat, g.lga.lng, g.lga.radiusM)),
    ],
  };
}
