import { beforeEach, describe, expect, it, vi } from "vitest";
import { exportLeadsCsv, KEYS, lookupContacts } from "../../../engine";
import type { Contact } from "../../../shared/types";
import type {
  AlertsResponse,
  BriefResponse,
  DaySheetResponse,
  InventoryStatus,
  LeadDetail,
  LeadRow,
  LeadsResponse,
  RadarResponse,
  RunsResponse,
  Settings,
  Summary,
} from "../../../shared/api";
import type { ApiHandler } from "../lib/app";
import { findLead, loadView } from "../lib/data";
import { readConfig } from "../lib/deps";
import { emptyDataset } from "../lib/empty";
import { enrichLead } from "../lib/enrich";
import type { Session } from "../lib/session";
import { handle as alerts } from "../alerts";
import { handle as briefs } from "../briefs";
import { handle as exportCsv } from "../export";
import { handle as inventory } from "../inventory";
import { handle as enrich, mergeContacts } from "../lead-enrich";
import { handle as leads } from "../leads";
import { handle as radar } from "../radar";
import { handle as runs } from "../runs";
import { handle as session } from "../session";
import { handle as settings } from "../settings";
import { handle as sheet } from "../sheet";
import { handle as summary } from "../summary";
import { headline, kpis } from "../lib/rows";
import { contact, contactIdFor, hotel, lead, smallDataset } from "./builders";
import { PASSCODE, jsonInit, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

beforeEach(() => vi.clearAllMocks());

async function get<T>(visitor: Visitor, handler: ApiHandler, path: string, params?: Record<string, string>) {
  const res = await visitor.call(handler, path, {}, params);
  return { res, body: (await res.json()) as T };
}

async function signedIn(deps = testDeps(), ip = "192.0.2.50") {
  const visitor = new Visitor(deps, ip);
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

describe("with an empty dataset", () => {
  const visitor = () => new Visitor(testDeps({ seed: async () => emptyDataset("2026-12-11T00:00:00.000Z") }));

  it("every read endpoint answers with honest zeros", async () => {
    const v = visitor();
    const s = await get<Summary>(v, summary, "/api/summary");
    expect(s.res.status).toBe(200);
    expect(s.body.kpis.every((k) => k.value === 0)).toBe(true);
    expect(s.body).toMatchObject({ topLeads: [], awaitingApproval: [], alerts: [], lastRun: null });
    expect(s.body.freshness).toEqual({ snapshotDate: "2026-12-11", capturedAt: "2026-12-11T00:00:00.000Z", source: "seed" });
    expect(s.body.headline).toMatch(/^No hotels/);

    expect((await get<LeadsResponse>(v, leads, "/api/leads")).body).toMatchObject({
      leads: [],
      total: 0,
      facets: { zone: {}, segment: {}, tier: {}, status: {} },
    });
    expect((await get<RadarResponse>(v, radar, "/api/radar")).body).toMatchObject({ map: [], radar: { gaps: [] } });
    expect((await get<AlertsResponse>(v, alerts, "/api/alerts")).body).toEqual({ alerts: [] });
    expect((await get<BriefResponse>(v, briefs, "/api/briefs/latest")).body).toEqual({ brief: null });
    expect((await get<RunsResponse>(v, runs, "/api/runs")).body.runs).toEqual([]);
    expect((await get<InventoryStatus>(v, inventory, "/api/inventory")).body).toMatchObject({ mode: "demo", hotels: 0, offers: 0 });
    expect((await v.call(exportCsv, "/api/export.csv?status=all")).status).toBe(200);
    expect((await v.call(leads, "/api/leads/x", {}, { id: "x" })).status).toBe(404);
  });
});

describe("GET /api/summary", () => {
  it("states the headline from the data and links KPIs to the rows behind them", async () => {
    const { body } = await get<Summary>(new Visitor(testDeps()), summary, "/api/summary");
    expect(body.headline).toBe(
      "1 hotel sells a day room on another site and is not on Nappr’s public New York listing; 1 of them is in your priority zones.",
    );
    expect(body.headline).not.toMatch(/^Since the last crawl/);
    expect(body.kpis.map((k) => [k.key, k.value])).toEqual([
      ["net_new", 1],
      ["priority_gaps", 1],
      ["convert_direct", 1],
    ]);
    expect(body.kpis[0]).toMatchObject({
      href: "/leads?segment=net_new",
      label: "hotels not on Nappr’s public listing",
      hint: "Sell a day room on another site and are not on Nappr’s public New York listing",
    });
    expect(body.approvedCount).toBe(0);
    expect(body.topLeads.map((l) => l.id)).toEqual(["aliz", "hilton-midtown"]);
    expect(body.nextRunAt).toBe("2026-12-12T11:00:00.000Z");
    expect(body.dailyPaused).toBe(false);
    expect(body.alerts).toHaveLength(2);
  });

  it("says when the daily crawl is paused, on Today's summary and on Runs' schedule", async () => {
    const deps = testDeps();
    const paused = testDeps({ config: { ...deps.config, dailyCrawlPaused: true } });
    expect((await get<Summary>(new Visitor(paused), summary, "/api/summary")).body.dailyPaused).toBe(true);
    expect((await get<RunsResponse>(new Visitor(paused), runs, "/api/runs")).body.schedule.dailyPaused).toBe(true);
    expect((await get<RunsResponse>(new Visitor(deps), runs, "/api/runs")).body.schedule.dailyPaused).toBe(false);
    expect(readConfig({ DAYBOOK_DAILY_CRAWL: " 0 " }, false).dailyCrawlPaused).toBe(true);
    expect(readConfig({ DAYBOOK_DAILY_CRAWL: "1" }, false).dailyCrawlPaused).toBe(false);
    expect(readConfig({}, false).dailyCrawlPaused).toBe(false);
  });

  it("claims plain \"not on Nappr\" only in private mode", async () => {
    const deps = testDeps({ devPrivateInventory: async () => (await import("./builders")).privateInventory });
    const nappr = await signedIn(deps, "192.0.2.90");
    const { body } = await get<Summary>(nappr, summary, "/api/summary");
    expect(body.session.mode).toBe("private");
    expect(body.headline).toMatch(/is not on Nappr; /);
    expect(body.kpis.find((k) => k.key === "net_new")).toMatchObject({ label: "hotels not on Nappr", hint: "Sell a day room on another site and are not on Nappr" });
  });

  it("serves the crawled dataset from Blobs once there is one", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.dataset, emptyDataset("2026-12-12T11:05:00.000Z"));
    const { body } = await get<Summary>(new Visitor(deps), summary, "/api/summary");
    expect(body.freshness).toMatchObject({ source: "live", snapshotDate: "2026-12-12" });
  });
});

