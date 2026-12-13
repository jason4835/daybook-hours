/**
 * What a guest reads outside the leads: its own stored records (outreach written before staff were masked, Lucy's
 * conversation), run logs, alerts and the brief. None may name a decision-maker, give their email or a link that
 * spells their name, or open a String Browser session; signed in, the same reads keep all of it. Names are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { exportLeadsCsv, KEYS, type Dataset } from "../../../engine";
import type { LeadDetail, RunResponse, Summary } from "../../../shared/api";
import type { LucyConversation } from "../../../shared/lucy";
import type { Brief, Contact, OutreachDraft, Run } from "../../../shared/types";
import { handle as alerts } from "../alerts";
import { handle as briefs } from "../briefs";
import { handle as exportCsv } from "../export";
import { handle as outreach } from "../lead-outreach";
import { handle as leads } from "../leads";
import { handle as lucy } from "../lucy";
import { handle as runs } from "../runs";
import { handle as session } from "../session";
import { handle as summary } from "../summary";
import { API_KEYS } from "../lib/keys";
import { contact, contactIdFor, NOW, smallDataset } from "./builders";
import { PASSCODE, jsonInit, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));
vi.mock("../../../engine/markets", async () => (await import("../../../engine/lucy/markets-fake.test-helper")).fakeMarkets);

beforeEach(() => vi.clearAllMocks());

const NAME = "Ottoline Brackenridge";
const EMAIL = "ottoline.brackenridge@aliz.example";
const PROFILE = "https://www.linkedin.com/in/ottoline-brackenridge-example-0000";
/** The hotel's own team page, which spells the name in its slug. */
const TEAM_PAGE = "https://aliz.example/team/ottoline_brackenridge";
const STAFF: Contact = {
  ...contact,
  id: contactIdFor("aliz", NAME),
  name: NAME,
  role: "gm",
  email: EMAIL,
  emailStatus: "published",
  linkedinUrl: PROFILE,
  sources: [
    { label: "LinkedIn", url: PROFILE, kind: "linkedin" },
    { label: "Team", url: TEAM_PAGE, kind: "hotel_site" },
  ] as Contact["sources"],
};
/** Every value from which a guest could read who this is. */
const SECRETS = ["Brackenridge", "brackenridge", EMAIL, "watch.example", "replay.example", "sess-123"];
const WATCH = "https://watch.example/session/sess-123";
const REPLAY = "https://replay.example/session/sess-123";

const RUN: Run = {
  id: "20261211T150000000Z-abc123",
  trigger: "daily",
  status: "done",
  startedAt: NOW.toISOString(),
  endedAt: NOW.toISOString(),
  keyless: false,
  steps: [
    {
      id: "contacts",
      label: "Decision-makers for the top leads",
      source: "contacts",
      status: "done",
      detail: `1 decision-maker found: ${NAME} at Aliz Hotel, ${TEAM_PAGE}`,
      watchUrl: WATCH,
      replayUrl: REPLAY,
      calls: [
        {
          id: "c1",
          at: NOW.toISOString(),
          surface: "browser",
          target: `${NAME} general manager Aliz Hotel`,
          ok: false,
          ms: 10,
          cached: false,
          keyless: false,
          error: `No email for ${NAME}`,
          sessionId: "sess-123",
          watchUrl: WATCH,
          replayUrl: REPLAY,
        },
      ],
    },
  ],
  totals: { calls: 1, cached: 0, credits: 0, listings: 0, hotels: 0, leads: 0, alerts: 0 },
  error: `Stopped after ${NAME}`,
};

function fixture(): Dataset {
  const dataset = smallDataset();
  dataset.leads[0] = { ...dataset.leads[0], contacts: [STAFF], primaryContactId: STAFF.id };
  dataset.runs = [RUN];
  dataset.alerts = [
    { id: "n1", date: dataset.snapshot.date, type: "new_listing", severity: "low", title: "New decision-maker", detail: `${NAME} is the general manager`, sourceUrl: TEAM_PAGE },
  ];
  dataset.brief = {
    weekOf: dataset.snapshot.date,
    generatedAt: NOW.toISOString(),
    headline: "A week",
    counts: { newListings: 0, delisted: 0, priceChanges: 0, slotChanges: 0, newDirectSellers: 0, napprLessCompetitive: 0, leadsA: 0, leadsB: 0, gaps: 0 },
    topLeads: [{ hotelId: "aliz", name: "Aliz Hotel", score: 80, zone: "midtown", reason: `Decision-maker identified: ${NAME}, GM` }],
    topAlerts: [],
    summary: `Write to ${NAME} first.`,
    // Written by Claude, so the summary is served as stored (a template's is rebuilt from the current leads).
    generatedBy: "claude",
  } satisfies Brief;
  return dataset;
}

