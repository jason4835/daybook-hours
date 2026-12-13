/**
 * Zones and demand anchors. Coordinates first; neighborhood, address and ZIP keywords when a platform
 * gives no coordinates.
 */
import { ZONE_GEO, ZONES } from "../../shared/constants";
import type { AnchorKind, DemandAnchor, ZoneId, ZoneInfo } from "../../shared/types";
import { foldText } from "./normalize";

export interface LatLng {
  lat: number;
  lng: number;
}

/** Great-circle distance in metres. */
export function distanceM(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Manhattan shoreline, coarse (about 100 m), [lng, lat]. Enough to tell Midtown from Long Island City. */
const MANHATTAN: [number, number][] = [
  [-74.0194, 40.701],
  [-74.017, 40.713],
  [-74.013, 40.73],
  [-74.011, 40.74],
  [-74.009, 40.752],
  [-74.002, 40.762],
  [-73.994, 40.773],
  [-73.987, 40.782],
  [-73.97, 40.805],
  [-73.958, 40.823],
  [-73.947, 40.838],
  [-73.933, 40.857],
  [-73.92, 40.872],
  [-73.91, 40.878],
  [-73.93, 40.846],
  [-73.934, 40.818],
  [-73.933, 40.801],
  [-73.929, 40.796],
  [-73.942, 40.776],
  [-73.958, 40.759],
  [-73.968, 40.746],
  [-73.972, 40.735],
  [-73.975, 40.725],
  [-73.977, 40.711],
  [-73.994, 40.708],
  [-74.0, 40.705],
  [-74.009, 40.701],
];

/** Brooklyn / Queens line from Newtown Creek to Jamaica Bay, [lat, lng]; Brooklyn is west of it. */
const BROOKLYN_QUEENS: [number, number][] = [
  [40.739, -73.962],
  [40.716, -73.92],
  [40.695, -73.896],
  [40.683, -73.868],
  [40.64, -73.855],
];

function inPolygon(p: LatLng, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function isInManhattan(p: LatLng): boolean {
  return inPolygon(p, MANHATTAN);
}

function brooklynQueensLineLng(lat: number): number {
  const line = BROOKLYN_QUEENS;
  if (lat >= line[0][0]) return line[0][1];
  for (let i = 1; i < line.length; i++) {
    const [lat0, lng0] = line[i - 1];
    const [lat1, lng1] = line[i];
    if (lat >= lat1) return lng0 + ((lat - lat0) / (lat1 - lat0)) * (lng1 - lng0);
  }
  return line[line.length - 1][1];
}

/** Borough-level area for a point outside the five priority zones. */
function areaOf(p: LatLng): ZoneId {
  if (isInManhattan(p)) return "manhattan_other";
  if (p.lat < 40.65 && p.lng < -74.05) return p.lng < -74.21 ? "nj" : "staten_island";
  // West of the Hudson (Manhattan's west shore is never west of -74.02 north of the Battery).
  if (p.lat >= 40.69 && p.lng < -74.02) return "nj";
  if (p.lng < -74.045) return "nj";
  if (p.lat > 40.8 && p.lng < -73.935) return "nj";
  if (p.lat > 40.8) return p.lat < 40.92 ? "bronx" : "other";
  if (p.lat < 40.739 && p.lng < brooklynQueensLineLng(p.lat)) return "brooklyn";
  if (p.lat < 40.5 || p.lng > -73.7) return "other";
  return "queens";
}

/** Zone by coordinates, in a fixed order of checks (penn before midtown). */
export function zoneFromCoordinates(p: LatLng): ZoneId {
  const g = ZONE_GEO;
  if (distanceM(p, g.penn) <= g.penn.radiusM) return "penn";
  const manhattan = isInManhattan(p);
  if (manhattan && p.lat >= g.midtown.latMin && p.lat <= g.midtown.latMax) return "midtown";
  if (manhattan && p.lat < g.fidi.latMax && p.lng >= g.fidi.lngMin && p.lng <= g.fidi.lngMax) return "fidi";
  if (distanceM(p, g.jfk) <= g.jfk.radiusM) return "jfk";
  if (distanceM(p, g.lga) <= g.lga.radiusM) return "lga";
  return areaOf(p);
}

/** Keywords, most specific first. Matched against folded neighborhood and address text. */
const KEYWORDS: [RegExp, ZoneId][] = [
  [/\b(penn station|herald square|koreatown|garment district|madison square garden)\b/, "penn"],
  [/\b(midtown|times square|theater district|theatre district|hells kitchen|grand central|murray hill|turtle bay|rockefeller|bryant park|columbus circle|un plaza|united nations plaza|sutton place)\b/, "midtown"],
  [/\b(financial district|fidi|wall street|battery park|seaport)\b/, "fidi"],
  [/\b(jfk|kennedy airport|jamaica|south ozone park|ozone park|springfield gardens)\b/, "jfk"],
  [/\b(laguardia|la guardia|east elmhurst|flushing|astoria)\b/, "lga"],
  [/\b(staten island)\b/, "staten_island"],
  [/\b(bronx)\b/, "bronx"],
  [/\b(brooklyn|williamsburg|bushwick|boerum hill|sunset park|park slope|dumbo|cypress hills)\b/, "brooklyn"],
  [/\b(queens|long island city|lic|jackson heights|elmhurst|forest hills)\b/, "queens"],
  [/\b(new jersey|nj|jersey city|newark|secaucus|hoboken|fort lee|north bergen|elizabeth)\b/, "nj"],
  [/\b(manhattan|chelsea|soho|tribeca|nomad|harlem|upper east side|upper west side|lower east side|greenwich village|east village|chinatown|flatiron|gramercy|union square)\b/, "manhattan_other"],
];

const ZIP_ZONES: Record<string, ZoneId> = {
  "10001": "penn",
  "10119": "penn",
  "10121": "penn",
  "10122": "penn",
  "10017": "midtown",
  "10018": "midtown",
  "10019": "midtown",
  "10020": "midtown",
  "10022": "midtown",
  "10036": "midtown",
  "10152": "midtown",
  "10004": "fidi",
  "10005": "fidi",
  "10006": "fidi",
  "10038": "fidi",
  "10280": "fidi",
  "10281": "fidi",
  "10282": "fidi",
  "11430": "jfk",
  "11434": "jfk",
  "11436": "jfk",
  "11369": "lga",
  "11370": "lga",
  "11371": "lga",
};

export function zoneFromZip(zip: string | undefined): ZoneId | undefined {
  const z = (zip ?? "").trim().slice(0, 5);
  if (!/^\d{5}$/.test(z)) return undefined;
  if (ZIP_ZONES[z]) return ZIP_ZONES[z];
  const n = Number(z);
  if (n >= 10001 && n <= 10299) return "manhattan_other";
  if (n >= 10301 && n <= 10314) return "staten_island";
  if (n >= 10451 && n <= 10475) return "bronx";
  if (n >= 11201 && n <= 11256) return "brooklyn";
  if ((n >= 11004 && n <= 11109) || (n >= 11351 && n <= 11697)) return "queens";
  if (z.startsWith("07") || z.startsWith("08")) return "nj";
  return "other";
}

/**
 * Zone from a Manhattan grid address ("145 W 44th St", "155 East 50th Street"): the cross street places it between
 * 34th and 59th (Midtown) or elsewhere in Manhattan, and West 29th to 36th between 6th and 9th Avenue (house numbers
 * 100 to 499) is the Penn Station area. Only for addresses known to be in Manhattan (a 100xx-102xx ZIP, or a New York
 * / Manhattan city with no ZIP), since Brooklyn and Queens reuse numbered street names ("E 50th St, Brooklyn").
 */
export function zoneFromManhattanStreet(address: string | undefined, zip?: string, city?: string): ZoneId | undefined {
  const m = foldText(address ?? "").match(/^(\d+) (e|w|east|west) (\d{1,3})(?:st|nd|rd|th)? (?:st|street)\b/);
  if (!m) return undefined;
  const z = (zip ?? "").trim().slice(0, 5);
  const manhattanZip = /^\d{5}$/.test(z) && Number(z) >= 10001 && Number(z) <= 10299;
  const manhattanCity = !z && /^(new york|new york city|nyc|manhattan)$/.test(foldText(city ?? "new york"));
  if (!manhattanZip && !manhattanCity) return undefined;
  const house = Number(m[1]);
  const west = m[2].startsWith("w");
  const street = Number(m[3]);
  if (west && street >= 29 && street <= 36 && house >= 100 && house <= 499) return "penn";
  if (street >= 34 && street <= 59) return "midtown";
  return "manhattan_other";
}

function zoneFromText(text: string | undefined): ZoneId | undefined {
  const folded = foldText(text ?? "");
  if (!folded) return undefined;
  return KEYWORDS.find(([re]) => re.test(folded))?.[1];
}

interface Anchor extends LatLng {
  kind: AnchorKind;
  name: string;
}

/** Demand anchors. */
export const ANCHORS: Anchor[] = [
  { kind: "airport", name: "JFK Airport", lat: 40.6413, lng: -73.7781 },
  { kind: "airport", name: "LaGuardia Airport", lat: 40.7769, lng: -73.874 },
  { kind: "airport", name: "Newark Airport", lat: 40.6895, lng: -74.1745 },
  { kind: "transit", name: "Penn Station", lat: 40.7506, lng: -73.9935 },
  { kind: "transit", name: "Grand Central", lat: 40.7527, lng: -73.9772 },
  { kind: "transit", name: "Port Authority Bus Terminal", lat: 40.757, lng: -73.9903 },
  { kind: "transit", name: "Fulton Center", lat: 40.7102, lng: -74.0091 },
  { kind: "transit", name: "Atlantic Terminal", lat: 40.684, lng: -73.9776 },
  { kind: "transit", name: "Jamaica Station", lat: 40.6995, lng: -73.8085 },
  { kind: "hospital", name: "NYU Langone", lat: 40.7421, lng: -73.9739 },
  { kind: "hospital", name: "Mount Sinai", lat: 40.79, lng: -73.9526 },
  { kind: "hospital", name: "NewYork-Presbyterian/Weill Cornell", lat: 40.7648, lng: -73.9542 },
  { kind: "hospital", name: "Bellevue", lat: 40.7393, lng: -73.9757 },
  { kind: "hospital", name: "Memorial Sloan Kettering", lat: 40.7642, lng: -73.9563 },
  { kind: "hospital", name: "NewYork-Presbyterian/Columbia", lat: 40.8404, lng: -73.9419 },
  { kind: "business", name: "Midtown business district", lat: 40.7549, lng: -73.984 },
  { kind: "business", name: "Financial District", lat: 40.7075, lng: -74.0113 },
  { kind: "business", name: "Hudson Yards", lat: 40.7538, lng: -74.0011 },
  { kind: "business", name: "Downtown Brooklyn", lat: 40.6928, lng: -73.9903 },
  { kind: "business", name: "Long Island City", lat: 40.7447, lng: -73.9485 },
  { kind: "tourist", name: "Times Square", lat: 40.758, lng: -73.9855 },
  { kind: "tourist", name: "Empire State Building", lat: 40.7484, lng: -73.9857 },
  { kind: "tourist", name: "Central Park South", lat: 40.7646, lng: -73.9748 },
  { kind: "tourist", name: "9/11 Memorial", lat: 40.7115, lng: -74.0134 },
  { kind: "tourist", name: "Brooklyn Bridge", lat: 40.7061, lng: -73.9969 },
];

/** Nearest anchor of each kind, closest first. */
export function nearestAnchors(p: LatLng): DemandAnchor[] {
  const best = new Map<AnchorKind, DemandAnchor>();
  for (const a of ANCHORS) {
    const d = Math.round(distanceM(p, a));
    const current = best.get(a.kind);
    if (!current || d < current.distanceM) best.set(a.kind, { kind: a.kind, name: a.name, distanceM: d });
  }
  return [...best.values()].sort((x, y) => x.distanceM - y.distanceM);
}

function info(id: ZoneId, basis: ZoneInfo["basis"], anchors: DemandAnchor[]): ZoneInfo {
  return { id, label: ZONES[id].label, priority: ZONES[id].priority, basis, anchors };
}

function hasCoordinates(h: { lat?: number; lng?: number }): h is LatLng {
  return Number.isFinite(h.lat) && Number.isFinite(h.lng) && !(h.lat === 0 && h.lng === 0);
}

/** Zone and demand anchors for a place. */
export function assignZone(h: {
  lat?: number;
  lng?: number;
  address?: string;
  neighborhood?: string;
  zip?: string;
  city?: string;
  state?: string;
}): ZoneInfo {
  if (hasCoordinates(h)) return info(zoneFromCoordinates(h), "coordinates", nearestAnchors(h));
  const fromNeighborhood = zoneFromText(h.neighborhood);
  if (fromNeighborhood) return info(fromNeighborhood, "neighborhood", []);
  const fromAddress = zoneFromText([h.address, h.city].filter(Boolean).join(" "));
  if (fromAddress) return info(fromAddress, "address", []);
  const fromStreet = zoneFromManhattanStreet(h.address, h.zip, h.city);
  if (fromStreet) return info(fromStreet, "address", []);
  const fromZip = zoneFromZip(h.zip);
  if (fromZip) return info(fromZip, "zip", []);
  if (/^(nj|new jersey)$/i.test((h.state ?? "").trim())) return info("nj", "address", []);
  return info("other", "unknown", []);
}

/** Borough-level hint for stable hotel ids: coarse enough that small coordinate differences never change it. */
export function boroughOf(zone: ZoneId): string {
  switch (zone) {
    case "midtown":
    case "penn":
    case "fidi":
    case "manhattan_other":
      return "manhattan";
    case "jfk":
    case "lga":
    case "queens":
      return "queens";
    case "other":
      return "nyc";
    default:
      return zone.replace("_", "-");
  }
}
