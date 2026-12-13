import type { Config } from "@netlify/functions";
import { z } from "zod";
import type { FollowUpUpdate, FollowUpView } from "../../shared/api";
import { netlify, type ApiHandler } from "./lib/app";
import { updateFollowUp } from "./lib/followups";
import { allowMethods, json, readJson, unauthorized } from "./lib/http";

const UpdateSchema = z.strictObject({
  kind: z.enum(["nudge", "final"]),
  status: z.enum(["draft", "approved", "sent", "skipped"]).optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  body: z.string().trim().min(1).max(5000).optional(),
}) satisfies z.ZodType<FollowUpUpdate>;

/**
 * A person's decision on a follow-up note after a shared day sheet: edit, approve, skip, mark sent. Nothing here sends
 * an email: an approved note is sent by the person from their own mail. Signed-in sessions only, like sharing.
 */
export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "PUT");
  if (!session.signedIn) throw unauthorized("Sign in with the passcode to work on follow-ups.");
  const update = await readJson(req, UpdateSchema);
  return json<FollowUpView>(await updateFollowUp(deps, params.hotelId ?? "", update));
};

export default netlify(handle);

export const config: Config = {
  path: "/api/sheet/:hotelId/follow-up",
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
