/**
 * Email on approval. Preview is the default and never touches the network: approving builds the exact message and
 * records it on the draft. Live sending through Resend (https://resend.com/docs/api-reference/emails/send-email) is on
 * only when all three of DAYBOOK_EMAIL_MODE=live, RESEND_API_KEY and DAYBOOK_MAIL_FROM are set.
 */

export interface OutgoingEmail {
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  /**
   * Resend keeps one email per key for 24 hours, so a retried request cannot send twice. Stable for the same approved
   * message (lead-outreach.ts `sendKey`), never per request.
   */
  idempotencyKey: string;
}

/**
 * Why a send did not return an id. `not_sent`: the email service refused it or was never reached, so nothing went out.
 * `unknown`: the request may have gone out (a timeout, a dropped connection, a server error, an answer that could not
 * be read), so the email may have been sent and nobody may send it again until a person has checked.
 */
export class MailError extends Error {
  constructor(
    message: string,
    readonly outcome: "not_sent" | "unknown",
  ) {
    super(message);
    this.name = "MailError";
  }
}

export interface Mailer {
  readonly mode: "preview" | "live";
  /** The address mail goes out from (DAYBOOK_MAIL_FROM), when configured. Shown in previews too. */
  readonly from?: string;
  /** Sends one email. A preview mailer throws: callers check `mode` first. Failures are `MailError`s. */
  send(email: OutgoingEmail): Promise<{ id: string }>;
}

export const RESEND_URL = "https://api.resend.com/emails";
/** Under a synchronous function's own limit, so a slow answer is recorded as unknown instead of the function dying. */
export const RESEND_TIMEOUT_MS = 8_000;
/** Errors that mean the request never left this machine: no connection was made, so nothing was sent. */
const NOT_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

function causeCode(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === "string" ? cause.code : undefined;
}

export function previewMailer(from?: string): Mailer {
  return {
    mode: "preview",
    from,
    async send() {
      throw new Error("The preview mailer never sends");
    },
  };
}

export function resendMailer(apiKey: string, from: string, fetchImpl: typeof fetch = fetch, timeoutMs = RESEND_TIMEOUT_MS): Mailer {
  return {
    mode: "live",
    from,
    async send(email) {
      const signal = AbortSignal.timeout(timeoutMs);
      let res: Response;
      try {
        res = await fetchImpl(RESEND_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            "idempotency-key": email.idempotencyKey,
          },
          body: JSON.stringify({
            from: email.from,
            to: [email.to],
            subject: email.subject,
            text: email.text,
            ...(email.replyTo ? { reply_to: email.replyTo } : {}),
          }),
          signal,
        });
      } catch (error) {
        const code = causeCode(error);
        if (code && NOT_CONNECTED.has(code)) throw new MailError(`Resend could not be reached (${code})`, "not_sent");
        // A timeout or a connection lost mid-request: Resend may have accepted it.
        const what = signal.aborted ? `no answer within ${timeoutMs} ms` : `the connection failed${code ? ` (${code})` : ""}`;
        throw new MailError(`Resend did not confirm the email: ${what}`, "unknown");
      }
      let payload: { id?: unknown; message?: unknown } | null = null;
      try {
        payload = (await res.json()) as { id?: unknown; message?: unknown } | null;
      } catch {
        payload = null;
      }
      if (res.ok) {
        // Accepted, but without an id we cannot tell which email it was: it may well have gone out.
        if (typeof payload?.id !== "string") throw new MailError(`Resend answered HTTP ${res.status} without an email id`, "unknown");
        return { id: payload.id };
      }
      const message = typeof payload?.message === "string" ? payload.message : `HTTP ${res.status}`;
      // 409: another request with the same key is still being processed, which may send it.
      if (res.status === 409) throw new MailError(`Resend is still processing an earlier request: ${message.slice(0, 200)}`, "unknown");
      // 5xx: Resend's own error, or a gateway in front of it timing out, can come after the email was accepted and
      // queued. Only a 4xx is a clear refusal; anything else is left for a person to check, like a timeout.
      if (res.status >= 500) throw new MailError(`Resend answered HTTP ${res.status} without confirming the email: ${message.slice(0, 200)}`, "unknown");
      throw new MailError(`Resend refused the email: ${message.slice(0, 200)}`, "not_sent");
    },
  };
}

/** Live only when every variable is set; otherwise preview, with a warning if live was asked for but cannot run. */
export function createMailer(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Mailer {
  const value = (name: string) => env[name]?.trim() || undefined;
  const from = value("DAYBOOK_MAIL_FROM");
  const apiKey = value("RESEND_API_KEY");
  if (value("DAYBOOK_EMAIL_MODE") !== "live") return previewMailer(from);
  if (!apiKey || !from) {
    console.warn("DAYBOOK_EMAIL_MODE=live needs RESEND_API_KEY and DAYBOOK_MAIL_FROM; approving only previews emails.");
    return previewMailer(from);
  }
  return resendMailer(apiKey, from, fetchImpl);
}