/** A record written for a guest before staff were masked: raw contact id, the recipient's email, the full name. */
function oldRecord(): OutreachDraft {
  return {
    hotelId: "aliz",
    contactId: STAFF.id,
    subject: `Day rooms for ${NAME}`,
    body: `Hi ${NAME},\n\nYour team page ${TEAM_PAGE} says you run the hotel.`,
    linkedinNote: `Hello ${NAME}, see ${PROFILE}`,
    status: "approved",
    generatedBy: "template",
    createdAt: NOW.toISOString(),
    approvedAt: NOW.toISOString(),
    approvedBy: "Guest workspace",
    delivery: { mode: "preview", status: "previewed", at: NOW.toISOString(), to: EMAIL, subject: `Day rooms for ${NAME}`, body: `Hi ${NAME},` },
  };
}

function oldConversation(): LucyConversation {
  return {
    id: "conv",
    updatedAt: NOW.toISOString(),
    turns: [
      {
        id: "t1",
        at: NOW.toISOString(),
        user: `Write to ${NAME}`,
        planner: "rules",
        understanding: `A draft for ${NAME}`,
        steps: [],
        limits: [],
        reply: { text: `Drafted to ${NAME} (${EMAIL}), profile ${PROFILE}`, writtenBy: "rules" },
        followUps: [],
        status: "done",
      },
    ],
  } as unknown as LucyConversation;
}

async function workspaceOf(v: Visitor): Promise<string> {
  return ((await (await v.call(summary, "/api/summary")).json()) as Summary).session.workspace;
}

/** Every read this file is about, as `v`, after planting the old records in `v`'s workspace. */
async function walk(v: Visitor, deps: ReturnType<typeof testDeps>): Promise<Record<string, string>> {
  // The real exporter, so the CSV carries the draft's text.
  const real = await vi.importActual<typeof import("../../../engine")>("../../../engine");
  vi.mocked(exportLeadsCsv).mockImplementation(real.exportLeadsCsv);
  const workspace = await workspaceOf(v);
  await deps.store.set(KEYS.outreach(workspace, "aliz"), oldRecord());
  await deps.store.set(API_KEYS.lucyConversation(workspace), oldConversation());
  const out: Record<string, string> = {};
  const text = async (label: string, res: Promise<Response>) => (out[label] = await (await res).text());
  await text("lead detail", v.call(leads, "/api/leads/aliz", {}, { id: "aliz" }));
  await text("csv", v.call(exportCsv, "/api/export.csv?status=all"));
  await text("lucy", v.call(lucy, "/api/lucy"));
  await text("run", v.call(runs, `/api/runs/${RUN.id}`, {}, { id: RUN.id }));
  await text("runs", v.call(runs, "/api/runs"));
  await text("alerts", v.call(alerts, "/api/alerts"));
  await text("brief", v.call(briefs, "/api/briefs/latest"));
  await text("summary", v.call(summary, "/api/summary"));
  // Editing the old record reads it masked and stores it so.
  await text("outreach update", v.call(outreach, "/api/leads/aliz/outreach", jsonInit("PUT", { status: "skipped" }), { id: "aliz" }));
  out["stored outreach"] = JSON.stringify(await deps.store.get(KEYS.outreach(workspace, "aliz")));
  return out;
}

describe("a guest's records, run logs, alerts and brief", () => {
  it("name no decision-maker, give no email or personal link and open no browser session", async () => {
    const deps = testDeps({ seed: async () => fixture() });
    const out = await walk(new Visitor(deps), deps);
    for (const [label, text] of Object.entries(out)) {
      for (const secret of SECRETS) expect(text, `${label} leaks ${secret}`).not.toContain(secret);
      expect(text, `${label} leaks the team page`).not.toContain("ottoline_brackenridge");
    }
    // The reads did reach the records: the masked name is there, the draft's own text is kept.
    for (const label of ["lead detail", "csv", "lucy", "run", "alerts", "brief", "outreach update"]) {
      expect(out[label], label).toContain("Ottoline B.");
    }
    const detail = JSON.parse(out["lead detail"]) as LeadDetail;
    expect(detail.outreach?.contactId).toMatch(/^c_[0-9a-f]{16}$/);
    expect(detail.outreach?.delivery).not.toHaveProperty("to");
    expect(detail.outreach?.body).toContain("Your team page  says you run the hotel.");
    expect(JSON.parse(out["outreach update"])).toMatchObject({ status: "skipped" });
    const { run } = JSON.parse(out.run) as RunResponse;
    expect(run.steps[0]).not.toHaveProperty("watchUrl");
    expect(run.steps[0].calls[0]).not.toHaveProperty("sessionId");
    expect(run.steps[0].calls[0]).toMatchObject({ surface: "browser", target: "Ottoline B. general manager Aliz Hotel" });
  });

  it("keep everything for a signed-in member", async () => {
    const deps = testDeps({ seed: async () => fixture() });
    const v = new Visitor(deps, "192.0.2.80");
    await v.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
    const out = await walk(v, deps);
    const all = Object.values(out).join("\n");
    for (const secret of SECRETS) expect(all, `signed in shows ${secret}`).toContain(secret);
    const { run } = JSON.parse(out.run) as RunResponse;
    expect(run).toEqual(RUN);
  });
});
