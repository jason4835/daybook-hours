/**
 * Hotel staff stay hidden from guests in every response, ids included. Contact ids are built as
 * `${hotel.id}--${slugify(name)}` (engine/contacts/find.ts), so an id a guest is shown must be opaque, and anything a
 * guest's requests store (drafts, outreach records) must hold the opaque id too. The names below are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { exportLeadsCsv, lookupContacts, type Dataset } from "../../../engine";
import type { LeadDetail, LeadsResponse } from "../../../shared/api";
import type { LucyResponse, LucyTurn } from "../../../shared/lucy";
import type { Contact, OutreachDraft } from "../../../shared/types";
import type { ApiHandler } from "../lib/app";
import { handle as alerts } from "../alerts";
import { handle as briefs } from "../briefs";
import { handle as clock } from "../clock";
import { handle as exportCsv } from "../export";
import { handle as draft } from "../lead-draft";
import { handle as enrich } from "../lead-enrich";
import { handle as outreach } from "../lead-outreach";
import { handle as leads } from "../leads";
import { handle as lucy } from "../lucy";
import { handle as step } from "../lucy-step";
import { handle as radar } from "../radar";
import { handle as session } from "../session";
import { handle as sheet } from "../sheet";
import { handle as summary } from "../summary";
import { contact, contactIdFor, smallDataset } from "./builders";
import { PASSCODE, jsonInit, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));
vi.mock("../../../engine/markets", async () => (await import("../../../engine/lucy/markets-fake.test-helper")).fakeMarkets);

beforeEach(() => vi.clearAllMocks());

/** Two made-up people with distinctive last names, each with an email, a LinkedIn profile and a search link. */
const PEOPLE = [
  { first: "Ottoline", last: "Brackenridge", linkedin: "ottoline-brackenridge-example-0000" },
  { first: "Peregrine", last: "Zabriskie", linkedin: "peregrine-zabriskie-example-0000" },
];

function person(hotelId: string, p: (typeof PEOPLE)[number], role: Contact["role"]): Contact {
  const name = `${p.first} ${p.last}`;
  return {
    ...contact,
    id: contactIdFor(hotelId, name),
    name,
    role,
    email: `${p.first.toLowerCase()}.${p.last.toLowerCase()}@aliz.example`,
    emailStatus: "published",
    linkedinUrl: `https://www.linkedin.com/in/${p.linkedin}`,
    sources: [
      { label: "LinkedIn", url: `https://www.linkedin.com/in/${p.linkedin}`, kind: "linkedin" },
      { label: "Search", url: `https://search.example/?q=${encodeURIComponent(name)}`, kind: "search" },
    ] as Contact["sources"],
  };
}

const STAFF = [person("aliz", PEOPLE[0], "gm"), person("aliz", PEOPLE[1], "owner")];

/** Every value from which a guest could read who these people are. */
const SECRETS = PEOPLE.flatMap((p) => [
  p.last,
  p.last.toLowerCase(),
  `${p.first}-${p.last}`.toLowerCase(),
  p.linkedin,
  `${p.first.toLowerCase()}.${p.last.toLowerCase()}@aliz.example`,
]);

function fixture(): Dataset {
  const dataset = smallDataset();
  const aliz = dataset.leads[0];
  dataset.leads[0] = {
    ...aliz,
    contacts: STAFF,
    primaryContactId: STAFF[0].id,
    score: {
      ...aliz.score,
      reasons: [
        ...aliz.score.reasons,
        { signal: "relationship", points: 10, reason: `Decision-maker identified: ${STAFF[0].name}, GM`, sourceUrl: STAFF[0].linkedinUrl },
      ],
    },
  };
  return dataset;
}

/** Ids that cross to the client: every contact id, primaryContactId and contactId anywhere in a value. */
function idsIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) idsIn(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if ((k === "primaryContactId" || k === "contactId") && typeof v === "string") out.push(v);
      if (k === "contacts" && Array.isArray(v)) for (const c of v as { id?: unknown }[]) if (typeof c?.id === "string") out.push(c.id);
      idsIn(v, out);
    }
  }
  return out;
}

async function signIn(v: Visitor) {
  await v.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return v;
}

/** Runs one Lucy turn to the end and returns every response text, the last being GET /api/lucy (her state). */
async function lucyTurn(v: Visitor, message: string): Promise<{ texts: string[]; turn: LucyTurn }> {
  const texts: string[] = [];
  let text = await (await v.call(lucy, "/api/lucy", jsonInit("POST", { message }))).text();
  texts.push(text);
  let turn = (JSON.parse(text) as LucyResponse).conversation!.turns.at(-1)!;
  for (let i = 0; i < 30 && turn.status === "working"; i++) {
    text = await (await v.call(step, "/api/lucy/step", jsonInit("POST", { turnId: turn.id }))).text();
    texts.push(text);
    turn = (JSON.parse(text) as LucyResponse).conversation!.turns.find((t) => t.id === turn.id)!;
  }
  texts.push(await (await v.call(lucy, "/api/lucy")).text());
  return { texts, turn };
}

/**
 * Walks every endpoint that can carry lead or contact data, as `v`, and returns each response as text, keyed by what
 * was called. The CSV is built by the real exporter, so it carries contact columns.
 */
