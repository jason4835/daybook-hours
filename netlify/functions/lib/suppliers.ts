/**
 * Which aggregator supplies a Nappr hotel is a commercial relationship the client asked to keep private.
 * It is shown only in private mode or when the deployment sets DAYBOOK_PUBLIC_SUPPLIERS=1; otherwise every response
 * that carries leads, alerts or briefs goes through `hideSuppliers`. Listing the platforms a hotel sells on stays:
 * only the statement that Nappr gets the hotel through one of them is removed.
 */
import { PLATFORMS, ROOM_PLATFORMS } from "../../../shared/constants";
import type {
  Alert,
  Brief,
  CompetitorId,
  DataMode,
  Hotel,
  PlatformId,
  PriceComparison,
  SupplierTrace,
  SupplierTraceRow,
} from "../../../shared/types";
import type { Deps } from "./deps";

export function suppliersVisible(deps: Pick<Deps, "config">, mode: DataMode): boolean {
  return mode === "private" || Boolean(deps.config.publicSuppliers);
}

// ---------------------------------------------------------------------------------------------
// Response shaping
// ---------------------------------------------------------------------------------------------

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LABELS = (Object.keys(PLATFORMS) as PlatformId[])
  .filter((p) => p !== "nappr")
  .map((p) => PLATFORMS[p].label)
  .sort((a, b) => b.length - a.length)
  .map(escape)
  .join("|");

const AGGREGATOR = "an aggregator";
/** "Nappr through <platform>", "Nappr gets this hotel via <platform>": a clause naming Nappr, then via/through a label. */
const NAPPR_THEN_LABEL = new RegExp(`\\b(Nappr\\b[^.;:()]{0,60}?\\b(?:through|via|from))\\s+(?:${LABELS})\\b`, "gi");
/** "<platform>, the source of the Nappr listing", "<platform> (Nappr's supplier)". */
const LABEL_THEN_SOURCE = new RegExp(
  `\\b(?:${LABELS})\\b([^.;:]{0,40}?\\b(?:source|supplier|feed)\\b[^.;:]{0,20}?\\bNappr)`,
  "gi",
);

/**
 * A Nappr hotel page: `/hotel/{id}/{provider}/{country}/{city}/{slug}` on Nappr's site. Its id can be the supplier's own
 * id for the hotel and its provider code identifies the supplier, so the link would say what the rest hides.
 */
