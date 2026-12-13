import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { updateJson } from "./counters";
import { HttpError } from "./http";
import { DEV_LOGIN_EMAIL, DEV_PASSCODE, type Deps, type ServerConfig } from "./deps";

/** Workspace of passcode sessions: Nappr's own approvals and edits. */
export const NAPPR_WORKSPACE = "nappr";

const WORKSPACE_COOKIE = "daybook_ws";
const SESSION_COOKIE = "daybook_session";
const WORKSPACE_MAX_AGE_S = 365 * 24 * 3600;
const SESSION_MAX_AGE_S = 7 * 24 * 3600;
/**
 * Set on a browser once it has signed in with the right passcode, and kept through sign-out: it lets that browser past
 * the everyone-together fence on wrong passcodes (see `signIn`), so a stranger's guessing cannot lock the team out.
 */
const KNOWN_COOKIE = "daybook_known";
const KNOWN_MAX_AGE_S = 180 * 24 * 3600;
/** Guest ids double as store key segments, so only this exact shape is accepted from a cookie. */
const GUEST_WORKSPACE = /^g-[0-9a-f]{32}$/;

export interface Session {
  /** "nappr" when signed in, otherwise this visitor's own guest workspace. */
  workspace: string;
  signedIn: boolean;
  /** Set-Cookie values the response must carry. */
  setCookies: string[];
}

/** Private mode can be unlocked: a passcode (or local dev) and a secret to sign the cookie with. */
export function privateAvailable(config: ServerConfig): boolean {
  return Boolean(config.sessionSecret) && (Boolean(config.passcode) || config.localDev) && Boolean(expectedEmail(config));
}

function expectedEmail(config: ServerConfig): string | undefined {
  return config.loginEmail?.trim().toLowerCase() || (config.localDev ? DEV_LOGIN_EMAIL : undefined);
}

function expectedPasscode(config: ServerConfig): string | undefined {
  return config.passcode ?? (config.localDev ? DEV_PASSCODE : undefined);
}

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of header?.split(";") ?? []) {
    const eq = part.indexOf("=");
    if (eq > 0) cookies.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  return cookies;
}