async function walk(v: Visitor, deps: ReturnType<typeof testDeps>): Promise<Record<string, string>> {
  const real = await vi.importActual<typeof import("../../../engine")>("../../../engine");
  vi.mocked(exportLeadsCsv).mockImplementation(real.exportLeadsCsv);
  // A lookup that re-finds both people (as the real one would, with the same production-shape ids).
  vi.mocked(lookupContacts).mockResolvedValue({ contacts: STAFF.map((c) => ({ ...c, confidence: 0.95 })), answered: 3, asked: 3 });
  const ID = { id: "aliz" };
  const out: Record<string, string> = {};
  const text = async (label: string, res: Promise<Response>) => (out[label] = await (await res).text());

  await text("leads list", v.call(leads, "/api/leads"));
  await text("lead detail", v.call(leads, "/api/leads/aliz", {}, ID));
  const shown = (JSON.parse(out["lead detail"]) as LeadDetail).lead.contacts.map((c) => c.id);
  await text("enrich", v.call(enrich, "/api/leads/aliz/enrich", { method: "POST" }, ID));
  await text("draft", v.call(draft, "/api/leads/aliz/draft", jsonInit("POST", { contactId: shown[1] }), ID));
  await text("outreach update", v.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", { contactId: shown[0] }), ID));
  await text("outreach approve", v.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", { status: "approved" }), ID));
  await text("lead detail after", v.call(leads, "/api/leads/aliz", {}, ID));
  await text("export csv", v.call(exportCsv, "/api/export.csv?status=all"));
  await text("summary", v.call(summary, "/api/summary"));
  await text("briefs", v.call(briefs, "/api/briefs/latest"));
  await text("alerts", v.call(alerts, "/api/alerts"));
  await text("radar", v.call(radar, "/api/radar"));
  await text("clock", v.call(clock, "/api/clock"));
  await text("sheet", v.call(sheet, "/api/sheet/aliz", {}, { hotelId: "aliz" }));
  // "Book me meetings": find prospects, find decision-makers for them, prepare drafts; then her state.
  const { texts, turn } = await lucyTurn(v, "Book me meetings");
  expect(turn.steps.map((s) => s.step.tool)).toEqual(["find_prospects", "find_decision_makers", "prepare_drafts"]);
  texts.forEach((t, i) => (out[`lucy ${i}`] = t));
  // What a later response re-reads: this workspace's stored outreach records.
  const workspaceRecords = [...deps.store.data.entries()].filter(([k]) => k.startsWith("outreach/"));
  out["stored outreach"] = JSON.stringify(workspaceRecords);
  return out;
}

describe("contact ids across the guest boundary", () => {
  it("a guest is shown no contact id, primaryContactId or contactId holding any part of a name", async () => {
    const deps = testDeps({ seed: async () => fixture() });
    const out = await walk(new Visitor(deps), deps);
    const ids = Object.values(out).flatMap((t) => {
      try {
        return idsIn(JSON.parse(t));
      } catch {
        return []; // CSV, SSE
      }
    });
    // SSE events carry the drafted record: read its contactId too.
    for (const m of out.draft.matchAll(/"contactId":"([^"]*)"/g)) ids.push(m[1]);
    expect(ids.length, "sanity: ids were shown").toBeGreaterThan(5);
    const parts = PEOPLE.flatMap((p) => [p.first, p.last]).map((s) => s.toLowerCase());
    for (const id of ids) {
      expect(id).toMatch(/^c_[0-9a-f]{16}$/);
      for (const part of parts) expect(id.toLowerCase()).not.toContain(part);
    }
  });

  it("no guest response, nor any record stored for the guest, names the staff; signed in, the same walk does", async () => {
    const guestDeps = testDeps({ seed: async () => fixture() });
    const guest = await walk(new Visitor(guestDeps), guestDeps);
    for (const [label, text] of Object.entries(guest)) {
      for (const secret of SECRETS) expect(text, `${label} leaks ${secret}`).not.toContain(secret);
    }
    // The walk did reach the staff: masked names were shown and drafted to.
    expect(guest["lead detail"]).toContain("Ottoline B.");
    expect(guest.draft).toContain("Peregrine Z.");
    expect(JSON.parse(guest["outreach approve"])).toMatchObject({ status: "approved", delivery: { status: "previewed" } });

    const memberDeps = testDeps({ seed: async () => fixture() });
    const member = await walk(await signIn(new Visitor(memberDeps, "192.0.2.60")), memberDeps);
    const all = Object.values(member).join("\n");
    for (const secret of SECRETS) expect(all, `signed in shows ${secret}`).toContain(secret);
    // Signed in, ids are the real ones, in and out, and stored so.
    expect((JSON.parse(member["lead detail"]) as LeadDetail).lead.primaryContactId).toBe(STAFF[0].id);
    const stored = memberDeps.store.data.get("outreach/nappr/aliz") as OutreachDraft;
    expect(stored.contactId).toBe(STAFF[0].id);
    expect(member["lead detail after"]).toContain(`"contactId":"${STAFF[0].id}"`);
  });

  it("the opaque id is stable across requests and the same for every guest", async () => {
    const deps = testDeps({ seed: async () => fixture() });
    const ids = async (v: Visitor) =>
      ((await (await v.call(leads, "/api/leads/aliz", {}, { id: "aliz" })).json()) as LeadDetail).lead.contacts.map((c) => c.id);
    const a = new Visitor(deps, "192.0.2.70");
    const first = await ids(a);
    expect(await ids(a)).toEqual(first);
    expect(await ids(new Visitor(deps, "192.0.2.71"))).toEqual(first);
    const rows = ((await (await a.call(leads, "/api/leads")).json()) as LeadsResponse).leads;
    expect(rows.find((r) => r.id === "aliz")?.contactName).toBe("Ottoline B.");
  });
});