const NAPPR_HOTEL_URL = /(?:https?:\/\/)?(?:www\.)?nappr\.io\/hotel\/(?:[^\s"'<>()[\]]*[^\s"'<>()[\].,;:!?])?/gi;

/** The Nappr city page a hotel page belongs to (New York's when the link has no city): no id, no provider. */
function napprCityPage(url: string): string {
  const path = url.replace(/^[^/]*\/\/[^/]+|^[^/]+/, "").split(/[?#]/)[0];
  const m = path.match(/^\/hotel\/[^/]+\/[^/]+\/([a-z]{2})\/([a-z0-9-]+)(?:\/|$)/i);
  return m ? `https://www.nappr.io/hotels/${m[1].toLowerCase()}/${m[2].toLowerCase()}` : PLATFORMS.nappr.url;
}

/** Rewrites any sentence that says which platform Nappr gets a hotel through, and any Nappr hotel link in it. */
export function hideSupplierText(text: string): string {
  if (!/nappr/i.test(text)) return text;
  return text
    .replace(NAPPR_THEN_LABEL, `$1 ${AGGREGATOR}`)
    .replace(LABEL_THEN_SOURCE, (_match, rest: string) => `An aggregator${rest}`)
    .replace(NAPPR_HOTEL_URL, napprCityPage);
}

type Json = unknown;
type Obj = Record<string, unknown>;
/** Hotel id -> the platform Nappr gets it through. */
export type SupplierMap = ReadonlyMap<string, PlatformId>;

const isObj = (value: unknown): value is Obj => value !== null && typeof value === "object" && !Array.isArray(value);

/** Suppliers of Nappr hotels found among `hotels` (anything with `id`, `napprStatus` and `napprVia`). */
export function supplierMap(hotels: readonly Pick<Hotel, "id" | "napprStatus" | "napprVia">[]): Map<string, PlatformId> {
  const map = new Map<string, PlatformId>();
  for (const h of hotels) if (h.napprStatus === "via_aggregator" && h.napprVia) map.set(h.id, h.napprVia);
  return map;
}

/**
 * Every hotel (an object with `id`, `napprStatus: "via_aggregator"` and `napprVia`) anywhere inside `value`, and every
 * Nappr platform id (from a Nappr presence or a Nappr hotel link).
 */
function collectSuppliers(value: Json, into: Map<string, PlatformId>, napprIds: Set<string>): void {
  if (typeof value === "string") {
    for (const url of value.match(NAPPR_HOTEL_URL) ?? []) {
      const id = url.match(/\/hotel\/([^/?#]+)/i)?.[1];
      if (id) napprIds.add(id);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectSuppliers(item, into, napprIds);
    return;
  }
  if (!isObj(value)) return;
  if (typeof value.id === "string" && value.napprStatus === "via_aggregator" && typeof value.napprVia === "string") {
    into.set(value.id, value.napprVia as PlatformId);
  }
  if (value.platform === "nappr" && typeof value.platformHotelId === "string") napprIds.add(value.platformHotelId);
  for (const item of Object.values(value)) collectSuppliers(item, into, napprIds);
}

/** A price comparison between Nappr and the very platform that supplies that hotel to Nappr. */
export function isSupplierComparison(p: Pick<PriceComparison, "hotelId" | "competitor">, suppliers: SupplierMap): boolean {
  return suppliers.get(p.hotelId) === p.competitor.platform;
}

/** An alert that compares Nappr with the hotel's own supplier. */
function isSupplierAlert(value: Obj, suppliers: SupplierMap): boolean {
  return (
    value.type === "nappr_less_competitive" &&
    typeof value.hotelId === "string" &&
    typeof value.platform === "string" &&
    suppliers.get(value.hotelId) === value.platform
  );
}

function isComparison(value: unknown): value is PriceComparison {
  return isObj(value) && typeof value.hotelId === "string" && isObj(value.nappr) && isObj(value.competitor) && "flag" in value;
}

function walk(value: Json, suppliers: SupplierMap, napprIds: ReadonlySet<string>): Json {
  if (typeof value === "string") return hideSupplierText(value);
  if (Array.isArray(value)) {
    return value
      .filter((item) => !(isComparison(item) && isSupplierComparison(item, suppliers)))
      .filter((item) => !(isObj(item) && isSupplierAlert(item, suppliers)))
      .map((item) => walk(item, suppliers, napprIds));
  }
  if (!isObj(value)) return value;
  const source = value;
  const out: Obj = {};
  for (const [key, item] of Object.entries(source)) {
    if (key === "napprVia") continue;
    // Nappr's id for a hotel is the supplier's own id for it, so it would name the supplier: it goes, and so does any
    // other site's id equal to it (the supplier's own listing, which would pair the two).
    if (key === "platformHotelId" && (source.platform === "nappr" || (typeof item === "string" && napprIds.has(item)))) continue;
    out[key] = walk(item, suppliers, napprIds);
  }
  return out;
}

/**
 * The one response-shaping function for supplier privacy. A deep copy of `body` in which:
 * - no `napprVia`, no `platformHotelId` on a Nappr presence or price point, and none on another site's presence that
 *   equals a Nappr id in `body`;
 * - no price comparison (or "Nappr higher" alert) between Nappr and the platform that supplies that hotel;
 * - any text naming the platform Nappr gets a hotel through says "an aggregator";
 * - any Nappr hotel link (its path carries the supplier's id and provider code) is Nappr's city page instead.
 * Suppliers are read from the hotels inside `body`; pass `known` (from the view's hotels) for bodies without hotels,
 * such as the radar, alerts and briefs.
 */
export function hideSuppliers<T>(body: T, known?: SupplierMap): T {
  const suppliers = new Map(known ?? []);
  const napprIds = new Set<string>();
  collectSuppliers(body, suppliers, napprIds);
  return walk(body, suppliers, napprIds) as T;
}

/**
 * A brief without supplier comparisons: its top alerts are filtered like any alert, and its "Nappr higher" count drops
 * the supplier alerts of the brief's own two weeks (the window the weekly brief counts).
 */
export function hideBrief(brief: Brief | null, alerts: readonly Alert[], known: SupplierMap): Brief | null {
  if (!brief) return brief;
  const suppliers = new Map(known);
  const shaped = hideSuppliers(brief, suppliers);
  const monday = Date.parse(`${brief.weekOf}T00:00:00Z`);
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const since = iso(monday - 7 * 24 * 3600 * 1000);
  const until = iso(monday + 7 * 24 * 3600 * 1000);
  const removed = alerts.filter(
    (a) => a.date >= since && a.date < until && isSupplierAlert(a as unknown as Obj, suppliers),
  ).length;
  if (removed === 0 || !shaped?.counts) return shaped;
  return {
    ...shaped,
    counts: { ...shaped.counts, napprLessCompetitive: Math.max(0, shaped.counts.napprLessCompetitive - removed) },
  };
}

/** `hideSuppliers` unless the session may see suppliers. */
export function shapeSuppliers<T>(body: T, visible: boolean, known?: SupplierMap): T {
  return visible ? body : hideSuppliers(body, known);
}

// ---------------------------------------------------------------------------------------------
// Supplier trace (private mode, or a deployment that allows naming suppliers)
// ---------------------------------------------------------------------------------------------

const FLAG_ORDER: PriceComparison["flag"][] = ["nappr_higher", "parity", "nappr_lower", "not_comparable"];
const round1 = (n: number) => Math.round(n * 10) / 10;

export function buildSupplierTrace(hotels: Hotel[], prices: PriceComparison[]): SupplierTrace {
  const supplied = hotels.filter(
    (h): h is Hotel & { napprVia: PlatformId } => h.napprStatus === "via_aggregator" && h.napprVia !== undefined,
  );

  const counts = new Map<CompetitorId, number>();
  for (const h of supplied) counts.set(h.napprVia as CompetitorId, (counts.get(h.napprVia as CompetitorId) ?? 0) + 1);
  const share = [...counts]
    .map(([supplier, n]) => ({ supplier, hotels: n, pct: round1((n / supplied.length) * 100) }))
    .sort((a, b) => b.hotels - a.hotels || a.supplier.localeCompare(b.supplier));

  const rows: SupplierTraceRow[] = [];
  for (const h of supplied) {
    const comparison = prices.find((p) => p.hotelId === h.id && p.competitor.platform === h.napprVia);
    if (!comparison) continue;
    const listed = new Set(h.presence.map((p) => p.platform));
    rows.push({
      hotelId: h.id,
      name: h.name,
      zone: h.zone.id,
      supplier: h.napprVia as CompetitorId,
      nappr: comparison.nappr,
      supplierPrice: comparison.competitor,
      deltaPct: comparison.deltaPct,
      flag: comparison.flag,
      alsoOn: ROOM_PLATFORMS.filter((p) => p !== h.napprVia && listed.has(p)),
    });
  }
  rows.sort(
    (a, b) =>
      FLAG_ORDER.indexOf(a.flag) - FLAG_ORDER.indexOf(b.flag) || b.deltaPct - a.deltaPct || a.name.localeCompare(b.name),
  );

  return {
    share,
    rows,
    comparable: rows.filter((r) => r.flag !== "not_comparable").length,
    dearer: rows.filter((r) => r.flag === "nappr_higher").length,
  };
}