function cookie(req: Request, name: string, value: string, maxAge: number): string {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

/** Bind sessions to both configured credentials; changing either signs the shared login out. */
function mac(config: ServerConfig, expires: number): string {
  return createHmac("sha256", config.sessionSecret ?? "")
    .update(JSON.stringify(["email-password-v1", expires, expectedEmail(config), expectedPasscode(config)]))
    .digest("base64url");
}

export function sameString(a: string, b: string): boolean {
  // Hash first so the comparison is constant time whatever the lengths.
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

/** Not tied to the passcode: it only lifts the shared fence, and every attempt still needs the passcode itself. */
function knownMac(config: ServerConfig, expires: number): string {
  return createHmac("sha256", config.sessionSecret ?? "").update(`known.${expires}`).digest("base64url");
}

function knownBrowser(req: Request, config: ServerConfig, now: Date): boolean {
  const token = parseCookies(req.headers.get("cookie")).get(KNOWN_COOKIE);
  if (!token || !config.sessionSecret) return false;
  const [expiresText, signature] = token.split(".");
  const expires = Number(expiresText);
  if (!Number.isInteger(expires) || expires * 1000 <= now.getTime() || !signature) return false;
  return sameString(signature, knownMac(config, expires));
}

function validSessionToken(token: string | undefined, config: ServerConfig, now: Date): boolean {
  if (!token || !privateAvailable(config)) return false;
  const [expiresText, signature] = token.split(".");
  const expires = Number(expiresText);
  if (!Number.isInteger(expires) || expires * 1000 <= now.getTime() || !signature) return false;
  return sameString(signature, mac(config, expires));
}

function guestSession(req: Request, cookies: Map<string, string>): Session {
  const guest = cookies.get(WORKSPACE_COOKIE);
  if (guest && GUEST_WORKSPACE.test(guest)) return { workspace: guest, signedIn: false, setCookies: [] };
  const workspace = `g-${randomUUID().replaceAll("-", "")}`;
  return { workspace, signedIn: false, setCookies: [cookie(req, WORKSPACE_COOKIE, workspace, WORKSPACE_MAX_AGE_S)] };
}

export function resolveSession(req: Request, deps: Pick<Deps, "config" | "now">): Session {
  const cookies = parseCookies(req.headers.get("cookie"));
  if (validSessionToken(cookies.get(SESSION_COOKIE), deps.config, deps.now())) {
    return { workspace: NAPPR_WORKSPACE, signedIn: true, setCookies: [] };
  }
  return guestSession(req, cookies);
}

/**
 * Passcode attempts, counted in Blobs so every function instance sees the same numbers.
 * - Per client address (Netlify's `context.ip`, set from the connection, not from a header the client sends; an IPv6
 *   address counts by its /64, which one host or home usually holds whole), 5 in 15 minutes. Counted before the passcode is compared, with a compare-and-set, so parallel
 *   guesses from one address cannot all pass on one count; a right passcode then clears its IP's count.
 * - Wrong passcodes from everyone together, 50 in 15 minutes: a fence against guessing from many addresses. Counted
 *   after the comparison so right ones leave no trace; guesses in flight at the moment it fills can pass it, but each
 *   address is still held to its own 5.
 * Once a limit is reached, attempts are refused until the window that began with its first count ends. The
 * everyone-together fence does not hold a browser that has signed in before (`KNOWN_COOKIE`), so guessing from many
 * addresses cannot lock the team out; such a browser is still held to its address's 5. A browser that never signed in
 * is refused without its passcode being compared, so a closed fence says nothing about whether a guess was right.
 * Netlify's rate limit on /api/session may also apply, but only a few code-based rules per project do (by plan), so
 * these counts are what hold.
 */
export const MAX_FAILURES = 5;
export const MAX_FAILURES_ALL = 50;
export const FAILURE_WINDOW_MS = 15 * 60 * 1000;

export interface AttemptWindow {
  count: number;
  /** Epoch ms when the window, and any cool-down, ends. */
  resetAt: number;
}

/**
 * The address attempts are counted by: an IPv4 address as it is (an IPv4-mapped IPv6 one as its IPv4), an IPv6 address
 * by its first 64 bits. A single IPv6 host is usually given a whole /64, so counting each address on its own would give
 * one machine billions of fresh counts.
 */
export function addressBucket(ip: string): string {
  const address = ip.trim().toLowerCase().replace(/%.*$/, "");
  if (!address.includes(":")) return address;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (mapped) return mapped[1];
  const halves = address.split("::");
  if (halves.length > 2) return address;
  const groups = (half: string) => (half ? half.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : []);
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  const parts = halves.length === 2 ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  if (parts.length !== 8 || parts.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return address;
  return `${parts.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

/** The address (its bucket) is keyed by an HMAC under the session secret, so no address is stored. */
export const signInAttemptsKey = (config: ServerConfig, ip: string) =>
  `auth/attempts/${createHmac("sha256", config.sessionSecret ?? "").update(`daybook:ip:${addressBucket(ip)}`).digest("hex").slice(0, 32)}`;
export const SIGN_IN_ATTEMPTS_ALL = "auth/attempts-all";

/** Counts one attempt at `key`, or says how many seconds remain before another is allowed. */
async function countAttempt(deps: Pick<Deps, "store">, key: string, limit: number, now: number): Promise<number | null> {
  let retryAfter = 0;
  const result = await updateJson<AttemptWindow>(deps.store, key, (current) => {
    if (!current || current.resetAt <= now) return { count: 1, resetAt: now + FAILURE_WINDOW_MS };
    if (current.count >= limit) {
      retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      return null;
    }
    return { count: current.count + 1, resetAt: current.resetAt };
  });
  if (result.status === "written") return null;
  // Too many attempts at once to count this one: refused too, for a short while.
  return result.status === "busy" ? 5 : retryAfter;
}

const tooManyAttempts = (retryAfter: number) =>
  new HttpError(429, "too_many_attempts", "Too many sign-in attempts. Try again later.", { "retry-after": String(retryAfter) });

/** Checks both shared credentials (without saying which one failed) and, when right, turns `session` into a signed-in one. */
export async function signIn(
  req: Request,
  session: Session,
  credentials: { email: string; password: string },
  ip: string,
  deps: Pick<Deps, "config" | "now" | "store">,
): Promise<void> {
  const { config } = deps;
  const expected = expectedPasscode(config);
  if (!privateAvailable(config) || !expected) {
    throw new HttpError(403, "private_unavailable", "Private mode is not configured on this deployment.");
  }
  const now = deps.now().getTime();
  const all = await deps.store.get<AttemptWindow>(SIGN_IN_ATTEMPTS_ALL);
  const fenceClosed = all !== null && all.resetAt > now && all.count >= MAX_FAILURES_ALL;
  if (fenceClosed && !knownBrowser(req, config, deps.now())) throw tooManyAttempts(Math.ceil((all.resetAt - now) / 1000));
  const ipKey = signInAttemptsKey(config, ip);
  const ipWait = await countAttempt(deps, ipKey, MAX_FAILURES, now);
  if (ipWait !== null) throw tooManyAttempts(ipWait);
  const emailMatches = sameString(credentials.email.trim().toLowerCase(), expectedEmail(config)!);
  const passwordMatches = sameString(credentials.password, expected);
  if (!emailMatches || !passwordMatches) {
    await countAttempt(deps, SIGN_IN_ATTEMPTS_ALL, Number.MAX_SAFE_INTEGER, now);
    throw new HttpError(401, "invalid_credentials", "Email or password is incorrect.");
  }
  await deps.store.delete(ipKey);
  const expires = Math.floor(now / 1000) + SESSION_MAX_AGE_S;
  session.workspace = NAPPR_WORKSPACE;
  session.signedIn = true;
  const knownUntil = Math.floor(now / 1000) + KNOWN_MAX_AGE_S;
  session.setCookies.push(cookie(req, KNOWN_COOKIE, `${knownUntil}.${knownMac(config, knownUntil)}`, KNOWN_MAX_AGE_S));
  // The session cookie goes last: Netlify's local Vite emulator keeps only the last Set-Cookie header of a response,
  // and this is the one sign-in cannot work without. Deployed functions deliver every header.
  session.setCookies.push(cookie(req, SESSION_COOKIE, `${expires}.${mac(config, expires)}`, SESSION_MAX_AGE_S));
}

/** Ends the passcode session; the visitor goes back to their guest workspace (or gets one). */
export function signOut(req: Request, session: Session): void {
  if (!session.signedIn) {
    session.setCookies.push(cookie(req, SESSION_COOKIE, "", 0));
    return;
  }
  const guest = guestSession(req, parseCookies(req.headers.get("cookie")));
  session.workspace = guest.workspace;
  session.signedIn = false;
  session.setCookies.push(cookie(req, SESSION_COOKIE, "", 0), ...guest.setCookies);
}
