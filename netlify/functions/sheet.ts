import type { Config } from "@netlify/functions";
import type { DaySheetResponse } from "../../shared/api";
import { netlify, type ApiHandler } from "./lib/app";
import { followUpViewOrNull } from "./lib/followups";
import { allowMethods, json } from "./lib/http";
import { loadHotelReplies } from "./lib/replies";
import { loadShareLink, requirePublicSheet } from "./lib/sheets";

/**
 * Preview of a hotel's day sheet, for anyone. Always built from the public dataset, never from a private
 * view, because the same sheet can be shared with the hotel.
 */
export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "GET");
  const hotelId = params.hotelId ?? "";
  const sheet = await requirePublicSheet(deps, hotelId);
  // The token is the key to the public page, its note and its reply form: signed-in sessions only.
  // Replies are partner conversations, so the same holds for them.
  const [share, replies, followUp] = session.signedIn
    ? await Promise.all([
        loadShareLink(deps, hotelId, new URL(req.url).origin),
        loadHotelReplies(deps, hotelId),
        followUpViewOrNull(deps, session, hotelId),
      ])
    : [null, [], null];
  return json<DaySheetResponse>({ sheet, share, canShare: session.signedIn, replies, ...(followUp ? { followUp } : {}) });
};

export default netlify(handle);

export const config: Config = {
  path: "/api/sheet/:hotelId",
  // Read-only, but each call is a metered function run: a generous 120 per minute per visitor IP.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
