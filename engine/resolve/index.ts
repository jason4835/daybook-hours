/**
 * Entity resolution: one canonical Hotel per real property across every platform, with its Nappr status.
 */
import { MIN_ROOM_PRICE, PLATFORMS } from "../../shared/constants";
import type {
  Hotel,
  Listing,
  NapprInventory,
  NapprInventoryHotel,
  NapprProviders,
  NapprStatus,
  Offer,
  PlatformId,
  PlatformPresence,
  SourceLink,
  TimeSlot,
  ZoneInfo,
} from "../../shared/types";
import { isMotel } from "./brands";
import { matchListings, nameKey, nameSimilarity, sameName, type NameKey } from "./match";
import { slugify, stableHash } from "./normalize";
import { assignZone, boroughOf, distanceM } from "./zones";

export { normalizeName, foldText, slugify, stableHash, streetNumber } from "./normalize";
export { assignZone, distanceM, nearestAnchors, zoneFromCoordinates, isInManhattan } from "./zones";
export { detectBrand, isMotel } from "./brands";
export { matchListings, nameKey, nameSimilarity } from "./match";

/** Comparable day-room prices (some sites list $10 parking passes and $1,000+ event spaces alongside day rooms). */
export const SANE_PRICE_MIN = MIN_ROOM_PRICE;
export const SANE_PRICE_MAX = 700;

/**
 * A Nappr hotel URL carries a provider code (/hotel/{id}/{provider}/...); a deployment may map codes to platforms with
 * DAYBOOK_NAPPR_PROVIDERS, "code=platformId,code=platformId". Unknown platforms, Nappr itself and malformed entries
 * are ignored; unset or empty means no mapping.
 */
export function parseNapprProviders(raw: string | undefined): NapprProviders {
  const map: Record<string, PlatformId> = {};
  for (const entry of (raw ?? "").split(",")) {
    const [code, platform] = entry.split("=").map((part) => part?.trim());
    if (!code || !platform || platform === "nappr" || !Object.hasOwn(PLATFORMS, platform)) continue;
    map[code] = platform as PlatformId;
  }
  return map;
}

/** Platforms Nappr can source inventory through: every listing site but Nappr itself and hotels' own sites. */
const AGGREGATORS = new Set<PlatformId>((Object.keys(PLATFORMS) as PlatformId[]).filter((p) => p !== "nappr" && p !== "direct"));

/** Which record's facts win when several platforms describe the same hotel. */
const FACT_PRIORITY: (PlatformId | "inventory")[] = [
  "inventory",
  "hotelsbyday",
  "dayuse",
  "nappr",
  "byhours",
  "daybreak",
  "resortpass",
  "direct",
];
/** Dayuse publishes geocoded points; prefer them for coordinates. */
const COORD_PRIORITY: (PlatformId | "inventory")[] = ["dayuse", "hotelsbyday", "inventory", "nappr", "byhours", "daybreak", "resortpass", "direct"];

interface Rec {
  idx: number;
  /** "inventory" for Nappr inventory rows, otherwise the listing's platform. */
  source: PlatformId | "inventory";
  name: string;
  key: NameKey;
  lat?: number;
  lng?: number;
  address?: string;
  listing?: Listing;
  inv?: NapprInventoryHotel;
  /**
   * Shared id space: "{platform}:{id}" for a platform's own cards, for Nappr cards whose provider code the deployment
   * maps to that platform, and for inventory rows from that platform.
   */
  joinKey?: string;
}

