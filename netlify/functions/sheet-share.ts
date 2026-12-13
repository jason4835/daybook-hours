import type { Config } from "@netlify/functions";
import { z } from "zod";
import type { DaySheetLink, DaySheetShareRequest } from "../../shared/api";
import { netlify, type ApiHandler } from "./lib/app";
import { loadSender } from "./lib/data";
import { advanceOne, startFollowUpsSafely } from "./lib/followups";
import { allowMethods, json, notFound, readJson, unauthorized } from "./lib/http";
import { HOTEL_ID } from "./lib/keys";
import { requirePublicSheet, revokeSheet, shareSheet } from "./lib/sheets";

const ShareSchema = z.strictObject({
  note: z.string().trim().max(600).optional().transform((value) => value || undefined),
}) satisfies z.ZodType<DaySheetShareRequest>;

/**
 * POST makes (or replaces) the public link to a hotel's day sheet, frozen as it is now; DELETE revokes it. A public
 * page in Nappr's name, so signed-in sessions only. Nothing is sent to anyone: a person copies the link themselves.
 */
export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "POST", "DELETE");
  if (!session.signedIn) throw unauthorized("Sign in with the passcode to share a day sheet.");
  const hotelId = params.hotelId ?? "";
  if (req.method === "DELETE") {
    if (!HOTEL_ID.test(hotelId)) throw notFound(`No hotel with id “${hotelId}”.`);
    await revokeSheet(deps, hotelId);
    // The sequence that followed this link stops now rather than at the next pass.
    await advanceOne(deps, hotelId).catch(() => null);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  }
  const { note } = await readJson(req, ShareSchema);
  const [sheet, sender] = await Promise.all([requirePublicSheet(deps, hotelId), loadSender(deps, session.workspace)]);
  const origin = new URL(req.url).origin;
  const link = await shareSheet(deps, { sheet, sender, note, origin });
  // A new link starts a new sequence: reminder after three days without a reply, then a last note.
  await startFollowUpsSafely(deps, { hotelId: sheet.hotelId, hotelName: sheet.name, token: link.token, origin });
  return json<DaySheetLink>(link);
};

export default netlify(handle);

export const config: Config = {
  path: "/api/sheet/:hotelId/share",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
