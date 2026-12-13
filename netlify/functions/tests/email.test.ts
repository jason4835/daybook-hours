import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEYS } from "../../../engine";
import type { Contact, OutreachDraft } from "../../../shared/types";
import { handle as draft } from "../lead-draft";
import { handle as outreach } from "../lead-outreach";
import { createMailer, MailError, previewMailer, RESEND_URL, resendMailer, type Mailer, type OutgoingEmail } from "../lib/mail";
import { handle as session } from "../session";
import { contact, contactIdFor } from "./builders";
import { jsonInit, PASSCODE, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

const ID = { id: "aliz" };
const APPROVED_AT = "2026-12-11T15:00:00.000Z";
const writeDraft = (visitor: Visitor) => visitor.call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), ID);
const put = async (visitor: Visitor, body: unknown) =>
  (await (await visitor.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", body), ID)).json()) as OutreachDraft;

async function signedIn(deps: ReturnType<typeof testDeps>) {
  const visitor = new Visitor(deps, "192.0.2.80");
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

/** A live mailer that records what it was asked to send and never touches the network. */
function fakeLive(result: "ok" | "refuse" = "ok"): Mailer & { sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return {
    mode: "live",
    from: "jared@nappr.example",
    sent,
    async send(email) {
      sent.push(email);
      if (result === "refuse") throw new MailError("Resend refused the email: domain not verified", "not_sent");
      return { id: "re_123" };
    },
  };
}

beforeEach(() => vi.clearAllMocks());

describe("approving in preview mode (the default)", () => {
  it("builds the exact email, edits included, and sends nothing", async () => {
    const visitor = await signedIn(testDeps({ mailer: previewMailer("jared@nappr.example") }));
    await writeDraft(visitor);
    await put(visitor, { body: "Hi Jane,\n\nAn edit saved before approving." });
    const approved = await put(visitor, { status: "approved", subject: "Edited at the last moment" });
    expect(approved.status).toBe("approved");
    expect(approved.sentAt).toBeUndefined();
    expect(approved.delivery).toEqual({
      mode: "preview",
      status: "previewed",
      at: APPROVED_AT,
      to: contact.email,
      from: "Jared Lerner <jared@nappr.example>",
      subject: "Edited at the last moment",
      body: "Hi Jane,\n\nAn edit saved before approving.",
    });
  });

  it("shows a guest the email but never the hotel's address", async () => {
    const guest = new Visitor(testDeps({ mailer: previewMailer("jared@nappr.example") }));
    await writeDraft(guest);
    const approved = await put(guest, { status: "approved" });
    expect(approved.delivery).toMatchObject({ mode: "preview", status: "previewed", reason: expect.stringMatching(/signed-in/) });
    expect(approved.delivery).not.toHaveProperty("to");
    expect(JSON.stringify(approved)).not.toContain(contact.email!);
  });

  it("never calls send, even for a signed-in session", async () => {
    const mailer = previewMailer();
    const send = vi.spyOn(mailer, "send");
    const nappr = await signedIn(testDeps({ mailer }));
    await writeDraft(nappr);
    expect((await put(nappr, { status: "approved" })).delivery).toMatchObject({ status: "previewed", to: contact.email });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("addresses", () => {
  it.each([
    ["a guessed address", { emailStatus: "pattern" as const }, /is a guess/],
    ["no address", { email: undefined, emailStatus: "none" as const }, /No email address is known/],
  ])("blocks %s, while the approval itself stands", async (_label, over, reason) => {
    const mailer = fakeLive();
    const deps = testDeps({ mailer });
    await deps.store.set<Contact[]>(KEYS.contacts("aliz"), [{ ...contact, ...over }]);
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    const approved = await put(nappr, { status: "approved" });
    expect(approved.status).toBe("approved");
    expect(approved.delivery).toMatchObject({ status: "blocked", reason: expect.stringMatching(reason) });
    expect(approved.delivery?.to).toBeUndefined();
    expect(mailer.sent).toEqual([]);
  });

  it("says there is no contact only when the lead has none", async () => {
    const mailer = fakeLive();
    const nappr = await signedIn(testDeps({ mailer }));
    const hilton = { id: "hilton-midtown" };
    await nappr.call(draft, "/api/leads/hilton-midtown/draft", jsonInit("POST", {}), hilton);
    const res = await nappr.call(outreach, "/api/leads/hilton-midtown/outreach", jsonInit("PUT", { status: "approved" }), hilton);
    const approved = (await res.json()) as OutreachDraft;
    expect(approved.delivery).toMatchObject({ status: "blocked", reason: expect.stringMatching(/has no contact/) });
    expect(mailer.sent).toEqual([]);
  });

  it("names the listed contact's missing address when the draft's own contact dropped off the list", async () => {
    const mailer = fakeLive();
    const deps = testDeps({ mailer });
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    // A later lookup replaces the list: the person the draft was written for is gone, the one left has no address.
    const other: Contact = { ...contact, id: contactIdFor("aliz", "Robin Sample"), name: "Robin Sample", email: undefined, emailStatus: "none" };
    await deps.store.set<Contact[]>(KEYS.contacts("aliz"), [other]);
    const approved = await put(nappr, { status: "approved" });
    expect(approved.delivery).toMatchObject({ status: "blocked", reason: "No email address is known for Robin Sample." });
    expect(mailer.sent).toEqual([]);
  });

  it("never sends to a listed contact the draft was not addressed to", async () => {
    const mailer = fakeLive();
    const deps = testDeps({ mailer });
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    const other: Contact = { ...contact, id: contactIdFor("aliz", "Robin Sample"), name: "Robin Sample", email: "robin@aliz.example" };
    await deps.store.set<Contact[]>(KEYS.contacts("aliz"), [other]);
    const approved = await put(nappr, { status: "approved", confirmSend: true });
    expect(approved.delivery).toMatchObject({ status: "blocked", reason: expect.stringMatching(/no longer listed/) });
    expect(mailer.sent).toEqual([]);
  });
});

describe("approving with live sending configured", () => {
  it("sends the approved text to the published address and marks it sent", async () => {
    const mailer = fakeLive();
    const nappr = await signedIn(testDeps({ mailer }));
    await writeDraft(nappr);
    const sent = await put(nappr, { status: "approved", body: "Hi Jane,\n\nThe final words.", confirmSend: true });
    expect(mailer.sent).toEqual([
      {
        from: "Jared Lerner <jared@nappr.example>",
        to: contact.email,
        subject: "Daytime stays at Aliz Hotel Times Square",
        text: "Hi Jane,\n\nThe final words.",
        idempotencyKey: expect.stringMatching(/^daybook-[0-9a-f]{48}$/),
      },
    ]);
    expect(sent).toMatchObject({ status: "sent", sentAt: APPROVED_AT, approvedAt: APPROVED_AT });
    expect(sent.delivery).toMatchObject({ mode: "live", status: "sent", providerId: "re_123", body: "Hi Jane,\n\nThe final words." });
  });

  it("refuses to send without confirmation: 409, the recipient named, nothing sent and nothing saved", async () => {
    const mailer = fakeLive();
    const nappr = await signedIn(testDeps({ mailer }));
    await writeDraft(nappr);
    const res = await nappr.call(outreach, "/api/leads/aliz/outreach", { method: "PUT", body: JSON.stringify({ status: "approved", body: "Hi Jane,\n\nEdited words." }) }, { id: "aliz" });
    expect(res.status).toBe(409);
    const error = ((await res.json()) as { error: { code: string; message: string } }).error;
    expect(error.code).toBe("confirm_send");
    expect(error.message).toContain(`<${contact.email}>`);
    expect(error.message).toContain("jared@nappr.example");
    expect(error.message).toMatch(/real email/);
    expect(mailer.sent).toEqual([]);
    // The draft is untouched, edits included: confirming sends exactly what is on screen then.
    const confirmed = await put(nappr, { status: "approved", body: "Hi Jane,\n\nEdited words.", confirmSend: true });
    expect(confirmed.status).toBe("sent");
    expect(mailer.sent.map((m) => m.text)).toEqual(["Hi Jane,\n\nEdited words."]);
  });

  it("tells the session whether approving can send: live sending and signed in, nothing less", async () => {
    const info = async (v: Visitor) => ((await (await v.call(session, "/api/session")).json()) as { emailSends?: boolean; session?: { emailSends?: boolean } });
    const flag = (r: { emailSends?: boolean; session?: { emailSends?: boolean } }) => r.emailSends ?? r.session?.emailSends;
    expect(flag(await info(await signedIn(testDeps({ mailer: fakeLive() }))))).toBe(true);
    expect(flag(await info(new Visitor(testDeps({ mailer: fakeLive() }))))).toBe(false);
    expect(flag(await info(await signedIn(testDeps())))).toBe(false);
  });

  it("asks for no confirmation when nothing would be sent", async () => {
    const guest = new Visitor(testDeps({ mailer: fakeLive() }));
    await writeDraft(guest);
    expect((await put(guest, { status: "approved" })).delivery?.status).toBe("previewed");
    const preview = new Visitor(testDeps());
    await writeDraft(preview);
    expect((await put(preview, { status: "approved", confirmSend: true })).delivery?.status).toBe("previewed");
  });

  it("only previews for a guest", async () => {
    const mailer = fakeLive();
    const guest = new Visitor(testDeps({ mailer }));
    await writeDraft(guest);
    const approved = await put(guest, { status: "approved" });
    expect(approved.status).toBe("approved");
    expect(approved.delivery).toMatchObject({ mode: "live", status: "previewed", reason: expect.stringMatching(/signed-in/) });
    expect(mailer.sent).toEqual([]);
  });

  it("keeps the approval when the service refuses, and says nothing was sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const nappr = await signedIn(testDeps({ mailer: fakeLive("refuse") }));
    await writeDraft(nappr);
    const approved = await put(nappr, { status: "approved", confirmSend: true });
    expect(approved.status).toBe("approved");
    expect(approved.sentAt).toBeUndefined();
    expect(approved.delivery).toMatchObject({ status: "failed", reason: expect.stringMatching(/Nothing was sent/) });
  });

  it("never sends a second email to the same hotel: a sent email stays sent", async () => {
    const mailer = fakeLive();
    const nappr = await signedIn(testDeps({ mailer }));
    await writeDraft(nappr);
    await put(nappr, { status: "approved", confirmSend: true });
    const back = await put(nappr, { status: "draft", body: "Hi Jane,\n\nA second try." });
    expect(back).toMatchObject({ error: { code: "already_sent", message: expect.stringMatching(/already sent an email to this hotel \(to jane@aliz.example\)/) } });
    // "Not sent yet" is refused too: it would be untrue.
    expect(await put(nappr, { status: "approved", confirmSend: true })).toMatchObject({ error: { code: "already_sent" } });
    expect(mailer.sent).toHaveLength(1);
  });

  it("does not send when undoing Mark as sent", async () => {
    const mailer = previewMailer();
    const visitor = new Visitor(testDeps({ mailer }));
    await writeDraft(visitor);
    const approved = await put(visitor, { status: "approved" });
    await put(visitor, { status: "sent" });
    const undone = await put(visitor, { status: "approved" });
    expect(undone.delivery).toEqual(approved.delivery);
  });
});

describe("mailer", () => {
  const email: OutgoingEmail = {
    from: "Jared Lerner <jared@nappr.example>",
    to: "jane@aliz.example",
    replyTo: "jared@nappr.example",
    subject: "Day rooms",
    text: "Hi Jane,\n\nBody.",
    idempotencyKey: "k1",
  };

  it("posts one plain-text email to Resend with an idempotency key", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: "re_9" }), { status: 200 }));
    expect(await resendMailer("re_test_key", "jared@nappr.example", fetchImpl as typeof fetch).send(email)).toEqual({ id: "re_9" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RESEND_URL);
    expect(init.headers).toMatchObject({ authorization: "Bearer re_test_key", "idempotency-key": "k1" });
    expect(JSON.parse(init.body as string)).toEqual({
      from: email.from,
      to: ["jane@aliz.example"],
      subject: "Day rooms",
      text: "Hi Jane,\n\nBody.",
      reply_to: "jared@nappr.example",
    });
  });

  it("throws with Resend's message when it refuses: nothing was sent", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: "The domain is not verified" }), { status: 403 }));
    const error = await resendMailer("k", "a@b.example", fetchImpl as typeof fetch).send(email).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MailError);
    expect(error).toMatchObject({ outcome: "not_sent", message: expect.stringMatching(/domain is not verified/) });
  });

  it("gives up after its timeout, and says the outcome is unknown", async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason))),
    );
    const error = await resendMailer("k", "a@b.example", fetchImpl as unknown as typeof fetch, 20).send(email).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "MailError", outcome: "unknown", message: expect.stringMatching(/no answer within 20 ms/) });
    expect((fetchImpl.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["a 2xx it cannot read", () => new Response("<html>ok</html>", { status: 200 }), "unknown"],
    ["a 2xx without an id", () => new Response(JSON.stringify({}), { status: 200 }), "unknown"],
    ["a request still in progress at Resend (409)", () => new Response(JSON.stringify({ message: "concurrent" }), { status: 409 }), "unknown"],
    ["a server error (500)", () => new Response(JSON.stringify({ message: "down" }), { status: 500 }), "unknown"],
    ["a gateway timeout in front of Resend (504)", () => new Response("<html>504</html>", { status: 504 }), "unknown"],
    ["a refusal (422)", () => new Response(JSON.stringify({ message: "invalid to" }), { status: 422 }), "not_sent"],
    ["a rate limit (429)", () => new Response(JSON.stringify({ message: "slow down" }), { status: 429 }), "not_sent"],
  ])("classifies %s as %s", async (_label, answer, outcome) => {
    const fetchImpl = vi.fn(async () => answer());
    await expect(resendMailer("k", "a@b.example", fetchImpl as unknown as typeof fetch).send(email)).rejects.toMatchObject({ outcome });
  });

  it.each([
    ["Resend could not be reached", "ENOTFOUND", "not_sent"],
    ["the connection was refused", "ECONNREFUSED", "not_sent"],
    ["the connection dropped mid-request", "ECONNRESET", "unknown"],
  ])("when %s the outcome is %s", async (_label, code, outcome) => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
    });
    await expect(resendMailer("k", "a@b.example", fetchImpl as unknown as typeof fetch).send(email)).rejects.toMatchObject({ outcome });
  });

  it.each([
    [{}, "preview"],
    [{ RESEND_API_KEY: "k", DAYBOOK_MAIL_FROM: "a@b.example" }, "preview"],
    [{ DAYBOOK_EMAIL_MODE: "live", RESEND_API_KEY: "k" }, "preview"],
    [{ DAYBOOK_EMAIL_MODE: "live", DAYBOOK_MAIL_FROM: "a@b.example" }, "preview"],
    [{ DAYBOOK_EMAIL_MODE: "live", RESEND_API_KEY: "k", DAYBOOK_MAIL_FROM: "a@b.example" }, "live"],
  ])("is live only with all three variables: %j -> %s", (env, mode) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn();
    expect(createMailer(env, fetchImpl as unknown as typeof fetch).mode).toBe(mode);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("the preview mailer refuses to send", async () => {
    await expect(previewMailer().send(email)).rejects.toThrow(/never sends/);
  });
});
