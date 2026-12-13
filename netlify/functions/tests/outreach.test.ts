import { beforeEach, describe, expect, it, vi } from "vitest";
import { draftOutreach, KEYS } from "../../../engine";
import type { LeadDetail, LeadsResponse } from "../../../shared/api";
import type { OutreachDraft } from "../../../shared/types";
import { handle as draft } from "../lead-draft";
import { handle as outreach } from "../lead-outreach";
import { handle as leads } from "../leads";
import { handle as session } from "../session";
import { contact } from "./builders";
import { PASSCODE, jsonInit, parseSse, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

const ID = { id: "aliz" };
const writeDraft = (visitor: Visitor, body: unknown = {}) =>
  visitor.call(draft, "/api/leads/aliz/draft", jsonInit("POST", body), ID);
const put = (visitor: Visitor, body: unknown) => visitor.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", body), ID);
/** The id this visitor is shown for the lead's one contact: opaque for a guest, the real one signed in. */
const shownContactId = async (visitor: Visitor) =>
  ((await (await visitor.call(leads, "/api/leads/aliz", {}, ID)).json()) as LeadDetail).lead.contacts[0].id;
const status = async (visitor: Visitor) =>
  ((await (await visitor.call(leads, "/api/leads")).json()) as LeadsResponse).leads.find((l) => l.id === "aliz")
    ?.outreachStatus;

beforeEach(() => vi.clearAllMocks());

describe("POST /api/leads/:id/draft (Server-Sent Events)", () => {
  it("streams delta events, then done with the saved draft", async () => {
    const deps = testDeps();
    const visitor = new Visitor(deps);
    const res = await writeDraft(visitor);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const text = await res.text();
    expect(text.endsWith("\n\n")).toBe(true);
    const events = parseSse(text);
    expect(events.map((e) => e.event)).toEqual(["delta", "delta", "done"]);
    expect(events[0].data).toEqual({ text: "Hello " });
    const saved = (events[2].data as { outreach: OutreachDraft }).outreach;
    // A guest's draft names the contact by the opaque id the guest was shown, never by the id that spells the name.
    expect(saved).toMatchObject({ hotelId: "aliz", contactId: await shownContactId(visitor), status: "draft" });
    expect(saved.contactId).toMatch(/^c_[0-9a-f]{16}$/);
    const workspace = [...deps.store.data.keys()].find((k) => k.startsWith("outreach/"));
    expect(deps.store.data.get(workspace!)).toEqual(saved);
  });

  it("uses the workspace's sender profile and the requested contact", async () => {
    const visitor = new Visitor(testDeps());
    const opaque = await shownContactId(visitor);
    expect((await writeDraft(visitor, { contactId: opaque })).status).toBe(200);
    expect(vi.mocked(draftOutreach).mock.calls[0][2]).toMatchObject({ name: "Jared Lerner", company: "Nappr" });
    expect(vi.mocked(draftOutreach).mock.calls[0][1]).toMatchObject({ id: opaque, name: "Jane D." });
    expect((await writeDraft(visitor, { contactId: "nobody" })).status).toBe(400);
  });

  it("refuses a guest's raw contact id exactly like an unknown one, so a guessed name cannot be confirmed", async () => {
    const visitor = new Visitor(testDeps());
    const raw = await writeDraft(visitor, { contactId: contact.id });
    const unknown = await writeDraft(visitor, { contactId: "aliz--someone-else" });
    expect(raw.status).toBe(400);
    expect(unknown.status).toBe(400);
    const [a, b] = [(await raw.json()) as { error: { code: string } }, (await unknown.json()) as { error: { code: string } }];
    expect(a.error.code).toBe("unknown_contact");
    expect(b.error.code).toBe("unknown_contact");
    expect(vi.mocked(draftOutreach)).not.toHaveBeenCalled();
  });

  it("signed in, takes and stores the real contact id", async () => {
    const deps = testDeps();
    const visitor = new Visitor(deps, "192.0.2.21");
    await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
    expect(await shownContactId(visitor)).toBe(contact.id);
    const events = parseSse(await (await writeDraft(visitor, { contactId: contact.id })).text());
    expect((events.at(-1)!.data as { outreach: OutreachDraft }).outreach.contactId).toBe(contact.id);
    expect((deps.store.data.get(KEYS.outreach("nappr", "aliz")) as OutreachDraft).contactId).toBe(contact.id);
  });

  it("ends with an error event when the draft fails, and saves nothing", async () => {
    vi.mocked(draftOutreach).mockRejectedValueOnce(new Error("model down"));
    const deps = testDeps();
    const events = parseSse(await (await writeDraft(new Visitor(deps))).text());
    expect(events).toEqual([{ event: "error", data: { code: "draft_failed", message: expect.any(String) } }]);
    expect([...deps.store.data.keys()].some((k) => k.startsWith("outreach/"))).toBe(false);
  });

  it("answers plain JSON errors before streaming", async () => {
    const visitor = new Visitor(testDeps());
    const missing = await visitor.call(draft, "/api/leads/nope/draft", jsonInit("POST", {}), { id: "nope" });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");
    expect((await writeDraft(visitor, { extra: true })).status).toBe(400);
    expect((await visitor.call(draft, "/api/leads/aliz/draft", {}, ID)).status).toBe(405);
  });
});

describe("PUT /api/leads/:id/outreach status machine", () => {
  it("approves, then marks sent only from approved, stamping who and when", async () => {
    const visitor = new Visitor(testDeps());
    await writeDraft(visitor);
    expect((await put(visitor, { status: "sent" })).status).toBe(409);

    const approved = (await (await put(visitor, { status: "approved" })).json()) as OutreachDraft;
    expect(approved).toMatchObject({ status: "approved", approvedAt: "2026-12-11T15:00:00.000Z", approvedBy: "Guest workspace" });

    const sent = (await (await put(visitor, { status: "sent" })).json()) as OutreachDraft;
    expect(sent).toMatchObject({ status: "sent", sentAt: "2026-12-11T15:00:00.000Z", approvedAt: approved.approvedAt });
    expect((await put(visitor, { body: "Changed after sending" })).status).toBe(409);

    const back = (await (await put(visitor, { status: "draft" })).json()) as OutreachDraft;
    expect(back.status).toBe("draft");
    expect(back.approvedAt).toBeUndefined();
    expect(back.sentAt).toBeUndefined();
  });

  it("withdraws approval when approved text is edited, and stamps editedAt", async () => {
    const visitor = new Visitor(testDeps());
    await writeDraft(visitor);
    await put(visitor, { status: "approved" });
    const edited = (await (await put(visitor, { subject: "New subject" })).json()) as OutreachDraft;
    expect(edited).toMatchObject({ status: "draft", subject: "New subject", editedAt: "2026-12-11T15:00:00.000Z" });
    expect(edited.approvedBy).toBeUndefined();
  });

  it("allows skip from draft or approved, and nothing but draft after a skip", async () => {
    const visitor = new Visitor(testDeps());
    await writeDraft(visitor);
    expect((await put(visitor, { status: "skipped" })).status).toBe(200);
    const res = await put(visitor, { status: "approved" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "invalid_transition" } });
    expect((await put(visitor, { status: "sent" })).status).toBe(409);

    await put(visitor, { status: "draft" });
    await put(visitor, { status: "approved" });
    const skipped = (await (await put(visitor, { status: "skipped" })).json()) as OutreachDraft;
    expect(skipped.status).toBe("skipped");
    expect(skipped.approvedAt).toBeUndefined();
    expect(skipped.approvedBy).toBeUndefined();
  });

  it("undoes Mark as sent back to approved, keeping the original approval", async () => {
    let now = new Date("2026-12-11T15:00:00.000Z");
    const visitor = new Visitor(testDeps({ now: () => now }));
    await writeDraft(visitor);
    await put(visitor, { status: "approved" });
    now = new Date("2026-12-11T16:00:00.000Z");
    await put(visitor, { status: "sent" });
    const undone = (await (await put(visitor, { status: "approved" })).json()) as OutreachDraft;
    expect(undone).toMatchObject({ status: "approved", approvedAt: "2026-12-11T15:00:00.000Z", approvedBy: "Guest workspace" });
    expect(undone.sentAt).toBeUndefined();
    expect((await put(visitor, { status: "skipped" })).status).toBe(200);
  });

  it("records the signed-in sender as approver", async () => {
    const visitor = new Visitor(testDeps(), "192.0.2.20");
    await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
    await writeDraft(visitor);
    expect(await (await put(visitor, { status: "approved" })).json()).toMatchObject({ approvedBy: "Jared Lerner" });
  });

  it("lets a guest choose a contact by its opaque id only, and stores the opaque id", async () => {
    const deps = testDeps();
    const visitor = new Visitor(deps);
    await writeDraft(visitor);
    const opaque = await shownContactId(visitor);
    const raw = await put(visitor, { contactId: contact.id });
    expect(raw.status).toBe(400);
    expect(await raw.json()).toMatchObject({ error: { code: "unknown_contact" } });
    expect((await put(visitor, { contactId: "aliz--someone-else" })).status).toBe(400);
    const chosen = await put(visitor, { contactId: opaque, status: "approved" });
    expect(chosen.status).toBe(200);
    expect(await chosen.json()).toMatchObject({ contactId: opaque, status: "approved", delivery: { status: "previewed" } });
    const key = [...deps.store.data.keys()].find((k) => k.startsWith("outreach/g-"))!;
    expect((deps.store.data.get(key) as OutreachDraft).contactId).toBe(opaque);
  });

  it("shows a guest's record written before ids were masked with the opaque id, and approves it", async () => {
    const deps = testDeps();
    const visitor = new Visitor(deps);
    await writeDraft(visitor);
    const opaque = await shownContactId(visitor);
    const key = [...deps.store.data.keys()].find((k) => k.startsWith("outreach/g-"))!;
    deps.store.data.set(key, { ...(deps.store.data.get(key) as OutreachDraft), contactId: contact.id });
    const detail = (await (await visitor.call(leads, "/api/leads/aliz", {}, ID)).json()) as LeadDetail;
    expect(detail.outreach?.contactId).toBe(opaque);
    const approved = (await (await put(visitor, { status: "approved" })).json()) as OutreachDraft;
    expect(approved).toMatchObject({ contactId: opaque, delivery: { status: "previewed" } });
    expect((deps.store.data.get(key) as OutreachDraft).contactId).toBe(opaque);
  });

  it("validates input", async () => {
    const visitor = new Visitor(testDeps());
    expect((await put(visitor, { status: "approved" })).status).toBe(404);
    await writeDraft(visitor);
    for (const body of [{ status: "published" }, { subject: "" }, { linkedinNote: "x".repeat(301) }, { send: true }]) {
      const res = await put(visitor, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_body" } });
    }
    const unknownLead = await visitor.call(outreach, "/api/leads/nope/outreach", jsonInit("PUT", {}), { id: "nope" });
    expect(unknownLead.status).toBe(404);
  });
});

describe("workspaces", () => {
  it("keep each visitor's drafts and approvals to themselves", async () => {
    const deps = testDeps();
    const alice = new Visitor(deps, "192.0.2.30");
    const bob = new Visitor(deps, "192.0.2.31");
    const nappr = new Visitor(deps, "192.0.2.32");
    await nappr.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));

    await writeDraft(alice);
    await put(alice, { status: "approved" });

    expect(await status(alice)).toBe("approved");
    expect(await status(bob)).toBe("none");
    expect(await status(nappr)).toBe("none");
    const detail = (await (await bob.call(leads, "/api/leads/aliz", {}, ID)).json()) as LeadDetail;
    expect(detail.outreach).toBeNull();
    expect((await put(bob, { status: "approved" })).status).toBe(404);
    expect(deps.store.data.has(KEYS.outreach("nappr", "aliz"))).toBe(false);
  });
});
