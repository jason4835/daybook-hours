import type { Config } from "@netlify/functions";
import { z } from "zod";
import type { LucyResponse, LucyState } from "../../shared/lucy";
import { netlify, type ApiHandler } from "./lib/app";
import { allowMethods, json, readJson } from "./lib/http";
import { askLucy, cleanMessage, getLucyState, resetLucy, rulesOnlyRequested } from "./lib/lucy";

// Long enough for the limit plus JSON escaping; the message itself is checked by `cleanMessage`.
const AskRequest = z.strictObject({ message: z.string().max(2000) });

/** GET: the conversation, suggestions and routines. POST: plans a request. DELETE: starts a new conversation. */
export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET", "POST", "DELETE");
  if (req.method === "GET") return json<LucyState>(await getLucyState(deps, session));
  if (req.method === "DELETE") return json<LucyResponse>(await resetLucy(deps, session));
  const { message } = await readJson(req, AskRequest, 8 * 1024);
  const body = await askLucy(deps, session, cleanMessage(message), {
    rulesOnly: rulesOnlyRequested(req, deps),
    origin: new URL(req.url).origin,
  });
  return json<LucyResponse>(body);
};

export default netlify(handle);

export const config: Config = {
  path: "/api/lucy",
  // A request may make one Claude call to plan: 20 per minute per visitor IP (GET and DELETE included).
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
