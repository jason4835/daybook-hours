import type { Config } from "@netlify/functions";
import { z } from "zod";
import type { SessionInfo } from "../../shared/api";
import { anonymous, netlify, type ApiHandler } from "./lib/app";
import { loadPrivateInventory, sessionInfo } from "./lib/data";
import { allowMethods, json, readJson } from "./lib/http";
import { signIn, signOut } from "./lib/session";

const SignInSchema = z.strictObject({ email: z.string().trim().email().max(254), password: z.string().min(1).max(200) });

export const handle: ApiHandler = anonymous(async (req, { ip, session, deps }) => {
  allowMethods(req, "GET", "POST", "DELETE");
  if (req.method === "POST") await signIn(req, session, await readJson(req, SignInSchema), ip, deps);
  if (req.method === "DELETE") signOut(req, session);
  const mode = (await loadPrivateInventory(deps, session)) ? "private" : "demo";
  return json<SessionInfo>(sessionInfo(deps, session, mode));
});

export default netlify(handle);

export const config: Config = {
  path: "/api/session",
  // Slows passcode guessing: 30 requests per minute per visitor IP, counted per domain.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
