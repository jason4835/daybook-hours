import type { Config } from "@netlify/functions";
import { z } from "zod";
import type { PipelineStageRequest, PipelineView } from "../../shared/api";
import { PIPELINE_STAGES } from "../../shared/constants";
import { netlify, type ApiHandler } from "./lib/app";
import { findLead, loadView } from "./lib/data";
import { allowMethods, conflict, HttpError, json, readJson, unauthorized } from "./lib/http";
import { changeStage, needsConfirmation, toView } from "./lib/pipeline";

const StageSchema = z.strictObject({
  stage: z.enum(PIPELINE_STAGES),
  expectedStage: z.enum(PIPELINE_STAGES).nullable(),
  confirmed: z.boolean().optional(),
}) satisfies z.ZodType<PipelineStageRequest>;

/**
 * Moves a lead to a partnership stage. Signed-in members only: a stage is a claim about a real hotel, and a forward
 * move is reported to Whop when it is configured (once per hotel and stage; lib/whop.ts).
 */
export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "POST");
  if (!session.signedIn) throw unauthorized("Sign in with the passcode to change a partnership stage.");
  const body = await readJson(req, StageSchema);
  const hotelId = findLead(await loadView(deps, session), params.id ?? "").id;
  if (needsConfirmation(body.stage) && body.confirmed !== true) {
    throw new HttpError(422, "confirmation_required", "Confirm this stage first: it records a claim about the partnership.");
  }
  let record;
  try {
    record = await changeStage(deps, hotelId, body.stage, "member", (stage) => {
      if (stage !== body.expectedStage) throw conflict("The stage changed since you looked. Reload and try again.", "stale_stage");
      if (stage === body.stage) throw conflict("The lead is already at that stage.", "no_change");
      return true;
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error(`[pipeline] stage not saved: ${error instanceof Error ? error.name : "unknown error"}`);
    throw new HttpError(503, "pipeline_unavailable", "The stage could not be saved. Nothing changed; try again.");
  }
  // The guard above throws instead of returning false, so changeStage never returns null here.
  /* v8 ignore next */
  if (!record) throw conflict("The stage changed since you looked. Reload and try again.", "stale_stage");
  return json<PipelineView>(await toView(deps, record));
};

export default netlify(handle);

export const config: Config = {
  path: "/api/leads/:id/pipeline",
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