describe("summary text and KPIs", () => {
  const row = (id: string, segment: LeadRow["segment"], score: number, extra: Partial<LeadRow> = {}): LeadRow =>
    ({ id, rank: 100 - score, segment, score, zone: "midtown", deprioritized: false, outreachStatus: "none", platforms: [], ...extra }) as LeadRow;

  it("words the empty and all-covered headlines by mode, as plain counts", () => {
    expect(headline([], "demo")).toMatch(/are not on Nappr’s public New York listing\.$/);
    expect(headline([], "private")).toMatch(/are not on Nappr\.$/);
    expect(headline([row("c", "convert_direct", 50)], "demo")).toBe(
      "Every hotel found that sells a day room is already on Nappr; 1 is on it via an aggregator.",
    );
    expect(kpis([row("a", "net_new", 50, { zone: "queens" }), row("b", "net_new", 40)], "demo").map((k) => k.value)).toEqual([2, 1, 0]);
  });

  it("puts up to three leads to sign, then up to three to convert, each by score", async () => {
    const dataset = smallDataset();
    const base = dataset.snapshot.hotels;
    const make = (i: number, convert: boolean) =>
      lead(
        hotel(`${convert ? "c" : "s"}${i}`, `Hotel ${i}`, "dayuse", convert ? { napprStatus: "via_aggregator" } : {}),
        10 - i,
      );
    // Scores are 80 - rank: ranks 10 - i give score 70 + i, so the highest i scores best.
    dataset.leads = [...[1, 2, 3, 4].map((i) => make(i, false)), ...[1, 2, 3, 4].map((i) => make(i, true))];
    dataset.snapshot.hotels = [...base, ...dataset.leads.map((l) => l.hotel)];
    const { body } = await get<Summary>(new Visitor(testDeps({ seed: async () => dataset })), summary, "/api/summary");
    expect(body.topLeads.map((l) => l.id)).toEqual(["s4", "s3", "s2", "c4", "c3", "c2"]);
  });
});

