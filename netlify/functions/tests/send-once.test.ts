/**
 * One real email per hotel, whatever happens to the draft: regenerating, moving back to draft, two tabs approving at
 * once, retries, and sends whose outcome Resend never confirmed. Also: drafts are written from public listings only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEYS } from "../../../engine";
import type { OutreachDraft } from "../../../shared/types";
import type { LeadDetail } from "../../../shared/api";
import { handle as draft } from "../lead-draft";
import { handle as outreach } from "../lead-outreach";
import { handle as leads } from "../leads";
import { API_KEYS } from "../lib/keys";
import { lucyTools } from "../lib/lucy-tools";
import { MailError, type Mailer, type OutgoingEmail } from "../lib/mail";
import { sendIdempotencyKey, sendKeyOf, type EmailSendRecord } from "../lib/sends";
import { NAPPR_WORKSPACE } from "../lib/session";
import { handle as session } from "../session";
import { contact, hotel, NOW, privateInventory, smallDataset } from "./builders";
import { fakeEngine } from "./engine-fake";
import { jsonInit, PASSCODE, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

beforeEach(() => vi.clearAllMocks());

type Deps = ReturnType<typeof testDeps>;
const ID = { id: "aliz" };
const KEY = KEYS.outreach(NAPPR_WORKSPACE, "aliz");
const SEND_KEY = sendKeyOf(NAPPR_WORKSPACE, "aliz");

type Outcome = "ok" | "refuse" | "unknown";
/** A live mailer answering each send with the next outcome (the last repeats); it never touches the network. */
function liveMailer(...outcomes: Outcome[]): Mailer & { sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return {
    mode: "live",
    from: "jared@nappr.example",
    sent,
    async send(email) {
      sent.push(email);
      // A real request takes a moment: long enough for a second request to interleave.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const outcome = outcomes[Math.min(sent.length, outcomes.length) - 1] ?? "ok";
      if (outcome === "refuse") throw new MailError("Resend refused the email: domain not verified", "not_sent");
      if (outcome === "unknown") throw new MailError("Resend did not confirm the email: no answer within 8000 ms", "unknown");
      return { id: `re_${sent.length}` };
    },
  };
}

async function signedIn(deps: Deps) {
  const visitor = new Visitor(deps, "192.0.2.90");
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

const writeDraft = (visitor: Visitor, id = "aliz") => visitor.call(draft, `/api/leads/${id}/draft`, jsonInit("POST", {}), { id });
const putRes = (visitor: Visitor, body: unknown) => visitor.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", body), ID);
const put = async (visitor: Visitor, body: unknown) => (await (await putRes(visitor, body)).json()) as OutreachDraft & { error?: { code: string; message: string } };
const stored = (deps: Deps) => deps.store.data.get(KEY) as OutreachDraft;
const sendRecord = (deps: Deps) => deps.store.data.get(SEND_KEY) as EmailSendRecord | undefined;
const approveAndSend = (visitor: Visitor) => put(visitor, { status: "approved", confirmSend: true });

function setup(...outcomes: Outcome[]) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const mailer = liveMailer(...outcomes);
  const deps = testDeps({ mailer });
  return { deps, mailer };
}

