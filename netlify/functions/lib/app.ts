import { createHash } from "node:crypto";
import type { Context } from "@netlify/functions";
import { productionDeps, type Deps } from "./deps";
import { errorResponse, HttpError } from "./http";
import { resolveSession, type Session } from "./session";
import { memoReads } from "./store";

export interface RequestContext {
  params: Record<string, string>;
  ip: string;
  session: Session;
  deps: Deps;
}

export type ApiHandler = (req: Request, ctx: RequestContext) => Promise<Response>;

const SESSIONLESS = new WeakMap<ApiHandler, Record<string, string>>();
const ANONYMOUS = new WeakSet<ApiHandler>();

/** Only the login endpoint may resolve a session without requiring one. */
export function anonymous(handler: ApiHandler): ApiHandler {
  ANONYMOUS.add(handler);
  return handler;
}

/**
 * Deployment boundary: with DAYBOOK_REQUIRE_LOGIN=1, reject anonymous access before a workspace handler reads any data.
 * Off (the default), guests reach the handlers, which keep their own guest limits and member-only checks.
 */
export function protectedHandler(handler: ApiHandler): ApiHandler {
  if (ANONYMOUS.has(handler) || SESSIONLESS.has(handler)) return handler;
  return async (req, ctx) => {
    if (ctx.deps.config.requireLogin && !ctx.session.signedIn) throw new HttpError(401, "login_required", "Sign in to access the Nappr workspace.");
    return handler(req, ctx);
  };
}

/**
 * Marks a public route that must not touch the visitor's session: no cookie is read and none is set (no guest
 * workspace cookie either). Its handler gets an anonymous, signed-out session that it must not use for anything.
 */
export function sessionless(handler: ApiHandler, headers: Record<string, string> = {}): ApiHandler {
  SESSIONLESS.set(handler, headers);
  return handler;
}

/** Headers every response of a public sessionless route carries, errors (400, 404, 405, 413, 500) included. */
export const PUBLIC_PAGE_HEADERS = { "x-robots-tag": "noindex, nofollow", "cache-control": "private, no-store" } as const;

/** Runs a handler with a resolved session, error mapping and session cookies. Tests call this with fake deps. */
export async function invoke(
  handler: ApiHandler,
  req: Request,
  deps: Deps,
  { params = {}, ip = "unknown" }: { params?: Record<string, string>; ip?: string } = {},
): Promise<Response> {
  const session: Session = SESSIONLESS.has(handler)
    ? { workspace: "", signedIn: false, setCookies: [] }
    : resolveSession(req, deps);
  let res: Response;
  try {
    res = await handler(req, { params, ip, session, deps });
  } catch (error) {
    res = errorResponse(error);
  }
  for (const value of session.setCookies) res.headers.append("set-cookie", value);
  res.headers.set("cache-control", "private, no-store");
  for (const [name, value] of Object.entries(SESSIONLESS.get(handler) ?? {})) res.headers.set(name, value);
  if (req.method === "GET" && res.status === 200 && !SESSIONLESS.has(handler) && session.setCookies.length === 0) {
    return revalidated(req, res);
  }
  return res;
}

/**
 * A workspace GET's JSON body gets an ETag, and the browser keeps it privately but asks again every time (`no-cache`):
 * when nothing changed the answer is an empty 304 instead of the whole payload. Streams (SSE) and CSV are left alone.
 */
async function revalidated(req: Request, res: Response): Promise<Response> {
  if (!res.headers.get("content-type")?.startsWith("application/json")) return res;
  const body = await res.arrayBuffer();
  const etag = `"${createHash("sha1").update(new Uint8Array(body)).digest("base64url")}"`;
  const headers = new Headers(res.headers);
  headers.set("etag", etag);
  headers.set("cache-control", "private, no-cache");
  const sent = req.headers.get("if-none-match");
  if (sent && sent.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) {
    headers.delete("content-type");
    headers.delete("content-length");
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
}

/** The function's default export: a modern Netlify Function over `handler`. */
export function netlify(handler: ApiHandler) {
  return (req: Request, context: Context): Promise<Response> =>
    invoke(protectedHandler(handler), req, requestDeps(), { params: context.params, ip: context.ip });
}

/** Production deps for one request: loaders that each read the dataset and contacts share one network read. */
function requestDeps(): Deps {
  const deps = productionDeps();
  return { ...deps, store: memoReads(deps.store) };
}