describe("GET /api/leads", () => {
  it("filters rows and computes facets over the unfiltered set", async () => {
    const { body } = await get<LeadsResponse>(new Visitor(testDeps()), leads, "/api/leads?segment=convert_direct");
    expect(body.leads.map((l) => l.id)).toEqual(["hilton-midtown"]);
    expect(body.total).toBe(2);
    expect(body.facets.segment).toEqual({ net_new: 1, convert_direct: 1 });
    expect(body.facets.status).toEqual({ none: 2 });
  });

  it("maps a lead to a light row", async () => {
    const { body } = await get<LeadsResponse>(new Visitor(testDeps()), leads, "/api/leads?q=aliz&zone=midtown,penn");
    expect(body.leads).toHaveLength(1);
    expect(body.leads[0]).toMatchObject({
      name: "Aliz Hotel Times Square",
      platforms: ["dayuse"],
      slots: [{ platform: "dayuse", start: "10:00", end: "16:00" }],
      contactName: "Jane D.",
      hasEmail: false,
      hasLinkedin: false,
      outreachStatus: "none",
      fromPrice: 120,
    });
  });

  it("shows hotel staff in full only after sign-in", async () => {
    const guestDetail = await get<LeadDetail>(new Visitor(testDeps()), leads, "/api/leads/aliz", { id: "aliz" });
    const guestText = JSON.stringify(guestDetail.body);
    expect(guestText).not.toContain("Jane Doe");
    expect(guestText).not.toContain("Jane%20Doe");
    expect(guestText).not.toContain("Jane+Doe");
    expect(guestText).toContain("Jane D.");
    expect(guestDetail.body.lead.contacts.every((c) => !c.email && !c.linkedinUrl)).toBe(true);

    const deps = testDeps();
    const member = await signedIn(deps);
    const { body } = await get<LeadsResponse>(member, leads, "/api/leads?q=aliz");
    expect(body.leads[0]).toMatchObject({ contactName: "Jane Doe", hasEmail: true, hasLinkedin: true });
  });

  it("returns a lead's detail", async () => {
    const { body } = await get<LeadDetail>(new Visitor(testDeps()), leads, "/api/leads/aliz", { id: "aliz" });
    expect(body).toMatchObject({ lead: { id: "aliz" }, outreach: null, prices: [], slots: null, contactsSearched: true });
  });

  it("shows the overnight rate only on the day sheet, never on the lead detail or the radar", async () => {
    const before = new Visitor(testDeps());
    expect((await get<DaySheetResponse>(before, sheet, "/api/sheet/aliz", { hotelId: "aliz" })).body.sheet.tonight).toBeUndefined();

    const night = { date: "2026-12-11", lowest: 300, lowestSite: "Vio.com", currency: "USD", sites: 8, url: "https://www.google.com/travel/hotels/entity/t", capturedAt: "2026-12-11T15:00:00.000Z" };
    const ds = smallDataset();
    ds.snapshot.hotels = ds.snapshot.hotels.map((h) => (h.id === "aliz" ? { ...h, overnight: night } : h));
    ds.leads = ds.leads.map((l) => (l.id === "aliz" ? { ...l, hotel: { ...l.hotel, overnight: night } } : l));
    const after = new Visitor(testDeps({ seed: async () => ds }));
    const onSheet = (await get<DaySheetResponse>(after, sheet, "/api/sheet/aliz", { hotelId: "aliz" })).body.sheet.tonight;
    expect(onSheet).toMatchObject({ hotelId: "aliz", day: { platform: "dayuse", price: 120 }, overnight: night, ratio: 0.4 });
    const detail = (await get<LeadDetail>(after, leads, "/api/leads/aliz", { id: "aliz" })).body as unknown as Record<string, unknown>;
    expect(detail).not.toHaveProperty("tonight");
    const market = (await get<RadarResponse>(after, radar, "/api/radar")).body as unknown as Record<string, unknown>;
    expect(market).not.toHaveProperty("tonight");
  });
});

