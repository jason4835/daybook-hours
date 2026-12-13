/**
 * The client's two CSV exports (hotels, rates) -> NapprInventory. Private data: this module only parses; it never logs.
 */
import Papa from "papaparse";
import { TIMEZONE, UNNAMED_AGGREGATOR } from "../../shared/constants";
import type { NapprInventory, NapprInventoryHotel, Offer, PlatformId, TimeSlot } from "../../shared/types";

type Row = Record<string, string>;

/** Only leisure products are comparable day stays; business and parking rows are dropped. */
export const COMPARABLE_CATEGORY = "leisure";

const SOURCE_MAP: Record<string, PlatformId> = {
  hotelsbyday: "hotelsbyday",
  byhours: "byhours",
  dayuse: "dayuse",
  daybreak: "daybreak",
  daybreakhotels: "daybreak",
  resortpass: "resortpass",
  nappr: "nappr",
  direct: "nappr",
};

/** A platform label ("BYHOURS", "Dayuse") -> its id; undefined for a source we do not know. */
export function mapSource(raw: string): PlatformId | undefined {
  return SOURCE_MAP[raw.toLowerCase().replace(/[^a-z]/g, "")];
}

function parse(csv: string): Row[] {
  const result = Papa.parse<Row>(csv.replace(/^﻿/, ""), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => h.trim(),
    transform: (v) => v.trim(),
  });
  return result.data;
}

function num(v: string | undefined): number | undefined {
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Accepts "2026-01-01T09:00:00.000000Z" and "2026-01-01T09:00:00.123456+00:00" (microseconds). */
export function parseUtc(value: string): Date | undefined {
  const iso = value.trim().replace(/(\.\d{3})\d+/, "$1").replace(" ", "T");
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

const LOCAL = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Local New York date and "HH:MM" for a UTC instant. */
export function toLocal(d: Date): { date: string; time: string } {
  const parts = Object.fromEntries(LOCAL.formatToParts(d).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** UTC window -> local slot. An end at local midnight on the next day is "24:00". */
export function slotFromUtc(fromUtc: string, toUtc: string): TimeSlot | undefined {
  const from = parseUtc(fromUtc);
  const to = parseUtc(toUtc);
  if (!from || !to || to <= from) return undefined;
  const start = toLocal(from);
  const end = toLocal(to);
  const endTime = end.date > start.date && end.time === "00:00" ? "24:00" : end.time;
  return { start: start.time, end: endTime, durationMin: Math.round((to.getTime() - from.getTime()) / 60000) };
}

function slotKey(s: TimeSlot): string {
  return `${s.start}-${s.end}`;
}

function uniqueSlots(offers: Offer[]): TimeSlot[] {
  const seen = new Map<string, TimeSlot>();
  for (const o of offers) if (!seen.has(slotKey(o.slot))) seen.set(slotKey(o.slot), o.slot);
  return [...seen.values()].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

function offerFromRow(r: Row): Offer | undefined {
  if (r.product_category?.toLowerCase() !== COMPARABLE_CATEGORY) return undefined;
  const slot = slotFromUtc(r.available_from_utc ?? "", r.available_to_utc ?? "");
  const price = num(r.price);
  if (!slot || price === undefined) return undefined;
  const base = num(r.base_price);
  return {
    slot,
    price,
    comparePrice: base !== undefined && base > price ? base : undefined,
    currency: r.currency || "USD",
    roomName: r.room_name || undefined,
    date: r.check_in_date || undefined,
  };
}

/**
 * Parse the client's two CSV exports (hotels, rates) into Nappr inventory. Returns mode "private".
 * `Offer.price` is the pre-tax `price` column, comparable to the public "from" prices; `date` is `check_in_date`.
 */
export function parseInventoryCsv(hotelsCsv: string, ratesCsv: string): NapprInventory {
  const hotelRows = parse(hotelsCsv);
  const rateRows = parse(ratesCsv);

  const offersByHotel = new Map<string, Offer[]>();
  const rateNames = new Map<string, Row>();
  const captured: Date[] = [];
  const dates: string[] = [];
  for (const r of rateRows) {
    const id = r.hotel_id;
    if (!id) continue;
    if (!rateNames.has(id)) rateNames.set(id, r);
    const at = parseUtc(r.captured_at_utc ?? "");
    if (at) captured.push(at);
    const offer = offerFromRow(r);
    if (!offer) continue;
    offersByHotel.set(id, [...(offersByHotel.get(id) ?? []), offer]);
    if (offer.date) dates.push(offer.date);
  }

  const hotels: NapprInventoryHotel[] = [];
  const seen = new Set<string>();
  const add = (id: string, name: string, row: Row | undefined) => {
    const offers = (offersByHotel.get(id) ?? []).sort(
      (a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.slot.start.localeCompare(b.slot.start) || a.price - b.price,
    );
    const prices = offers.map((o) => o.price);
    hotels.push({
      hotelId: id,
      name,
      address: row?.address || undefined,
      city: row?.city || undefined,
      state: row?.state || undefined,
      zip: row?.zip || undefined,
      lat: num(row?.latitude),
      lng: num(row?.longitude),
      rating: num(row?.google_rating),
      reviewCount: num(row?.review_count),
      // A blank or unknown source is an aggregator the export does not name.
      source: mapSource(row?.source ?? rateNames.get(id)?.source ?? "") ?? UNNAMED_AGGREGATOR,
      listingUrl: row?.listing_url || undefined,
      slots: uniqueSlots(offers),
      offers,
      fromPrice: prices.length ? Math.min(...prices) : undefined,
    });
    seen.add(id);
  };

  for (const row of hotelRows) {
    if (row.hotel_id && !seen.has(row.hotel_id)) add(row.hotel_id, row.hotel_name ?? "", row);
  }
  for (const [id, row] of rateNames) {
    if (!seen.has(id)) add(id, row.hotel_name ?? "", undefined);
  }

  const sortedDates = [...new Set(dates)].sort();
  const latest = captured.reduce<Date | undefined>((acc, d) => (!acc || d > acc ? d : acc), undefined);
  return {
    mode: "private",
    capturedAt: (latest ?? new Date()).toISOString(),
    hotels,
    dateRange: sortedDates.length ? { from: sortedDates[0], to: sortedDates[sortedDates.length - 1] } : undefined,
  };
}