/** Provider segment of a Nappr hotel URL, e.g. "/hotel/1603/0/us/..." -> "0". */
export function napprProvider(url: string): string | undefined {
  return url.match(/\/hotel\/[^/]+\/([^/?#]+)\//)?.[1];
}

function mappedProvider(url: string, providers: NapprProviders): PlatformId | undefined {
  const code = napprProvider(url);
  return code !== undefined && Object.hasOwn(providers, code) ? providers[code] : undefined;
}

function joinKeyOf(listing: Listing, providers: NapprProviders): string | undefined {
  if (listing.platform === "nappr") {
    const via = mappedProvider(listing.url, providers);
    return via ? `${via}:${listing.platformHotelId}` : undefined;
  }
  return `${listing.platform}:${listing.platformHotelId}`;
}

function finite(n: number | undefined): number | undefined {
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

function toRecords(listings: Listing[], inventory: NapprInventory | null, providers: NapprProviders): Rec[] {
  const recs: Rec[] = listings.map((listing, idx) => ({
    idx,
    source: listing.platform,
    name: listing.name,
    key: nameKey(listing.name, [{ brand: listing.brand, chain: listing.chain, group: listing.group }]),
    lat: finite(listing.lat),
    lng: finite(listing.lng),
    address: listing.address,
    listing,
    joinKey: joinKeyOf(listing, providers),
  }));
  for (const inv of inventory?.hotels ?? []) {
    recs.push({
      idx: recs.length,
      source: "inventory",
      name: inv.name,
      key: nameKey(inv.name),
      lat: finite(inv.lat),
      lng: finite(inv.lng),
      address: inv.address,
      inv,
      joinKey: inv.source === "nappr" ? `nappr:${inv.hotelId}` : `${inv.source}:${inv.hotelId}`,
    });
  }
  return recs;
}

class Clusters {
  private parent: number[];
  readonly members: Map<number, Rec[]>;
  /** Weakest merge edge per cluster root. */
  readonly confidence: Map<number, number>;

  constructor(recs: Rec[]) {
    this.parent = recs.map((_, i) => i);
    this.members = new Map(recs.map((r, i) => [i, [r]]));
    this.confidence = new Map(recs.map((_, i) => [i, 1]));
  }

  find(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]];
      i = this.parent[i];
    }
    return i;
  }

  union(a: number, b: number, confidence: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    const [keep, drop] = ra < rb ? [ra, rb] : [rb, ra];
    this.parent[drop] = keep;
    this.members.set(keep, [...(this.members.get(keep) ?? []), ...(this.members.get(drop) ?? [])]);
    this.members.delete(drop);
    this.confidence.set(keep, Math.min(this.confidence.get(keep) ?? 1, this.confidence.get(drop) ?? 1, confidence));
    this.confidence.delete(drop);
  }
}

/**
 * Two listings from the same platform are normally two hotels. The exception is a platform listing one property
 * twice under the same name (HotelsByDay: New York Hilton Midtown 2347/3279, Hilton Brooklyn New York 2045/3550).
 */
function compatible(a: Rec[], b: Rec[]): boolean {
  for (const x of a) {
    for (const y of b) {
      if (x.source !== y.source) continue;
      if (!sameName(x.key, y.key)) return false;
      if (x.lat !== undefined && y.lat !== undefined && x.lng !== undefined && y.lng !== undefined) {
        if (distanceM({ lat: x.lat, lng: x.lng }, { lat: y.lat, lng: y.lng }) > 120) return false;
      }
    }
  }
  return true;
}

function cluster(recs: Rec[]): Clusters {
  const clusters = new Clusters(recs);

  // 1. Exact joins on the shared id space, sanity-checked by name or place.
  const byJoin = new Map<string, Rec[]>();
  for (const r of recs) if (r.joinKey) byJoin.set(r.joinKey, [...(byJoin.get(r.joinKey) ?? []), r]);
  for (const group of byJoin.values()) {
    for (let i = 1; i < group.length; i++) {
      const a = group[0];
      const b = group[i];
      const near =
        a.lat !== undefined && b.lat !== undefined && a.lng !== undefined && b.lng !== undefined
          ? distanceM({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng }) <= 150
          : false;
      if (nameSimilarity(a.key, b.key) >= 0.5 || near) clusters.union(a.idx, b.idx, 1);
    }
  }

  // 2. Fuzzy matches, strongest first, never merging two different hotels from one platform.
  const candidates: { a: number; b: number; confidence: number }[] = [];
  for (let i = 0; i < recs.length; i++) {
    for (let j = i + 1; j < recs.length; j++) {
      const a = recs[i];
      const b = recs[j];
      const sameSource = a.source === b.source;
      if (sameSource && !sameName(a.key, b.key)) continue;
      const m = matchListings(a, b);
      if (m.confidence > 0) candidates.push({ a: i, b: j, confidence: m.confidence });
    }
  }
  candidates.sort((x, y) => y.confidence - x.confidence || x.a - y.a || x.b - y.b);
  for (const c of candidates) {
    const ra = clusters.find(c.a);
    const rb = clusters.find(c.b);
    if (ra === rb) continue;
    if (!compatible(clusters.members.get(ra) ?? [], clusters.members.get(rb) ?? [])) continue;
    clusters.union(c.a, c.b, c.confidence);
  }
  return clusters;
}

function byPriority(recs: Rec[], order: (PlatformId | "inventory")[]): Rec[] {
  return [...recs].sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source) || a.idx - b.idx);
}