describe("POST /api/leads/:id/enrich", () => {
  // Signed in: these check how contacts are stored and merged, which a guest sees only masked.
  it("stores the contacts found and returns the rebuilt lead", async () => {
    const deps = testDeps();
    const visitor = await signedIn(deps);
    const res = await visitor.call(enrich, "/api/leads/hilton-midtown/enrich", { method: "POST" }, { id: "hilton-midtown" });
    const body = (await res.json()) as LeadDetail;
    expect(res.status).toBe(200);
    expect(body.contactsSearched).toBe(true);
    expect(body.lead.contacts.map((c) => c.name)).toEqual(["Sam Rivera"]);
    expect(deps.store.data.has(KEYS.contacts("hilton-midtown"))).toBe(true);
    expect(vi.mocked(lookupContacts)).toHaveBeenCalledTimes(1);
  });

  describe("with an email finder configured", () => {
    const noEmail = { id: "c-found", name: "Sam Rivera", title: "General Manager", role: "gm" as const, emailStatus: "none" as const, confidence: 0.85, sources: [], foundAt: "2026-12-12T00:00:00.000Z" };
    const finder = () => {
      const asked: string[] = [];
      return {
        asked,
        name: "String Enrich",
        find: async (person: { firstName: string; lastName: string }) => {
          asked.push(`${person.firstName} ${person.lastName}`);
          return null;
        },
      };
    };
    const enrichHilton = (v: Visitor) => v.call(enrich, "/api/leads/hilton-midtown/enrich", { method: "POST" }, { id: "hilton-midtown" });

    it("asks it about the people found, for a signed-in session, and records that they were asked", async () => {
      vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [noEmail], answered: 3, asked: 3 });
      const enrichFinder = finder();
      const deps = testDeps({ emailFinder: () => enrichFinder });
      const res = await enrichHilton(await signedIn(deps, "192.0.2.61"));
      expect(res.status).toBe(200);
      expect(enrichFinder.asked).toEqual(["Sam Rivera"]);
      expect(deps.store.data.get(KEYS.contacts("hilton-midtown"))).toMatchObject([{ name: "Sam Rivera", emailCheckedBy: "String Enrich" }]);
    });

    it("never spends a finder lookup for a guest, and a finder failure loses nobody", async () => {
      vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [noEmail], answered: 3, asked: 3 });
      const enrichFinder = finder();
      expect((await enrichHilton(new Visitor(testDeps({ emailFinder: () => enrichFinder })))).status).toBe(200);
      expect(enrichFinder.asked).toEqual([]);

      vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [noEmail], answered: 3, asked: 3 });
      vi.spyOn(console, "error").mockImplementationOnce(() => {});
      const broken = { name: "String Enrich", find: async () => Promise.reject(new Error("boom")) };
      const deps = testDeps({ emailFinder: () => broken });
      const res = await enrichHilton(await signedIn(deps, "192.0.2.62"));
      expect(res.status).toBe(200);
      expect(deps.store.data.get(KEYS.contacts("hilton-midtown"))).toMatchObject([{ name: "Sam Rivera" }]);
    });

    it("keeps the people found when the finder asks nobody or throws something other than an Error", async () => {
      const checked = { ...noEmail, emailCheckedBy: "String Enrich" };
      vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [checked], answered: 3, asked: 3 });
      const enrichFinder = finder();
      const quiet = testDeps({ emailFinder: () => enrichFinder });
      expect((await enrichHilton(await signedIn(quiet, "192.0.2.63"))).status).toBe(200);
      expect(enrichFinder.asked).toEqual([]);
      expect(quiet.store.data.get(KEYS.contacts("hilton-midtown"))).toMatchObject([{ name: "Sam Rivera" }]);

      vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [noEmail], answered: 3, asked: 3 });
      const log = vi.spyOn(console, "error").mockImplementationOnce(() => {});
      const odd = testDeps({ emailFinder: () => ({ name: "String Enrich", find: async () => Promise.reject("quota") }) });
      expect((await enrichHilton(await signedIn(odd, "192.0.2.64"))).status).toBe(200);
      expect(log).toHaveBeenCalledWith("Email finder failed:", "quota");
      expect(odd.store.data.get(KEYS.contacts("hilton-midtown"))).toMatchObject([{ name: "Sam Rivera" }]);
    });
  });

  it("reports each String call to Lucy and logs a lookup read with rules", async () => {
    const deps = testDeps();
    const calls: unknown[] = [];
    const off = vi.fn();
    deps.stringClient = () => ({ hasKey: false, onCall: (listener: (call: unknown) => void) => (listener("a call"), off) }) as never;
    vi.mocked(lookupContacts).mockImplementationOnce(async (_hotel, opts) => {
      opts.onFallback?.("no model");
      return { contacts: [], answered: 3, asked: 3 };
    });
    const warn = vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    const member: Session = { workspace: "nappr", signedIn: true, setCookies: [] };
    const before = await loadView(deps, member);
    await enrichLead(deps, member, before, findLead(before, "hilton-midtown"), { onStringCall: (c) => calls.push(c) });
    expect(calls).toEqual(["a call"]);
    expect(off).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("Contacts for hilton-midtown were read with rules: no model");
  });

  it("404s an unknown lead without spending a search", async () => {
    const res = await new Visitor(testDeps()).call(enrich, "/api/leads/x/enrich", { method: "POST" }, { id: "x" });
    expect(res.status).toBe(404);
    expect(vi.mocked(lookupContacts)).not.toHaveBeenCalled();
  });

  const enrichAliz = async (deps: ReturnType<typeof testDeps>) =>
    (await signedIn(deps)).call(enrich, "/api/leads/aliz/enrich", { method: "POST" }, { id: "aliz" });

  it("answers 503 lookup_unavailable and changes nothing when no search could run", async () => {
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [], answered: 0, asked: 3 });
    const deps = testDeps();
    const res = await enrichAliz(deps);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: "lookup_unavailable", message: expect.stringMatching(/Nothing was changed/) } });
    expect(deps.store.data.has(KEYS.contacts("aliz"))).toBe(false);
    const detail = (await (await (await signedIn(deps)).call(leads, "/api/leads/aliz", {}, { id: "aliz" })).json()) as LeadDetail;
    expect(detail.lead.contacts.map((c) => c.name)).toEqual(["Jane Doe"]);
  });

  it("answers 503 rather than 500 when the lookup itself fails", async () => {
    vi.mocked(lookupContacts).mockRejectedValueOnce(new Error("socket hang up"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const deps = testDeps();
    const res = await enrichAliz(deps);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: "lookup_unavailable" } });
    expect(deps.store.data.has(KEYS.contacts("aliz"))).toBe(false);
  });

  it("logs a lookup that throws something other than an Error", async () => {
    vi.mocked(lookupContacts).mockRejectedValueOnce("quota");
    const log = vi.spyOn(console, "error").mockImplementationOnce(() => {});
    expect((await enrichAliz(testDeps())).status).toBe(503);
    expect(log).toHaveBeenCalledWith("Contact lookup failed:", "quota");
  });

  it("orders a stored contact with an unknown role after every known role", () => {
    const odd = { ...contact, id: "c-odd", role: "concierge", confidence: 1 } as unknown as Contact;
    const other: Contact = { ...contact, id: "c-other", role: "other", confidence: 0.1 };
    expect(mergeContacts([odd, other], []).map((c) => c.id)).toEqual(["c-other", "c-odd"]);
  });

  it("looks up a hotel the crawled dataset has no lead for", async () => {
    const data = smallDataset();
    const deps = testDeps({ seed: async () => ({ ...data, leads: [] }) });
    // A stored lookup elsewhere makes the view rebuild its leads from the hotels.
    await deps.store.set(KEYS.contacts("hilton-midtown"), []);
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [], answered: 3, asked: 3 });
    const res = await enrichAliz(deps);
    expect(res.status).toBe(200);
    expect(deps.store.data.get(KEYS.contacts("aliz"))).toEqual([]);
  });

  it("an empty result never replaces a non-empty list (dataset contacts)", async () => {
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [], answered: 3, asked: 3 });
    const deps = testDeps();
    const res = await enrichAliz(deps);
    expect(res.status).toBe(200);
    expect(((await res.json()) as LeadDetail).lead.contacts.map((c) => c.name)).toEqual(["Jane Doe"]);
    expect(deps.store.data.has(KEYS.contacts("aliz"))).toBe(false);
  });

  it("an empty result never replaces a non-empty list (stored contacts)", async () => {
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [], answered: 2, asked: 3 });
    const deps = testDeps();
    const kept: Contact[] = [{ ...contact, id: "c-kept", name: "Kim Lee" }];
    await deps.store.set(KEYS.contacts("hilton-midtown"), kept);
    const res = await (await signedIn(deps)).call(enrich, "/api/leads/hilton-midtown/enrich", { method: "POST" }, { id: "hilton-midtown" });
    expect(((await res.json()) as LeadDetail).lead.contacts.map((c) => c.name)).toEqual(["Kim Lee"]);
    expect(deps.store.data.get(KEYS.contacts("hilton-midtown"))).toEqual(kept);
  });

  it("records an empty search when nobody was known before", async () => {
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [], answered: 3, asked: 3 });
    const deps = testDeps();
    const res = await (await signedIn(deps)).call(enrich, "/api/leads/hilton-midtown/enrich", { method: "POST" }, { id: "hilton-midtown" });
    expect(((await res.json()) as LeadDetail).contactsSearched).toBe(true);
    expect(deps.store.data.get(KEYS.contacts("hilton-midtown"))).toEqual([]);
  });

  it("a stored empty list does not hide the dataset's contacts", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.contacts("aliz"), []);
    const detail = (await (await (await signedIn(deps)).call(leads, "/api/leads/aliz", {}, { id: "aliz" })).json()) as LeadDetail;
    expect(detail.lead.contacts.map((c) => c.name)).toEqual(["Jane Doe"]);
  });

  it("merges found and known contacts by id, new data winning, capped", async () => {
    const updatedJane: Contact = { ...contact, title: "General Manager & Owner", confidence: 0.95 };
    const others = ["a", "b", "c", "d"].map((x): Contact => ({ ...contact, id: contactIdFor("aliz", `Person ${x}`), name: `Person ${x}`, role: "other", confidence: 0.6 }));
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [updatedJane, ...others.slice(0, 2)], answered: 1, asked: 3 });
    const deps = testDeps();
    await deps.store.set(KEYS.contacts("aliz"), [{ ...contact, title: "Old title" }, ...others.slice(2)]);
    const res = await enrichAliz(deps);
    const stored = deps.store.data.get(KEYS.contacts("aliz")) as Contact[];
    expect(stored).toHaveLength(4);
    expect(stored[0]).toMatchObject({ id: contact.id, title: "General Manager & Owner" });
    expect(stored.filter((c) => c.id === contact.id)).toHaveLength(1);
    expect(((await res.json()) as LeadDetail).lead.contacts).toEqual(stored);
  });
});

