import { randomBytes } from "node:crypto";
import { buildDaySheet } from "../../../engine/sheet";
import { cardCacheTag } from "../../edge-functions/lib/sheet-card";
import type { DaySheetLink } from "../../../shared/api";
import type { DaySheet, DaySheetShare, SenderProfile } from "../../../shared/types";
import { loadDataset } from "./data";
import type { Deps } from "./deps";
import { HttpError } from "./http";
import { API_KEYS, HOTEL_ID, type SheetLinkRecord } from "./keys";
import { shapeSuppliers } from "./suppliers";

const noPublicListing = () =>
  new HttpError(404, "no_public_listing", "This hotel has no public listings to build a day sheet from.");

/**
 * A day sheet as anyone outside Nappr may read it. Its Nappr row links to Nappr's page for the hotel, whose path carries
 * the supplier's id and provider code; unless the deployment shows suppliers publicly, that link is Nappr's city page.
 */
export function publicSheet(deps: Pick<Deps, "config">, sheet: DaySheet): DaySheet {
  return shapeSuppliers(sheet, Boolean(deps.config.publicSuppliers));
}

/**
 * A hotel's day sheet, built from the PUBLIC dataset only, whatever the session: a sheet may be shared with the hotel,
 * so it never carries private inventory, and it never names a supplier (`publicSheet`). Null when the hotel is not in
 * the public dataset.
 */
export async function buildPublicSheet(deps: Deps, hotelId: string): Promise<DaySheet | null> {
  if (!HOTEL_ID.test(hotelId)) return null;
  const { dataset } = await loadDataset(deps);
  const hotel = dataset.snapshot.hotels.find((h) => h.id === hotelId);
  if (!hotel) return null;
  return publicSheet(
    deps,
    buildDaySheet(hotel, dataset.snapshot.hotels, { listings: dataset.snapshot.listings, sources: dataset.snapshot.sources }),
  );
}

export async function requirePublicSheet(deps: Deps, hotelId: string): Promise<DaySheet> {
  const sheet = await buildPublicSheet(deps, hotelId);
  if (!sheet) throw noPublicListing();
  return sheet;
}

export function shareUrl(origin: string, token: string): string {
  return `${origin}/d/${token}`;
}

/** The live share link for a hotel, if one was made. */
export async function loadShareLink(deps: Deps, hotelId: string, origin: string): Promise<DaySheetLink | null> {
  if (!HOTEL_ID.test(hotelId)) return null;
  const link = await deps.store.get<SheetLinkRecord>(API_KEYS.sheetLink(hotelId));
  return link ? { token: link.token, url: shareUrl(origin, link.token), createdAt: link.createdAt } : null;
}

/** 32 url-safe characters (24 random bytes). */
export function mintToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Freezes the sheet as it is now under a new token and makes it the hotel's only live link. */
export async function shareSheet(
  deps: Deps,
  args: { sheet: DaySheet; sender: SenderProfile; note?: string; origin: string },
): Promise<DaySheetLink> {
  const { sheet, sender, note, origin } = args;
  const token = mintToken();
  const createdAt = deps.now().toISOString();
  const share: DaySheetShare = { token, hotelId: sheet.hotelId, createdAt, sheet, sender, ...(note ? { note } : {}) };
  const previous = await deps.store.get<SheetLinkRecord>(API_KEYS.sheetLink(sheet.hotelId));
  await deps.store.set(API_KEYS.sheet(token), share);
  await deps.store.set<SheetLinkRecord>(API_KEYS.sheetLink(sheet.hotelId), { token, createdAt });
  if (previous && previous.token !== token) await deps.store.delete(API_KEYS.sheet(previous.token));
  // Two shares at once: both write their page, the last pointer wins. The loser deletes its own page so no public
  // token is left that revoke (which follows the pointer) cannot reach, and reports the winner's link.
  const current = await deps.store.get<SheetLinkRecord>(API_KEYS.sheetLink(sheet.hotelId));
  if (current?.token !== token) {
    await deps.store.delete(API_KEYS.sheet(token));
    if (current) return { token: current.token, url: shareUrl(origin, current.token), createdAt: current.createdAt };
    throw new HttpError(409, "conflict", "The share link changed at the same moment. Try again.");
  }
  return { token, url: shareUrl(origin, token), createdAt };
}

/** Deletes the hotel's live link and the page behind it, and takes its preview card off the CDN. */
export async function revokeSheet(deps: Deps, hotelId: string): Promise<void> {
  const link = await deps.store.get<SheetLinkRecord>(API_KEYS.sheetLink(hotelId));
  if (link) await deps.store.delete(API_KEYS.sheet(link.token));
  await deps.store.delete(API_KEYS.sheetLink(hotelId));
  if (link) await purgeCard(deps, link.token);
}

/**
 * The edge function caches a sheet's card image on Netlify's CDN for as long as the link lives (netlify/edge-functions).
 * Purging its tag removes it everywhere at once. A failed purge is logged, not raised: the link is already withdrawn,
 * and the card itself shows only what the public page showed.
 */
async function purgeCard(deps: Deps, token: string): Promise<void> {
  if (!deps.purgeCacheTags) return;
  try {
    await deps.purgeCacheTags([await cardCacheTag(token)]);
  } catch (error) {
    console.error("Preview card not purged:", error instanceof Error ? error.name : "unknown error");
  }
}
