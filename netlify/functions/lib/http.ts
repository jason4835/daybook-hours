import type { z } from "zod";
import type { ApiError } from "../../../shared/api";

/** An error that becomes `{ error: { code, message } }` with a real status code. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const badRequest = (message: string, code = "bad_request") => new HttpError(400, code, message);
export const unauthorized = (message = "Sign in with the passcode first.") => new HttpError(401, "unauthorized", message);
export const notFound = (message = "Not found.") => new HttpError(404, "not_found", message);
export const conflict = (message: string, code = "conflict") => new HttpError(409, code, message);

export function json<T>(body: T, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    const body: ApiError = { error: { code: error.code, message: error.message } };
    return json(body, { status: error.status, headers: error.headers });
  }
  // Messages only: stacks and causes can carry request data.
  console.error("Unhandled API error:", error instanceof Error ? error.message : String(error));
  const body: ApiError = { error: { code: "internal", message: "Something went wrong on our side." } };
  return json(body, { status: 500 });
}

/**
 * Method guard. Routes deliberately do not set `config.method`: a request with another method would then fall through
 * to the SPA redirect and get index.html with a 200, while this answers a proper 405 with `Allow`.
 */
export function allowMethods(req: Request, ...methods: string[]): void {
  if (!methods.includes(req.method)) {
    throw new HttpError(405, "method_not_allowed", `Use ${methods.join(" or ")}.`, { allow: methods.join(", ") });
  }
}

const tooLarge = () => new HttpError(413, "too_large", "Request body is too large.");

/**
 * The body as text, refusing more than `maxBytes` bytes: on a declared `content-length` before reading anything, and
 * otherwise while streaming, so an undeclared large body is never buffered whole.
 */
export async function readBody(req: Request, maxBytes: number): Promise<string> {
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw tooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Reads a JSON body and validates it. Empty bodies validate as `{}`. */
export async function readJson<S extends z.ZodType>(req: Request, schema: S, maxBytes = 64 * 1024): Promise<z.output<S>> {
  const text = await readBody(req, maxBytes);
  let raw: unknown = {};
  if (text.trim() !== "") {
    try {
      raw = JSON.parse(text);
    } catch {
      throw badRequest("Body must be valid JSON.", "invalid_json");
    }
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    throw badRequest(`${where}${issue?.message ?? "Invalid body."}`, "invalid_body");
  }
  return parsed.data;
}