describe("GET /api/export.csv", () => {
  it("downloads approved leads as a dated CSV attachment", async () => {
    const res = await new Visitor(testDeps()).call(exportCsv, "/api/export.csv");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="daybook-leads-approved-2026-12-11.csv"');
    expect(vi.mocked(exportLeadsCsv).mock.calls[0][0]).toEqual([]);
  });

  it("exports every lead with status=all and rejects other values", async () => {
    const visitor = new Visitor(testDeps());
    await visitor.call(exportCsv, "/api/export.csv?status=all");
    expect(vi.mocked(exportLeadsCsv).mock.calls[0][0]).toHaveLength(2);
    const bad = await visitor.call(exportCsv, "/api/export.csv?status=sent");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "invalid_status" } });
  });
});

describe("radar, alerts, briefs", () => {
  it("puts every hotel with coordinates on the map", async () => {
    const { body } = await get<RadarResponse>(new Visitor(testDeps()), radar, "/api/radar");
    expect(body.map.map((h) => [h.id, h.napprStatus, h.score])).toEqual([
      ["aliz", "not_on_nappr", 79],
      ["hilton-midtown", "via_aggregator", 78],
    ]);
  });

  it("filters alerts by date and validates since", async () => {
    const visitor = new Visitor(testDeps());
    expect((await get<AlertsResponse>(visitor, alerts, "/api/alerts?since=2026-12-10")).body.alerts).toHaveLength(1);
    expect((await visitor.call(alerts, "/api/alerts?since=yesterday")).status).toBe(400);
  });

  it("names the top leads and tier counts Leads shows now, not the ones the brief was stored with", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.brief("2026-12-07"), {
      weekOf: "2026-12-07",
      generatedAt: "2026-12-07T12:00:00.000Z",
      headline: "A week",
      counts: { newListings: 0, delisted: 0, priceChanges: 0, slotChanges: 0, newDirectSellers: 0, napprLessCompetitive: 0, leadsA: 9, leadsB: 9, gaps: 0 },
      topLeads: [{ hotelId: "gone", name: "Old Top Hotel", score: 99, zone: "midtown", reason: "" }],
      topAlerts: [],
      summary: "Top lead: Old Top Hotel (99, Midtown).",
      generatedBy: "template",
    });
    const visitor = new Visitor(deps);
    const { body: list } = await get<LeadsResponse>(visitor, leads, "/api/leads");
    const brief = (await get<BriefResponse>(visitor, briefs, "/api/briefs/latest")).body.brief!;
    expect(brief.topLeads.map((l) => [l.hotelId, l.score])).toEqual(list.leads.slice(0, 5).map((l) => [l.id, l.score]));
    expect(brief.counts.leadsA).toBe(list.leads.filter((l) => l.tier === "A").length);
    expect(brief.summary).not.toContain("Old Top Hotel");
  });

  it("serves the newest stored brief", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.brief("2026-12-07"), { weekOf: "2026-12-07", generatedAt: "2026-12-07T12:00:00.000Z" });
    expect((await get<BriefResponse>(new Visitor(deps), briefs, "/api/briefs/latest")).body.brief?.weekOf).toBe("2026-12-07");
  });
});

