import type { Config } from "@netlify/functions";
import type { LucyRoutinesResponse } from "../../shared/lucy";
import { netlify, type ApiHandler } from "./lib/app";
import { allowMethods, badRequest, json } from "./lib/http";
import { deleteRoutine } from "./lib/lucy";

/** DELETE /api/lucy/routines/:id : removes a standing instruction. Signed-in sessions only. */
export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "DELETE");
  const id = params.id ?? "";
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) throw badRequest("That is not a routine id.", "bad_id");
  return json<LucyRoutinesResponse>({ routines: await deleteRoutine(deps, session, id) });
};

export default netlify(handle);

export const config: Config = {
  path: "/api/lucy/routines/:id",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
