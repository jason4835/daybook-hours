import type { Config } from "@netlify/functions";
import type { PublicDaySheet } from "../../shared/api";
import type { DaySheetShare } from "../../shared/types";
import { netlify, PUBLIC_PAGE_HEADERS, sessionless, type ApiHandler } from "./lib/app";
import { allowMethods, HttpError, json } from "./lib/http";
import { API_KEYS, SHARE_TOKEN } from "./lib/keys";
import { publicSheet } from "./lib/sheets";


/**
 * The shared day sheet behind /d/<token>. Public and sessionless: no cookie is read or set, nothing about the visitor
 * is stored, and no open is counted.
 */
export const handle: ApiHandler = sessionless(async (req, { params, deps }) => {
  allowMethods(req, "GET");
  const token = params.token ?? "";
  const share = SHARE_TOKEN.test(token) ? await deps.store.get<DaySheetShare>(API_KEYS.sheet(token)) : null;
  if (!share) throw new HttpError(404, "not_found", "This day sheet link is not valid or was withdrawn.", PUBLIC_PAGE_HEADERS);
  const { name, title, company, email } = share.sender;
  const body: PublicDaySheet = {
    // Shares frozen before Nappr links were rewritten still hold the hotel's Nappr page.
    sheet: publicSheet(deps, share.sheet),
    sender: { name, title, company, ...(email ? { email } : {}) },
    ...(share.note ? { note: share.note } : {}),
    createdAt: share.createdAt,
  };
  return json(body, { headers: PUBLIC_PAGE_HEADERS });
}, PUBLIC_PAGE_HEADERS);

export default netlify(handle);

export const config: Config = {
  path: "/api/d/:token",
  rateLimit: { windowLimit: 300, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
