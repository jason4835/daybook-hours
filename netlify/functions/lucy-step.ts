import type { Config } from "@netlify/functions";
import { z } from "zod";
import type { LucyResponse } from "../../shared/lucy";
import { netlify, type ApiHandler } from "./lib/app";
import { allowMethods, json, readJson } from "./lib/http";
import { rulesOnlyRequested, stepLucy } from "./lib/lucy";

const StepRequest = z.strictObject({ turnId: z.string().uuid(), stop: z.boolean().optional() });

/** Runs the next unit of work of a turn (at most about 20 seconds) and returns the conversation. */
export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "POST");
  const { turnId, stop } = await readJson(req, StepRequest, 4 * 1024);
  const body = await stepLucy(deps, session, { turnId, stop }, {
    rulesOnly: rulesOnlyRequested(req, deps),
    origin: new URL(req.url).origin,
  });
  return json<LucyResponse>(body);
};

export default netlify(handle);

export const config: Config = {
  path: "/api/lucy/step",
  // The screen calls this in a loop while a turn works; units that spend credits have their own allowances too.
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
