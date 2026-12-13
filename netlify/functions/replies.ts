import type { Config } from "@netlify/functions";
import type { RepliesResponse } from "../../shared/api";
import { netlify, type ApiHandler } from "./lib/app";
import { allowMethods, json, unauthorized } from "./lib/http";
import { loadAllReplies } from "./lib/replies";

/** Every day-sheet reply received, newest first. Partner conversations: signed-in sessions only. */
export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET");
  if (!session.signedIn) throw unauthorized("Sign in with the passcode to read replies.");
  return json<RepliesResponse>({ replies: await loadAllReplies(deps) });
};

export default netlify(handle);

export const config: Config = {
  path: "/api/replies",
  // Read-only, but each call is a metered function run: a generous 120 per minute per visitor IP.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