function first<T>(recs: Rec[], pick: (r: Rec) => T | undefined): T | undefined {
  for (const r of recs) {
    const v = pick(r);
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

function slotKey(s: TimeSlot): string {
  return `${s.start}-${s.end}`;
}

export function mergeSlots(lists: TimeSlot[][]): TimeSlot[] {
  const seen = new Map<string, TimeSlot>();
  for (const list of lists) for (const s of list) if (!seen.has(slotKey(s))) seen.set(slotKey(s), s);
  return [...seen.values()].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

function sanePrice(p: number | undefined): number | undefined {
  return p !== undefined && Number.isFinite(p) && p >= SANE_PRICE_MIN && p <= SANE_PRICE_MAX ? p : undefined;
}

function minDefined(values: (number | undefined)[]): number | undefined {
  const ok = values.filter((v): v is number => v !== undefined);
  return ok.length ? Math.min(...ok) : undefined;
}

function maxString(values: string[]): string {
  return values.reduce((acc, v) => (v > acc ? v : acc), "");
}

function presenceFromListings(platform: PlatformId, listings: Listing[]): PlatformPresence {
  const withReviews = [...listings].sort((a, b) => (b.reviewCount ?? 0) - (a.reviewCount ?? 0));
  const offers: Offer[] = listings.flatMap((l) => l.offers);
  return {
    platform,
    url: listings[0].url,
    platformHotelId: listings[0].platformHotelId,
    fromPrice: minDefined(listings.map((l) => sanePrice(l.fromPrice))),
    currency: listings.find((l) => l.currency)?.currency,
    slots: mergeSlots(listings.map((l) => l.slots)),
    offers,
    rating: withReviews.find((l) => l.rating !== undefined)?.rating,
    reviewCount: withReviews.find((l) => l.reviewCount !== undefined)?.reviewCount,
    capturedAt: maxString(listings.map((l) => l.capturedAt)),
    evidence: platform === "direct" ? listings.flatMap((l) => l.labels ?? []).join(" · ") || undefined : undefined,
  };
}

function napprPresence(napprListings: Listing[], inv: NapprInventoryHotel[], capturedAt: string): PlatformPresence | undefined {
  if (napprListings.length === 0 && inv.length === 0) return undefined;
  const fromListings = napprListings.length ? presenceFromListings("nappr", napprListings) : undefined;
  const invOffers = inv.flatMap((h) => h.offers);
  return {
    platform: "nappr",
    url: fromListings?.url ?? inv.find((h) => h.listingUrl)?.listingUrl ?? PLATFORMS.nappr.url,
    platformHotelId: fromListings?.platformHotelId ?? inv[0]?.hotelId,
    fromPrice: minDefined([fromListings?.fromPrice, ...inv.map((h) => sanePrice(h.fromPrice))]),
    currency: fromListings?.currency ?? (invOffers[0]?.currency || undefined),
    slots: mergeSlots([fromListings?.slots ?? [], ...inv.map((h) => h.slots)]),
    offers: [...(fromListings?.offers ?? []), ...invOffers],
    rating: fromListings?.rating ?? inv.find((h) => h.rating !== undefined)?.rating,
    reviewCount: fromListings?.reviewCount ?? inv.find((h) => h.reviewCount !== undefined)?.reviewCount,
    capturedAt: fromListings?.capturedAt ?? capturedAt,
  };
}

/**
 * Always tell "on Nappr through an aggregator" from "not on Nappr at all". Which aggregator is known only from the
 * inventory or from a provider code the deployment maps.
 */
function napprStatusOf(napprListings: Listing[], inv: NapprInventoryHotel[], providers: NapprProviders): { status: NapprStatus; via?: PlatformId } {
  const invSource = inv.find((h) => h.source !== "nappr")?.source;
  if (inv.some((h) => h.source === "nappr")) return { status: "direct" };
  if (invSource) return { status: "via_aggregator", via: invSource !== "aggregator" && AGGREGATORS.has(invSource) ? invSource : undefined };
  if (napprListings.length) return { status: "via_aggregator", via: mappedProvider(napprListings[0].url, providers) };
  return { status: "not_on_nappr" };
}

function headlineRating(listings: Listing[], inv: NapprInventoryHotel[]): Pick<Hotel, "rating" | "reviewCount" | "ratingSource"> {
  const candidates: { rating: number; reviewCount: number; source: Hotel["ratingSource"] }[] = [];
  for (const l of listings) {
    if (l.rating !== undefined && Number.isFinite(l.rating)) candidates.push({ rating: l.rating, reviewCount: l.reviewCount ?? 0, source: l.platform });
  }
  for (const h of inv) {
    if (h.rating !== undefined && Number.isFinite(h.rating)) candidates.push({ rating: h.rating, reviewCount: h.reviewCount ?? 0, source: "google" });
  }
  if (candidates.length === 0) return {};
  const best = candidates.reduce((acc, c) => (c.reviewCount > acc.reviewCount ? c : acc));
  return { rating: best.rating, reviewCount: best.reviewCount || undefined, ratingSource: best.source };
}

function sourceLinks(listings: Listing[], inv: NapprInventoryHotel[]): SourceLink[] {
  const links: SourceLink[] = [];
  const seen = new Set<string>();
  for (const l of listings) {
    if (!l.url || seen.has(l.url)) continue;
    seen.add(l.url);
    const label = l.platform === "direct" ? "Hotel website" : `${PLATFORMS[l.platform].label} listing`;
    links.push({ label, url: l.url, kind: l.platform === "direct" ? "hotel_site" : "listing", capturedAt: l.capturedAt });
  }
  for (const h of inv) {
    if (!h.listingUrl || seen.has(h.listingUrl)) continue;
    seen.add(h.listingUrl);
    links.push({ label: "Nappr inventory", url: h.listingUrl, kind: "csv" });
  }
  return links;
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * Zone from the place; when no platform gave coordinates, address or ZIP, the name often carries the neighbourhood
 * ("Marco LaGuardia Hotel", "Candlewood Suites New York City - Times Square"), so it is read like one.
 */
function zoneFor(place: Parameters<typeof assignZone>[0], name: string): ZoneInfo {
  const zone = assignZone(place);
  return zone.basis === "unknown" ? assignZone({ neighborhood: name }) : zone;
}

function buildHotel(members: Rec[], confidence: number, capturedAt: string, providers: NapprProviders): Omit<Hotel, "id"> {
  const facts = byPriority(members, FACT_PRIORITY);
  const listings = facts.flatMap((r) => (r.listing ? [r.listing] : []));
  const inv = facts.flatMap((r) => (r.inv ? [r.inv] : []));
  const nameRec = facts[0];
  const coordRec = byPriority(members, COORD_PRIORITY).find((r) => r.lat !== undefined && r.lng !== undefined);
  const key = nameKey(nameRec.name, listings.map((l) => ({ brand: l.brand, chain: l.chain, group: l.group })));

  const place = {
    lat: coordRec?.lat,
    lng: coordRec?.lng,
    address: first(facts, (r) => r.listing?.address ?? r.inv?.address),
    city: first(facts, (r) => r.listing?.city ?? r.inv?.city),
    state: first(facts, (r) => r.listing?.state ?? r.inv?.state),
    zip: first(facts, (r) => r.listing?.zip ?? r.inv?.zip),
    neighborhood: first(facts, (r) => r.listing?.neighborhood),
  };

  const byPlatform = new Map<PlatformId, Listing[]>();
  for (const l of listings) byPlatform.set(l.platform, [...(byPlatform.get(l.platform) ?? []), l]);
  const presence: PlatformPresence[] = [];
  for (const [platform, ls] of byPlatform) if (platform !== "nappr") presence.push(presenceFromListings(platform, ls));
  const napprListings = byPlatform.get("nappr") ?? [];
  const nappr = napprPresence(napprListings, inv, capturedAt);
  if (nappr) presence.push(nappr);
  presence.sort((a, b) => Object.keys(PLATFORMS).indexOf(a.platform) - Object.keys(PLATFORMS).indexOf(b.platform));

  const { status, via } = napprStatusOf(napprListings, inv, providers);
  const direct = byPlatform.get("direct")?.[0];
  const stars = first(facts, (r) => r.listing?.stars);

  return {
    name: nameRec.name.trim(),
    normalizedName: key.normalized,
    ...place,
    zone: zoneFor(place, nameRec.name),
    stars,
    ...headlineRating(listings, inv),
    brand: key.brand,
    isMotel: isMotel(nameRec.name, listings.flatMap((l) => [...(l.labels ?? []), l.chain ?? ""])),
    website: direct ? originOf(direct.url) : undefined,
    presence,
    napprStatus: status,
    napprVia: status === "via_aggregator" ? via : undefined,
    matchConfidence: confidence,
    sources: sourceLinks(listings, inv),
  };
}

/** Stable, URL-safe ids: normalized name plus borough; collisions get a suffix from a platform id, never from order. */
function assignIds(hotels: { hotel: Omit<Hotel, "id">; anchor: string }[]): Hotel[] {
  const base = hotels.map(({ hotel }) => `${slugify(hotel.normalizedName) || "hotel"}-${boroughOf(hotel.zone.id)}`);
  const counts = new Map<string, number>();
  for (const b of base) counts.set(b, (counts.get(b) ?? 0) + 1);
  return hotels.map(({ hotel, anchor }, i) => ({
    id: (counts.get(base[i]) ?? 0) > 1 ? `${base[i]}-${stableHash(anchor)}` : base[i],
    ...hotel,
  }));
}

/**
 * Merge listings from every platform into one canonical Hotel per real property, and set each hotel's Nappr status
 * from `inventory`. `inventory` is Nappr's side: the client's inventory export in private mode, or Nappr's public
 * listing in demo mode. Listings with platform "nappr" also count as Nappr presence. Inventory hotels that match no
 * listing become hotels of their own (they are on Nappr, so they are conversion leads). `providers` is the
 * deployment's provider-code mapping (`parseNapprProviders`); without it no Nappr hotel names its aggregator.
 */
export function resolveHotels(listings: Listing[], inventory: NapprInventory | null, providers: NapprProviders = {}): Hotel[] {
  const recs = toRecords(listings, inventory, providers);
  const clusters = cluster(recs);
  const capturedAt = inventory?.capturedAt ?? maxString(listings.map((l) => l.capturedAt));
  const built = [...clusters.members.entries()].map(([root, members]) => ({
    hotel: buildHotel(members, clusters.confidence.get(root) ?? 1, capturedAt, providers),
    anchor: members
      .map((m) => m.joinKey ?? `${m.source}:${m.name}`)
      .sort()[0],
  }));
  return assignIds(built).sort((a, b) => a.id.localeCompare(b.id));
}
