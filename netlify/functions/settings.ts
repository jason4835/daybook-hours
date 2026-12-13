import type { Config } from "@netlify/functions";
import { z } from "zod";
import { KEYS } from "../../engine";
import type { Settings } from "../../shared/api";
import type { SenderProfile } from "../../shared/types";
import { netlify, type ApiHandler } from "./lib/app";
import { loadSender } from "./lib/data";
import { allowMethods, json, readJson, unauthorized } from "./lib/http";

const optional = (max: number) => z.string().trim().max(max).optional().transform((value) => value || undefined);

const SettingsSchema = z.strictObject({
  sender: z.strictObject({
    name: z.string().trim().min(1).max(120),
    title: z.string().trim().min(1).max(120),
    company: z.string().trim().min(1).max(120),
    email: z.email().max(200).optional(),
    phone: optional(40),
    signatureNote: optional(200),
  }) satisfies z.ZodType<SenderProfile>,
});

export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET", "PUT");
  if (req.method === "PUT") {
    if (!session.signedIn) throw unauthorized("Sign in with the passcode to change the sender profile.");
    const { sender } = await readJson(req, SettingsSchema);
    await deps.store.set(KEYS.settings(session.workspace), sender);
    return json<Settings>({ sender });
  }
  return json<Settings>({ sender: await loadSender(deps, session.workspace) });
};

export default netlify(handle);

export const config: Config = {
  path: "/api/settings",
  // Writes on PUT (signed in only): 60 per minute per visitor IP.
  rateLimit: { windowLimit: 300, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
