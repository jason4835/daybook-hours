/**
 * The approval path's less travelled branches: who the email is from, who it goes to when the draft names nobody,
 * what blocks a send, and how a failure is reported. Every case asserts that nothing reaches the mailer unless all
 * of the send rules hold.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEYS } from "../../../engine";
import type { Contact, OutreachDraft, SenderProfile } from "../../../shared/types";
import { handle as draft } from "../lead-draft";
import { handle as outreach } from "../lead-outreach";
import { previewMailer, type Mailer, type OutgoingEmail } from "../lib/mail";
import { NAPPR_WORKSPACE } from "../lib/session";
import { handle as session } from "../session";
import { contact, contactIdFor, NOW } from "./builders";
import { jsonInit, PASSCODE, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

type TestDeps = ReturnType<typeof testDeps>;

function fakeLive(from: string | undefined, fail?: unknown): Mailer & { sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return {
    mode: "live",
    from,
    sent,
    async send(email) {
      sent.push(email);
      if (fail !== undefined) throw fail;
      return { id: "re_1" };
    },
  };
}

async function signedIn(deps: TestDeps) {
  const visitor = new Visitor(deps, "192.0.2.90");
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

const put = async (visitor: Visitor, id: string, body: unknown) => {
  const res = await visitor.call(outreach, `/api/leads/${id}/outreach`, jsonInit("PUT", body), { id });
  return { status: res.status, body: (await res.json()) as OutreachDraft & { error?: { code: string; message: string } } };
};
const writeDraft = (visitor: Visitor, id: string) => visitor.call(draft, `/api/leads/${id}/draft`, jsonInit("POST", {}), { id });

const storedDraft = (over: Partial<OutreachDraft> = {}): OutreachDraft => ({
  hotelId: "aliz",
  subject: "Daytime stays",
  body: "Hello, Jared here.",
  linkedinNote: "Short note.",
  status: "draft",
  generatedBy: "template",
  createdAt: NOW.toISOString(),
  ...over,
});

beforeEach(() => vi.restoreAllMocks());

describe("the From header", () => {
  it("keeps a configured address that already carries a display name", async () => {
    const mailer = fakeLive("Nappr Partnerships <partners@nappr.example>");
    const nappr = await signedIn(testDeps({ mailer }));
    await writeDraft(nappr, "aliz");
    const res = await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(res.body.status).toBe("sent");
    expect(mailer.sent[0].from).toBe("Nappr Partnerships <partners@nappr.example>");
  });

  it("uses the bare address when the sender's name is empty once unsafe characters are removed", async () => {
    const deps = testDeps({ mailer: fakeLive("jared@nappr.example") });
    await deps.store.set<SenderProfile>(KEYS.settings(NAPPR_WORKSPACE), { name: ' <"> ', title: "", company: "Nappr" });
    const nappr = await signedIn(deps);
    await writeDraft(nappr, "aliz");
    const res = await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(res.body.delivery?.from).toBe("jared@nappr.example");
  });

  it("strips header-breaking characters from the sender's name", async () => {
    const mailer = fakeLive("jared@nappr.example");
    const deps = testDeps({ mailer });
    await deps.store.set<SenderProfile>(KEYS.settings(NAPPR_WORKSPACE), { name: 'Jared "J" <L>\r\nBcc: x', title: "", company: "Nappr" });
    const nappr = await signedIn(deps);
    await writeDraft(nappr, "aliz");
    await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(mailer.sent[0].from).toBe("Jared J LBcc: x <jared@nappr.example>");
    expect(mailer.sent[0].from).not.toMatch(/[\r\n]/);
  });

  it("sets Reply-To to the sender's own address when Settings has one", async () => {
    const mailer = fakeLive("jared@nappr.example");
    const deps = testDeps({ mailer });
    await deps.store.set<SenderProfile>(KEYS.settings(NAPPR_WORKSPACE), {
      name: "Jared Lerner",
      title: "Founder",
      company: "Nappr",
      email: "jared.lerner@nappr.example",
    });
    const nappr = await signedIn(deps);
    await writeDraft(nappr, "aliz");
    const res = await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(mailer.sent[0].replyTo).toBe("jared.lerner@nappr.example");
    expect(res.body.delivery?.replyTo).toBe("jared.lerner@nappr.example");
  });
});

describe("the recipient", () => {
  it("blocks the email when the lead has no contact, and keeps the approval", async () => {
    const mailer = fakeLive("jared@nappr.example");
    const nappr = await signedIn(testDeps({ mailer }));
    await writeDraft(nappr, "hilton-midtown");
    const res = await put(nappr, "hilton-midtown", { status: "approved", confirmSend: true });
    expect(res.body.status).toBe("approved");
    expect(res.body.delivery).toMatchObject({ status: "blocked", reason: expect.stringMatching(/no contact/) });
    expect(mailer.sent).toEqual([]);
  });

  it("falls back to the lead's primary contact when the draft names none", async () => {
    const mailer = fakeLive("jared@nappr.example");
    const deps = testDeps({ mailer });
    await deps.store.set(KEYS.outreach(NAPPR_WORKSPACE, "aliz"), storedDraft());
    const nappr = await signedIn(deps);
    const res = await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(res.body.status).toBe("sent");
    expect(mailer.sent.map((m) => m.to)).toEqual([contact.email]);
  });

  it("sends to the contact the draft names, not the primary one", async () => {
    const mailer = fakeLive("jared@nappr.example");
    const deps = testDeps({ mailer });
    const second: Contact = { ...contact, id: contactIdFor("aliz", "Sam Rivera"), name: "Sam Rivera", email: "sam@aliz.example", emailStatus: "verified" };
    await deps.store.set<Contact[]>(KEYS.contacts("aliz"), [contact, second]);
    await deps.store.set(KEYS.outreach(NAPPR_WORKSPACE, "aliz"), storedDraft({ contactId: second.id }));
    const nappr = await signedIn(deps);
    await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(mailer.sent.map((m) => m.to)).toEqual(["sam@aliz.example"]);
  });

  it("blocks when the draft names a contact the lead no longer has", async () => {
    const mailer = fakeLive("jared@nappr.example");
    const deps = testDeps({ mailer });
    await deps.store.set(KEYS.outreach(NAPPR_WORKSPACE, "aliz"), storedDraft({ contactId: "aliz--someone-gone" }));
    const nappr = await signedIn(deps);
    const res = await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(res.body.delivery).toMatchObject({ status: "blocked", reason: expect.stringMatching(/no longer listed for this hotel/) });
    expect(mailer.sent).toEqual([]);
  });

  it("says an email was already sent even when the earlier delivery recorded no address", async () => {
    const mailer = fakeLive("jared@nappr.example");
    const deps = testDeps({ mailer });
    await deps.store.set(
      KEYS.outreach(NAPPR_WORKSPACE, "aliz"),
      storedDraft({ delivery: { mode: "live", status: "sent", at: NOW.toISOString(), subject: "s", body: "b" } }),
    );
    const nappr = await signedIn(deps);
    const res = await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(res.body.delivery?.status).toBe("blocked");
    expect(res.body.delivery?.reason).toBe("Daybook already sent an email to this hotel, and it sends only one per hotel. Send any follow-up from your own mail.");
    expect(mailer.sent).toEqual([]);
  });
});

describe("live sending without a From address", () => {
  it("blocks rather than sending from nowhere, and asks for no confirmation", async () => {
    const mailer = fakeLive(undefined);
    const nappr = await signedIn(testDeps({ mailer }));
    await writeDraft(nappr, "aliz");
    const res = await put(nappr, "aliz", { status: "approved" });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("approved");
    expect(res.body.delivery).toMatchObject({ status: "blocked", reason: expect.stringMatching(/DAYBOOK_MAIL_FROM/) });
    expect(mailer.sent).toEqual([]);
  });
});

describe("a send that fails", () => {
  it("logs a non-Error rejection without the message body and records the outcome as unknown", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const nappr = await signedIn(testDeps({ mailer: fakeLive("jared@nappr.example", "socket hang up") }));
    await writeDraft(nappr, "aliz");
    const res = await put(nappr, "aliz", { status: "approved", confirmSend: true });
    expect(res.body).toMatchObject({ status: "approved", delivery: { status: "unknown" } });
    expect(res.body.sentAt).toBeUndefined();
    expect(error).toHaveBeenCalledWith("Email for aliz has no confirmed outcome:", "socket hang up");
  });
});

describe("status changes", () => {
  it("refuses an edit and a move to sent in the same request", async () => {
    const visitor = new Visitor(testDeps({ mailer: previewMailer() }));
    await writeDraft(visitor, "aliz");
    await put(visitor, "aliz", { status: "approved" });
    const res = await put(visitor, "aliz", { status: "sent", body: "Changed while marking sent." });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("invalid_transition");
  });

  it("refuses to leave skipped for anything but draft", async () => {
    const visitor = new Visitor(testDeps());
    await writeDraft(visitor, "aliz");
    await put(visitor, "aliz", { status: "skipped" });
    expect((await put(visitor, "aliz", { status: "approved" })).body.error?.code).toBe("invalid_transition");
    expect((await put(visitor, "aliz", { status: "sent" })).body.error?.code).toBe("invalid_transition");
    expect((await put(visitor, "aliz", { status: "draft" })).body.status).toBe("draft");
  });

  it("editing approved text withdraws the approval", async () => {
    const visitor = new Visitor(testDeps());
    await writeDraft(visitor, "aliz");
    await put(visitor, "aliz", { status: "approved" });
    const edited = await put(visitor, "aliz", { subject: "New words" });
    expect(edited.body).toMatchObject({ status: "draft", subject: "New words", editedAt: NOW.toISOString() });
    expect(edited.body.approvedAt).toBeUndefined();
    expect(edited.body.approvedBy).toBeUndefined();
  });

  it("a guest's approval is recorded as the guest workspace's, not the sender's", async () => {
    const visitor = new Visitor(testDeps());
    await writeDraft(visitor, "aliz");
    expect((await put(visitor, "aliz", { status: "approved" })).body.approvedBy).toBe("Guest workspace");
  });

  it("undoing Mark as sent after an edit is a fresh approval", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    await writeDraft(nappr, "aliz");
    await put(nappr, "aliz", { status: "approved" });
    await put(nappr, "aliz", { status: "sent" });
    const later = new Date(NOW.getTime() + 60_000);
    deps.now = () => later;
    const undone = await put(nappr, "aliz", { status: "approved", linkedinNote: "A new note." });
    expect(undone.body.status).toBe("approved");
    expect(undone.body.approvedAt).toBe(later.toISOString());
    expect(undone.body.sentAt).toBeUndefined();
  });

  it("a request with no changes keeps the record as it was", async () => {
    const visitor = new Visitor(testDeps());
    await writeDraft(visitor, "aliz");
    const before = await put(visitor, "aliz", {});
    expect(before.body).toMatchObject({ status: "draft" });
    expect(before.body.editedAt).toBeUndefined();
  });
});