describe("once per hotel, durably", () => {
  it("Regenerate after a real send is refused, and the sent draft is kept", async () => {
    const { deps, mailer } = setup();
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    expect((await approveAndSend(nappr)).status).toBe("sent");
    const res = await writeDraft(nappr);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("already_sent");
    expect(stored(deps)).toMatchObject({ status: "sent", delivery: { status: "sent" } });
    expect(mailer.sent).toHaveLength(1);
  });

  it("no rewrite of the draft can erase the send: a fresh draft approved and confirmed sends nothing", async () => {
    const { deps, mailer } = setup();
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    await approveAndSend(nappr);
    // The draft replaced wholesale, as any path that rewrites it would (an old regenerate, the aftermath of an approval
    // that was blocked and then moved back to draft): status draft, no delivery, or a "blocked" one.
    for (const delivery of [undefined, { ...stored(deps).delivery!, status: "blocked" as const, reason: "x" }]) {
      deps.store.data.set(KEY, { ...stored(deps), status: "draft", delivery, sentAt: undefined, body: "Hi Jane,\n\nA second email." });
      const again = await approveAndSend(nappr);
      expect(again.status).toBe("approved");
      expect(again.delivery).toMatchObject({ status: "blocked", reason: expect.stringMatching(/already sent an email to this hotel \(to jane@aliz.example\)/) });
    }
    expect(mailer.sent).toHaveLength(1);
    expect(sendRecord(deps)).toMatchObject({ state: "sent", to: contact.email, providerId: "re_1" });
  });

  it("two tabs confirming at once send one email, and the draft ends up sent", async () => {
    const { deps, mailer } = setup();
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    const answers = await Promise.all([putRes(nappr, { status: "approved", confirmSend: true }), putRes(nappr, { status: "approved", confirmSend: true })]);
    expect(mailer.sent).toHaveLength(1);
    // They really raced: the other found the send under way (or the draft already changed), not a finished send.
    const bodies = await Promise.all(answers.map((r) => r.json() as Promise<OutreachDraft & { error?: { code: string } }>));
    expect(bodies.filter((b) => b.status === "sent")).toHaveLength(1);
    const other = bodies.find((b) => b.status !== "sent")!;
    expect(other.error?.code === "draft_changed" || /being sent from another tab/.test(other.delivery?.reason ?? "")).toBe(true);
    expect(stored(deps)).toMatchObject({ status: "sent", delivery: { status: "sent" } });
  });

  it("uses one idempotency key per approved message, so a retry is the same email at Resend", async () => {
    const { deps, mailer } = setup("refuse", "ok");
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    expect((await approveAndSend(nappr)).delivery).toMatchObject({ status: "failed", reason: expect.stringMatching(/Nothing was sent/) });
    // Refused: nothing went out, so the hold is released and the same email can be approved again.
    expect(sendRecord(deps)).toBeUndefined();
    await put(nappr, { status: "draft" });
    deps.now = () => new Date(NOW.getTime() + 60_000);
    expect((await approveAndSend(nappr)).status).toBe("sent");
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[0].idempotencyKey).toBe(mailer.sent[1].idempotencyKey);
    const { to, subject, text } = mailer.sent[0];
    expect(sendIdempotencyKey(NAPPR_WORKSPACE, "aliz", to, subject, `${text} Edited.`)).not.toBe(mailer.sent[0].idempotencyKey);
    expect(sendIdempotencyKey("guest-1", "aliz", to, subject, text)).not.toBe(mailer.sent[0].idempotencyKey);
  });

  it("refuses an approval when the draft now goes to someone other than the person on screen", async () => {
    const { deps, mailer } = setup();
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    const res = await putRes(nappr, { status: "approved", confirmSend: true, expectedContactId: "aliz--someone-else" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("contact_changed");
    expect(mailer.sent).toEqual([]);
    expect(stored(deps).status).toBe("draft");
    expect((await put(nappr, { status: "approved", confirmSend: true, expectedContactId: contact.id })).status).toBe("sent");
  });

  it("a stale write is refused rather than overwriting another tab's change", async () => {
    const { deps } = setup();
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    const realGet = deps.store.getVersioned.bind(deps.store);
    // Another tab saves an edit between this request's read and its write.
    deps.store.getVersioned = async <T,>(key: string) => {
      const found = await realGet<T>(key);
      if (key === KEY) await deps.store.set(KEY, { ...stored(deps), body: "Hi Jane,\n\nThe other tab's words." });
      return found;
    };
    const res = await putRes(nappr, { status: "skipped" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("draft_changed");
    expect(stored(deps)).toMatchObject({ status: "draft", body: "Hi Jane,\n\nThe other tab's words." });
  });
});

describe("a send whose outcome is unknown", () => {
  it("is recorded as unknown, not as failed, and holds every further send until a person records what happened", async () => {
    const { deps, mailer } = setup("unknown", "ok");
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    const first = await approveAndSend(nappr);
    expect(first.status).toBe("approved");
    expect(first.delivery).toMatchObject({ status: "unknown", to: contact.email, reason: expect.stringMatching(/may have been sent\. Check Resend/) });
    expect(first.delivery?.reason).not.toMatch(/Nothing was sent/);
    expect(sendRecord(deps)).toMatchObject({ state: "unknown" });

    // Approving again, even confirmed, sends nothing while it is unknown, and asks for no confirmation.
    await put(nappr, { status: "draft" });
    const again = await put(nappr, { status: "approved" });
    expect(again.delivery).toMatchObject({ status: "unknown", reason: expect.stringMatching(/may have been sent/) });
    expect(mailer.sent).toHaveLength(1);

    // Checked: it was not sent. The hold is released and the same message can go.
    const cleared = await put(nappr, { sendOutcome: "not_sent" });
    expect(cleared.delivery).toMatchObject({ status: "failed", reason: expect.stringMatching(/checked the email service: it was not sent/) });
    expect(sendRecord(deps)).toBeUndefined();
    await put(nappr, { status: "draft" });
    expect((await approveAndSend(nappr)).status).toBe("sent");
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[1].idempotencyKey).toBe(mailer.sent[0].idempotencyKey);
  });

  it("recorded as sent: the draft is sent, the lead contacted, and no new draft replaces it", async () => {
    const { deps, mailer } = setup("unknown");
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    await approveAndSend(nappr);
    const sent = await put(nappr, { sendOutcome: "sent" });
    expect(sent).toMatchObject({ status: "sent", sentAt: NOW.toISOString(), delivery: { status: "sent", to: contact.email } });
    expect(sendRecord(deps)).toMatchObject({ state: "sent", resolvedBy: "Jared Lerner" });
    expect(deps.store.data.get(API_KEYS.pipeline(NAPPR_WORKSPACE, "aliz"))).toMatchObject({ stage: "contacted" });
    expect((await writeDraft(nappr)).status).toBe(409);
    expect(mailer.sent).toHaveLength(1);
    // Nothing left to record.
    expect((await putRes(nappr, { sendOutcome: "not_sent" })).status).toBe(409);
  });

  it("a send under way elsewhere cannot be recorded as not sent, and blocks a second approval", async () => {
    const { deps, mailer } = setup();
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    const claim: EmailSendRecord = { state: "sending", hotelId: "aliz", to: contact.email!, subject: "s", body: "b", idempotencyKey: "k", claimedAt: NOW.toISOString() };
    deps.store.data.set(SEND_KEY, claim);
    const approved = await approveAndSend(nappr);
    expect(approved.delivery).toMatchObject({ status: "unknown", reason: expect.stringMatching(/being sent from another tab/) });
    const res = await putRes(nappr, { sendOutcome: "not_sent" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("send_in_progress");
    expect(mailer.sent).toEqual([]);
    // A claim left behind by a function that died mid-send is treated as unknown once it is old.
    deps.now = () => new Date(NOW.getTime() + 10 * 60_000);
    expect((await put(nappr, { sendOutcome: "not_sent" })).delivery?.status).toBe("failed");
  });

  it("only a signed-in person records an outcome, and on its own", async () => {
    const { deps } = setup("unknown");
    const guest = new Visitor(deps);
    await writeDraft(guest);
    const res = await guest.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", { sendOutcome: "sent" }), ID);
    expect(res.status).toBe(401);
    const nappr = await signedIn(deps);
    await writeDraft(nappr);
    await approveAndSend(nappr);
    expect((await putRes(nappr, { sendOutcome: "sent", status: "sent" })).status).toBe(400);
  });
});

describe("drafts are written from public listings only", () => {
  /** Private inventory that puts "aliz" on Nappr in a window its public page does not show. */
  function privateDeps() {
    const inventory = { ...privateInventory, capturedAt: "2026-12-10T08:00:00.000Z" };
    vi.mocked(fakeEngine.resolveHotels).mockImplementation((_listings, inv) => {
      const [aliz, hilton] = smallDataset().snapshot.hotels;
      const privateAliz = {
        ...aliz,
        napprStatus: "via_aggregator" as const,
        presence: [
          ...aliz.presence,
          { platform: "nappr" as const, url: "https://example.test/nappr", slots: [{ start: "07:00", end: "09:00", durationMin: 120 }], offers: [], capturedAt: NOW.toISOString() },
        ],
      };
      const extra = (inv?.hotels ?? []).map((h) => hotel(`inv-${h.hotelId}`, h.name, "dayuse", { napprStatus: "via_aggregator" }));
      return [privateAliz, hilton, ...extra];
    });
    return testDeps({ devPrivateInventory: async () => inventory });
  }

  it("a signed-in draft never sees Nappr's private windows or status", async () => {
    const deps = privateDeps();
    const nappr = await signedIn(deps);
    // The signed-in view itself is private: the lead is on Nappr there.
    const detail = (await (await nappr.call(leads, "/api/leads/aliz", {}, ID)).json()) as LeadDetail;
    expect(detail.lead.hotel.napprStatus).toBe("via_aggregator");
    expect((await writeDraft(nappr)).status).toBe(200);
    const [drafted] = vi.mocked(fakeEngine.draftOutreach).mock.calls[0];
    expect(drafted.hotel.napprStatus).toBe("not_on_nappr");
    expect(drafted.hotel.presence.map((p) => p.platform)).toEqual(["dayuse"]);
    expect(JSON.stringify(drafted)).not.toContain("07:00");
  });

  it("a hotel known only from the private inventory gets no draft, from the editor or from Lucy", async () => {
    const deps = privateDeps();
    const nappr = await signedIn(deps);
    const res = await writeDraft(nappr, "inv-999001");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_public");
    const tools = lucyTools(deps, { workspace: NAPPR_WORKSPACE, signedIn: true, setCookies: [] }, null);
    const batch = await tools.prepareDrafts(["inv-999001", "aliz"], { max: 5, deadlineMs: 60_000 });
    expect(batch.prepared.map((p) => p.leadId)).toEqual(["aliz"]);
    const lucyDraft = deps.store.data.get(KEY) as OutreachDraft;
    expect(lucyDraft.body).not.toContain("bookable by the hour on Nappr");
    expect(deps.store.data.has(KEYS.outreach(NAPPR_WORKSPACE, "inv-999001"))).toBe(false);
  });
});
