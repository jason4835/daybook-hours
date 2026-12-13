import type { Config } from "@netlify/functions";
import { z } from "zod";
import { DAY_MASK } from "../../shared/hours";
import type { DaySheetReplyRequest } from "../../shared/api";
import type { DaySheetShare } from "../../shared/types";
import { netlify, PUBLIC_PAGE_HEADERS, sessionless, type ApiHandler } from "./lib/app";
import { allowMethods, badRequest, HttpError, json, readJson } from "./lib/http";
import { API_KEYS, SHARE_TOKEN } from "./lib/keys";
import { addReply } from "./lib/replies";

const MAX_BODY_BYTES = 4 * 1024;

/** Control characters (C0, C1) and bidi overrides become spaces: replies are shown to staff as plain text only. */
const clean = (text: string) => text.replace(/[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩]/g, " ").trim();
const text = (max: number) =>
  z
    .string()
    .transform(clean)
    .pipe(z.string().max(max))
    .optional()
    .transform((value) => value || undefined);

// `hours` is checked by hand so every problem with it answers `bad_hours`.
const ReplySchema = z.strictObject({ hours: z.unknown().optional(), name: text(80), message: text(500) });

function shownHours(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value >= 2 ** 24 || (value & DAY_MASK) === 0) {
    throw badRequest("hours must mark at least one hour of the shown day.", "bad_hours");
  }
  return value & DAY_MASK;
}

/**
 * The reader of a shared day sheet sends back the hours they would open.
 * Public and sessionless like GET /api/d/:token: no cookie is read or set, and nothing else about the sender is kept.
 */
export const handle: ApiHandler = sessionless(async (req, { params, deps }) => {
  allowMethods(req, "POST");
  const token = params.token ?? "";
  const body = await readJson(req, ReplySchema, MAX_BODY_BYTES);
  const hours = shownHours(body.hours);
  const share = SHARE_TOKEN.test(token) ? await deps.store.get<DaySheetShare>(API_KEYS.sheet(token)) : null;
  if (!share) throw new HttpError(404, "not_found", "This day sheet link is not valid or was withdrawn.", PUBLIC_PAGE_HEADERS);
  const reply: DaySheetReplyRequest = { hours, name: body.name, message: body.message };
  await addReply(deps, share, reply);
  return json({ ok: true }, { status: 201, headers: PUBLIC_PAGE_HEADERS });
}, PUBLIC_PAGE_HEADERS);

export default netlify(handle);

export const config: Config = {
  path: "/api/d/:token/reply",
  // A hotel sends one or two replies; 3 a minute keeps one visitor from filling all MAX_REPLIES slots in two minutes.
  rateLimit: { windowLimit: 3, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