describe("settings", () => {
  it("defaults to Jared and only lets a signed-in session change it", async () => {
    const deps = testDeps();
    const guest = new Visitor(deps);
    expect((await get<Settings>(guest, settings, "/api/settings")).body.sender).toEqual({
      name: "Jared Lerner",
      title: "Founder and ZzZEO",
      company: "Nappr",
    });
    const sender = { name: "Ana Ops", title: "Partnerships", company: "Nappr", email: "ana@nappr.example" };
    expect((await guest.call(settings, "/api/settings", jsonInit("PUT", { sender }))).status).toBe(401);

    const nappr = await signedIn(deps, "192.0.2.60");
    expect((await nappr.call(settings, "/api/settings", jsonInit("PUT", { sender: { ...sender, email: "nope" } }))).status).toBe(400);
    const saved = await nappr.call(settings, "/api/settings", jsonInit("PUT", { sender }));
    expect(await saved.json()).toEqual({ sender });
    expect((await get<Settings>(nappr, settings, "/api/settings")).body.sender.name).toBe("Ana Ops");
  });
});

describe("POST /api/inventory", () => {
  const upload = (hotels: string, rates?: string) => {
    const form = new FormData();
    form.set("hotels", new File([hotels], "nyc_hotels.csv", { type: "text/csv" }));
    if (rates !== undefined) form.set("rates", new File([rates], "nyc_hotel_rates.csv", { type: "text/csv" }));
    return { method: "POST", body: form };
  };

  it("needs the passcode", async () => {
    expect((await new Visitor(testDeps()).call(inventory, "/api/inventory", upload("hotel_id", "x"))).status).toBe(401);
  });

  it("parses, stores and previews the two CSVs", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps, "192.0.2.70");
    const res = await nappr.call(inventory, "/api/inventory", upload("hotel_id,name", "hotel_id,price"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as InventoryStatus;
    expect(body).toMatchObject({ mode: "private", hotels: 1, offers: 1, dateRange: { from: "2026-12-12", to: "2026-12-14" } });
    expect(body.preview).toHaveLength(1);
    expect(deps.store.data.has(KEYS.inventoryPrivate)).toBe(true);
  });

  it("rejects missing files, unreadable CSVs and oversized uploads", async () => {
    const nappr = await signedIn(testDeps(), "192.0.2.71");
    expect((await nappr.call(inventory, "/api/inventory", upload("hotel_id"))).status).toBe(400);
    const bad = await nappr.call(inventory, "/api/inventory", upload("garbage", "garbage"));
    expect(await bad.json()).toMatchObject({ error: { code: "invalid_csv" } });
    const big = await nappr.call(inventory, "/api/inventory", upload("hotel_id", "x".repeat(5 * 1024 * 1024)));
    expect(big.status).toBe(413);
  });
});

describe("freshness.google (#65)", () => {
  it("counts hotels with a Google Hotels row and dates the latest in New York, and is absent without any", async () => {
    const { googleRead } = await import("../lib/data");
    const g = (capturedAt?: string) => ({ sources: [{ label: "Google Hotels", url: "https://example.test", kind: "google" as const, capturedAt }] });
    const none = { sources: [{ label: "Dayuse", url: "https://example.test", kind: "platform" as const }] };
    expect(googleRead([none as never])).toEqual({});
    expect(googleRead([g("2026-12-12T19:43:48.823Z"), g("2026-12-13T02:00:00.000Z"), none as never])).toEqual({ google: { hotels: 2, readOn: "2026-12-12" } });
  });
});
