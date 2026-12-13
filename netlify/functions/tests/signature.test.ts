/** The hour-centred endpoints: clock, hours filter, day sheets and their public links, supplier privacy. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { draftOutreach, KEYS, lookupContacts } from "../../../engine";
import { buildClock } from "../../../engine/clock";
import { buildDaySheet } from "../../../engine/sheet";
import type {
  ClockResponse,
  DaySheetLink,
  DaySheetResponse,
  LeadDetail,
  LeadsResponse,
  PublicDaySheet,
  RadarResponse,
  SessionInfo,
  Summary,
} from "../../../shared/api";
import type { DaySheetShare } from "../../../shared/types";
import type { ApiHandler } from "../lib/app";
import { API_KEYS } from "../lib/keys";
import { handle as clock, mostlyIn } from "../clock";
import { handle as publicSheet } from "../day-sheet-public";
import { handle as draft } from "../lead-draft";
import { GUEST_ENRICH_PER_DAY, handle as enrich } from "../lead-enrich";
import { handle as leads } from "../leads";
import { handle as radar } from "../radar";
import { handle as session } from "../session";
import { handle as settings } from "../settings";
import { handle as sheet } from "../sheet";
import { handle as share } from "../sheet-share";
import { handle as summary } from "../summary";
import { contact, contactIdFor, hotel, lead, NOW, PRIVATE_NAME, privateInventory, smallDataset } from "./builders";
import { SUPPLIERS } from "./supplied";
import { emptyDataset } from "../lib/empty";
import { jsonInit, PASSCODE, testDeps, Visitor } from "./fakes";
import { lucyTools } from "../lib/lucy-tools";
import type { Session } from "../lib/session";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

vi.mock("../../../engine/sheet", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../engine/sheet")>();
  return { ...real, buildDaySheet: vi.fn(real.buildDaySheet) };
});

beforeEach(() => vi.clearAllMocks());

type Deps = ReturnType<typeof testDeps>;

async function get<T>(visitor: Visitor, handler: ApiHandler, path: string, params?: Record<string, string>) {
  const res = await visitor.call(handler, path, {}, params);
  return { res, body: (await res.json()) as T };
}

async function signedIn(deps: Deps, ip = "192.0.2.50") {
  const visitor = new Visitor(deps, ip);
  await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
  return visitor;
}

const privateDeps = (overrides: Parameters<typeof testDeps>[0] = {}) =>
  testDeps({ devPrivateInventory: async () => privateInventory, ...overrides });

const shareAliz = (v: Visitor, body: unknown = {}) =>
  v.call(share, "/api/sheet/aliz/share", jsonInit("POST", body), { hotelId: "aliz" });

describe("GET /api/clock", () => {
  it("builds the clock from the session's view with the usual freshness", async () => {
    const { res, body } = await get<ClockResponse>(new Visitor(testDeps()), clock, "/api/clock");
    expect(res.status).toBe(200);
    expect(body.freshness).toMatchObject({ snapshotDate: "2026-12-11", source: "seed" });
    expect(body.clock.inventoryMode).toBe("demo");
    const tenAm = body.clock.all.cells.find((c) => c.hour === 10);
    expect(tenAm).toMatchObject({ market: 2, nappr: 0, open: 2 });
  });

  it("uses the private view for a signed-in private session", async () => {
    const nappr = await signedIn(privateDeps());
    const { body } = await get<ClockResponse>(nappr, clock, "/api/clock");
    expect(body.clock.inventoryMode).toBe("private");
  });
});

describe("hours on rows and the hours filter", () => {
  it("puts hours on every lead row and map hotel", async () => {
    const v = new Visitor(testDeps());
    const rows = (await get<LeadsResponse>(v, leads, "/api/leads")).body.leads;
    const tenToFour = 0b111111 << 10;
    expect(rows.map((r) => r.hours)).toEqual([
      { market: tenToFour, nappr: 0 },
      { market: tenToFour, nappr: 0 },
    ]);
    const map = (await get<RadarResponse>(v, radar, "/api/radar")).body.map;
    expect(map.every((h) => h.hours?.market === tenToFour)).toBe(true);
  });

  it("keeps hotels that would fill the stretch and combines with the other filters", async () => {
    const v = new Visitor(testDeps());
    const ids = async (query: string) =>
      (await get<LeadsResponse>(v, leads, `/api/leads?${query}`)).body.leads.map((l) => l.id);
    expect(await ids("hours=10-12")).toEqual(["aliz", "hilton-midtown"]);
    expect(await ids("hours=15-16")).toEqual(["aliz", "hilton-midtown"]);
    expect(await ids("hours=16-18")).toEqual([]);
    expect(await ids("hours=18-22")).toEqual([]);
    expect(await ids("hours=10-12&segment=net_new")).toEqual(["aliz"]);
    const { body } = await get<LeadsResponse>(v, leads, "/api/leads?hours=18-22");
    expect(body.total).toBe(2);
  });

  it("answers 400 bad_hours for anything unparseable", async () => {
    const v = new Visitor(testDeps());
    for (const value of ["", "18", "22-18", "18-18", "6pm-10pm", "18-25", "-1-4", "18-22-23"]) {
      const res = await v.call(leads, `/api/leads?hours=${encodeURIComponent(value)}`);
      expect(res.status, value).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "bad_hours" } });
    }
  });
});

describe("GET /api/sheet/:hotelId", () => {
  it("previews a public hotel's sheet for anyone, without a share and without sharing rights", async () => {
    const { res, body } = await get<DaySheetResponse>(new Visitor(testDeps()), sheet, "/api/sheet/aliz", { hotelId: "aliz" });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ sheet: { hotelId: "aliz", name: "Aliz Hotel Times Square" }, share: null, canShare: false });
  });

  it("is built from the public dataset even in a private-mode session", async () => {
    const deps = privateDeps();
    const nappr = await signedIn(deps);
    expect((await get<SessionInfo>(nappr, session, "/api/session")).body.mode).toBe("private");
    const { res, body } = await get<DaySheetResponse>(nappr, sheet, "/api/sheet/aliz", { hotelId: "aliz" });
    expect(res.status).toBe(200);
    expect(body.canShare).toBe(true);
    const [hotel, hotels, opts] = vi.mocked(buildDaySheet).mock.calls[0];
    const publicData = smallDataset().snapshot;
    expect(hotel.id).toBe("aliz");
    expect(hotels.map((h) => h.id)).toEqual(publicData.hotels.map((h) => h.id));
    expect(opts?.listings).toEqual(publicData.listings);
    expect(JSON.stringify(body)).not.toContain(PRIVATE_NAME);

    // A hotel that exists only in the private inventory has no public sheet.
    const priv = await nappr.call(sheet, "/api/sheet/inv-999001", {}, { hotelId: "inv-999001" });
    expect(priv.status).toBe(404);
    expect(await priv.json()).toMatchObject({
      error: { code: "no_public_listing", message: "This hotel has no public listings to build a day sheet from." },
    });
  });

  it("404s an unknown hotel", async () => {
    const res = await new Visitor(testDeps()).call(sheet, "/api/sheet/nope", {}, { hotelId: "nope" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "no_public_listing" } });
  });
});

describe("sharing a day sheet", () => {
  it("needs the passcode", async () => {
    const deps = testDeps();
    const guest = new Visitor(deps);
    expect((await shareAliz(guest)).status).toBe(401);
    expect((await guest.call(share, "/api/sheet/aliz/share", { method: "DELETE" }, { hotelId: "aliz" })).status).toBe(401);
    expect([...deps.store.data.keys()].some((k) => k.startsWith("sheet"))).toBe(false);
  });

  it("mints a frozen share with the saved sender and returns an absolute link", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    const sender = { name: "Ana Ops", title: "Partnerships", company: "Nappr", email: "ana@nappr.example", phone: "+1 555" };
    await nappr.call(settings, "/api/settings", jsonInit("PUT", { sender }));

    const res = await shareAliz(nappr, { note: "  Hi Maria, the page I mentioned.  " });
    expect(res.status).toBe(200);
    const link = (await res.json()) as DaySheetLink;
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(link.url).toBe(`http://localhost/d/${link.token}`);
    expect(link.createdAt).toBe("2026-12-11T15:00:00.000Z");

    const stored = deps.store.data.get(API_KEYS.sheet(link.token)) as DaySheetShare;
    expect(stored).toMatchObject({ token: link.token, hotelId: "aliz", sender, note: "Hi Maria, the page I mentioned." });
    expect(stored.sheet.hotelId).toBe("aliz");
    expect(deps.store.data.get(API_KEYS.sheetLink("aliz"))).toEqual({ token: link.token, createdAt: link.createdAt });

    // The signed-in preview reports the link; a guest never sees the token.
    expect((await get<DaySheetResponse>(nappr, sheet, "/api/sheet/aliz", { hotelId: "aliz" })).body.share).toEqual(link);
    const guest = await new Visitor(deps).call(sheet, "/api/sheet/aliz", {}, { hotelId: "aliz" });
    const guestText = await guest.text();
    expect(JSON.parse(guestText)).toMatchObject({ share: null, canShare: false, replies: [] });
    expect(guestText).not.toContain(link.token);
  });

  it("never puts the share link in a guest's draft", async () => {
    const deps = testDeps();
    const link = (await (await shareAliz(await signedIn(deps))).json()) as DaySheetLink;
    const text = await (await new Visitor(deps).call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), { id: "aliz" })).text();
    const opts = vi.mocked(draftOutreach).mock.calls[0][3] as { sheet?: unknown; sheetUrl?: string };
    expect(opts.sheet).toBeDefined();
    expect(opts.sheetUrl).toBeUndefined();
    expect(text).not.toContain("/d/");
    expect(JSON.stringify(opts)).not.toContain(link.token);
  });

  it("uses the default sender when none is saved, and validates the body", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    expect((await shareAliz(nappr, { note: "x".repeat(601) })).status).toBe(400);
    expect((await shareAliz(nappr, { note: "ok", extra: 1 })).status).toBe(400);
    expect((await nappr.call(share, "/api/sheet/nope/share", jsonInit("POST", {}), { hotelId: "nope" })).status).toBe(404);
    const link = (await (await shareAliz(nappr, { note: "   " })).json()) as DaySheetLink;
    const stored = deps.store.data.get(API_KEYS.sheet(link.token)) as DaySheetShare;
    expect(stored.sender).toEqual({ name: "Jared Lerner", title: "Founder and ZzZEO", company: "Nappr" });
    expect(stored.note).toBeUndefined();
  });

  it("a replaced token and a revoked token both 404", async () => {
    const deps = testDeps();
    const nappr = await signedIn(deps);
    const first = (await (await shareAliz(nappr)).json()) as DaySheetLink;
    const second = (await (await shareAliz(nappr)).json()) as DaySheetLink;
    expect(second.token).not.toBe(first.token);
    expect(deps.store.data.has(API_KEYS.sheet(first.token))).toBe(false);

    const reader = new Visitor(deps, "198.51.100.1");
    const open = (token: string) => reader.call(publicSheet, `/api/d/${token}`, {}, { token });
    expect((await open(first.token)).status).toBe(404);
    expect((await open(second.token)).status).toBe(200);

    const revoked = await nappr.call(share, "/api/sheet/aliz/share", { method: "DELETE" }, { hotelId: "aliz" });
    expect(revoked.status).toBe(204);
    const gone = await open(second.token);
    expect(gone.status).toBe(404);
    expect(await gone.json()).toMatchObject({ error: { code: "not_found" } });
    expect(deps.store.data.has(API_KEYS.sheetLink("aliz"))).toBe(false);
    expect(deps.store.data.has(API_KEYS.sheet(second.token))).toBe(false);
  });
});

describe("GET /api/d/:token", () => {
  async function shared(deps: Deps) {
    const nappr = await signedIn(deps);
    const sender = { name: "Ana Ops", title: "Partnerships", company: "Nappr", email: "ana@nappr.example", phone: "+1 555", signatureNote: "x" };
    await nappr.call(settings, "/api/settings", jsonInit("PUT", { sender }));
    return (await (await shareAliz(nappr, { note: "Hello" })).json()) as DaySheetLink;
  }

  it("serves the frozen sheet with a limited sender, noindex and no caching", async () => {
    const deps = testDeps();
    const link = await shared(deps);
    const res = await new Visitor(deps, "198.51.100.2").call(publicSheet, `/api/d/${link.token}`, {}, { token: link.token });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = (await res.json()) as PublicDaySheet;
    expect(body.sender).toEqual({ name: "Ana Ops", title: "Partnerships", company: "Nappr", email: "ana@nappr.example" });
    expect(body).toMatchObject({ note: "Hello", createdAt: link.createdAt, sheet: { hotelId: "aliz" } });
  });

  it("neither reads nor sets a cookie, for a new visitor or a signed-in one", async () => {
    const deps = testDeps();
    const link = await shared(deps);
    const fresh = await new Visitor(deps, "198.51.100.3").call(publicSheet, `/api/d/${link.token}`, {}, { token: link.token });
    expect(fresh.status).toBe(200);
    expect(fresh.headers.getSetCookie()).toEqual([]);

    const nappr = await signedIn(deps, "198.51.100.4");
    const withCookie = await nappr.call(publicSheet, `/api/d/${link.token}`, {}, { token: link.token });
    expect(withCookie.headers.getSetCookie()).toEqual([]);
    const missing = await new Visitor(deps).call(publicSheet, "/api/d/short", {}, { token: "short" });
    expect(missing.headers.getSetCookie()).toEqual([]);
  });

  it("404s malformed and unknown tokens without touching the store for malformed ones", async () => {
    const deps = testDeps();
    const v = new Visitor(deps);
    for (const token of ["short", "a".repeat(65), "../../settings/nappr-xxxxxxxxxxxxxxxx", "x".repeat(32)]) {
      const res = await v.call(publicSheet, `/api/d/${encodeURIComponent(token)}`, {}, { token });
      expect(res.status, token).toBe(404);
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
    expect(deps.store.reads.filter((k) => k.startsWith("sheets/"))).toEqual([`sheets/${"x".repeat(32)}`]);
  });
});

describe.each(SUPPLIERS)("supplier visibility, %s as the supplier", (supplier) => {
  const supplied = () => testDeps({ seed: async () => smallDataset(supplier) });

  it("hides napprVia from guests in demo mode and says so in the session", async () => {
    const v = new Visitor(supplied());
    expect((await get<SessionInfo>(v, session, "/api/session")).body.showSuppliers).toBe(false);
    const rows = (await get<LeadsResponse>(v, leads, "/api/leads")).body.leads;
    expect(rows.find((r) => r.id === "hilton-midtown")).not.toHaveProperty("napprVia");
    const detail = (await get<LeadDetail>(v, leads, "/api/leads/hilton-midtown", { id: "hilton-midtown" })).body;
    expect(detail.lead.hotel).not.toHaveProperty("napprVia");
    expect(detail.lead.hotel.napprStatus).toBe("via_aggregator");
    const s = (await get<Summary>(v, summary, "/api/summary")).body;
    expect(s.session.showSuppliers).toBe(false);
    expect(JSON.stringify(s)).not.toContain("napprVia");
    expect((await get<RadarResponse>(v, radar, "/api/radar")).body.supplierTrace).toBeUndefined();
  });

  it("shows suppliers when the deployment allows it publicly", async () => {
    const deps = supplied();
    deps.config.publicSuppliers = true;
    const v = new Visitor(deps);
    expect((await get<SessionInfo>(v, session, "/api/session")).body.showSuppliers).toBe(true);
    const rows = (await get<LeadsResponse>(v, leads, "/api/leads")).body.leads;
    expect(rows.find((r) => r.id === "hilton-midtown")?.napprVia).toBe(supplier);
    const trace = (await get<RadarResponse>(v, radar, "/api/radar")).body.supplierTrace;
    expect(trace).toMatchObject({ share: [{ supplier, hotels: 1, pct: 100 }], rows: [], comparable: 0, dearer: 0 });
  });

  it("shows suppliers in private mode only, not merely when signed in", async () => {
    const plain = await signedIn(testDeps());
    expect((await get<SessionInfo>(plain, session, "/api/session")).body).toMatchObject({ mode: "demo", showSuppliers: false });
    const nappr = await signedIn(privateDeps());
    expect((await get<SessionInfo>(nappr, session, "/api/session")).body).toMatchObject({ mode: "private", showSuppliers: true });
    expect((await get<RadarResponse>(nappr, radar, "/api/radar")).body.supplierTrace).toBeDefined();
  });

  it("reads DAYBOOK_PUBLIC_SUPPLIERS through the config layer", async () => {
    const { readConfig } = await import("../lib/deps");
    expect(readConfig({ DAYBOOK_PUBLIC_SUPPLIERS: "1" }, false).publicSuppliers).toBe(true);
    expect(readConfig({ DAYBOOK_PUBLIC_SUPPLIERS: "true" }, false).publicSuppliers).toBe(false);
    expect(readConfig({}, false).publicSuppliers).toBe(false);
  });

  it("Today shows exactly three counts, none of them a price count", async () => {
    const { body } = await get<Summary>(new Visitor(testDeps()), summary, "/api/summary");
    expect(body.kpis.map((k) => k.key)).toEqual(["net_new", "priority_gaps", "convert_direct"]);
  });
});

describe("guest cap on decision-maker lookups", () => {
  const key = API_KEYS.enrichUsage("2026-12-11");
  const enrichAliz = (v: Visitor) => v.call(enrich, "/api/leads/aliz/enrich", { method: "POST" }, { id: "aliz" });

  it("counts each guest lookup when it starts", async () => {
    const deps = testDeps();
    expect((await enrichAliz(new Visitor(deps))).status).toBe(200);
    expect((await enrichAliz(new Visitor(deps, "198.51.100.9"))).status).toBe(200);
    expect(deps.store.data.get(key)).toEqual({ count: 2 });
  });

  it("shows a guest's lookup to that guest only and stores nothing for everyone", async () => {
    const deps = testDeps();
    vi.mocked(lookupContacts).mockResolvedValueOnce({
      contacts: [{ ...contact, id: contactIdFor("hilton-midtown", "Morgan Placeholder"), name: "Morgan Placeholder", role: "owner", sources: [] }],
      answered: 3,
      asked: 3,
    });
    const guest = new Visitor(deps);
    const res = await guest.call(enrich, "/api/leads/hilton-midtown/enrich", { method: "POST" }, { id: "hilton-midtown" });
    const body = (await res.json()) as LeadDetail;
    expect(res.status).toBe(200);
    expect(body.contactsSearched).toBe(true);
    expect(body.lead.contacts.map((c) => c.name)).toEqual(["Morgan P."]);
    expect(deps.store.data.has(KEYS.contacts("hilton-midtown"))).toBe(false);
    const detail = async (v: Visitor) => (await (await v.call(leads, "/api/leads/hilton-midtown", {}, { id: "hilton-midtown" })).json()) as LeadDetail;
    // The same guest keeps the lookup after a reload (Lucy's next step reads it the same way); nobody else sees it.
    expect((await detail(guest)).lead.contacts.map((c) => c.name)).toEqual(["Morgan P."]);
    expect((await detail(new Visitor(deps))).lead.contacts).toEqual([]);
    expect((await detail(await signedIn(deps))).lead.contacts).toEqual([]);
  });

  it("gives a guest's Lucy lookup the masked name only", async () => {
    const deps = testDeps();
    vi.mocked(lookupContacts).mockResolvedValueOnce({
      contacts: [{ ...contact, id: contactIdFor("hilton-midtown", "Morgan Placeholder"), name: "Morgan Placeholder", role: "owner", sources: [] }],
      answered: 3,
      asked: 3,
    });
    const guest: Session = { workspace: "g-lucy", signedIn: false, setCookies: [] };
    const out = await lucyTools(deps, guest, null).lookupDecisionMakers("hilton-midtown", () => {});
    expect(out).toMatchObject({ ok: true, found: 1, top: { name: "Morgan P." } });
    expect(JSON.stringify(out)).not.toContain("Placeholder");
  });

  it("refuses guests once the day's lookups are used up, without spending a search", async () => {
    const deps = testDeps();
    await deps.store.set(key, { count: GUEST_ENRICH_PER_DAY });
    const res = await enrichAliz(new Visitor(deps));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: {
        code: "guest_limit",
        message: "Today’s public lookups are used up. Sign in under Settings, or try again tomorrow.",
      },
    });
    expect(vi.mocked(lookupContacts)).not.toHaveBeenCalled();
    expect(deps.store.data.get(key)).toEqual({ count: GUEST_ENRICH_PER_DAY });
  });

  it("does not limit or count signed-in sessions, and starts afresh the next UTC day", async () => {
    const deps = testDeps();
    await deps.store.set(key, { count: GUEST_ENRICH_PER_DAY });
    expect((await enrichAliz(await signedIn(deps))).status).toBe(200);
    expect(deps.store.data.get(key)).toEqual({ count: GUEST_ENRICH_PER_DAY });

    deps.now = () => new Date("2026-12-12T00:00:01.000Z");
    expect((await enrichAliz(new Visitor(deps))).status).toBe(200);
    expect(deps.store.data.get(API_KEYS.enrichUsage("2026-12-12"))).toEqual({ count: 1 });
  });

  it("does not count a lookup for an unknown lead", async () => {
    const deps = testDeps();
    expect((await new Visitor(deps).call(enrich, "/api/leads/x/enrich", { method: "POST" }, { id: "x" })).status).toBe(404);
    expect(deps.store.data.has(key)).toBe(false);
  });
});

describe("drafts carry the hotel's public day sheet", () => {
  const draftAliz = async (v: Visitor) => (await v.call(draft, "/api/leads/aliz/draft", jsonInit("POST", {}), { id: "aliz" })).text();

  it("passes the public sheet even in a private-mode session, and never the share link, even once there is one", async () => {
    const deps = privateDeps();
    const nappr = await signedIn(deps);
    await draftAliz(nappr);
    const opts = vi.mocked(draftOutreach).mock.calls[0][3] as { sheet?: { hotelId: string }; sheetUrl?: string };
    expect(opts.sheet?.hotelId).toBe("aliz");
    expect(opts.sheetUrl).toBeUndefined();
    const [, hotels] = vi.mocked(buildDaySheet).mock.calls[0];
    expect(hotels.map((h) => h.id)).toEqual(smallDataset().snapshot.hotels.map((h) => h.id));

    expect((await shareAliz(nappr)).status).toBe(200);
    await draftAliz(nappr);
    expect((vi.mocked(draftOutreach).mock.calls[1][3] as { sheetUrl?: string }).sheetUrl).toBeUndefined();
  });

  it("writes no draft for a hotel with no public listing: everything Daybook knows of it is private", async () => {
    const deps = privateDeps();
    const nappr = await signedIn(deps);
    const res = await nappr.call(draft, "/api/leads/inv-999001/draft", jsonInit("POST", {}), { id: "inv-999001" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_public");
    expect(draftOutreach).not.toHaveBeenCalled();
  });

  it("drafts for guests from a lead without its supplier", async () => {
    await (await new Visitor(testDeps()).call(draft, "/api/leads/hilton-midtown/draft", jsonInit("POST", {}), { id: "hilton-midtown" })).text();
    expect(vi.mocked(draftOutreach).mock.calls[0][0].hotel).not.toHaveProperty("napprVia");
  });
});

describe("consistency", () => {
  it("brushes the clock from the same hotels as its cells, and rejects bad hours", async () => {
    const v = new Visitor(testDeps());
    const { body } = await get<ClockResponse>(v, clock, "/api/clock?hours=10-12");
    expect(body.brush).toEqual({ fromHour: 10, toHour: 12, market: 2, nappr: 0, wouldFill: 2 });
    for (const hour of [6, 10, 15, 16]) {
      const one = (await get<ClockResponse>(v, clock, `/api/clock?hours=${hour}-${hour + 1}`)).body;
      const cell = one.clock.all.cells.find((c) => c.hour === hour)!;
      expect([one.brush?.market, one.brush?.nappr], String(hour)).toEqual([cell.market, cell.nappr]);
    }
    const bad = await v.call(clock, "/api/clock?hours=evening");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "bad_hours" } });
  });

  it("without hours, counts the first finding's stretch exactly as ?hours= would, and nothing else", async () => {
    // 20 hotels Nappr sells at noon (its best hour), 30 it does not sell from 6pm to 10pm: one finding, 6pm to 10pm.
    const dataset = smallDataset();
    const window = (start: string, end: string) => [{ start, end, durationMin: 0 }];
    for (let i = 0; i < 20; i++) {
      const h = hotel(`noon${i}`, `Noon ${i}`, "nappr", { napprStatus: "direct" });
      h.presence[0].slots = window("12:00", "14:00");
      dataset.snapshot.hotels.push(h);
    }
    for (let i = 0; i < 30; i++) {
      const h = hotel(`eve${i}`, `Evening ${i}`, "dayuse");
      h.presence[0].slots = window("18:00", "22:00");
      dataset.snapshot.hotels.push(h);
    }
    const v = new Visitor(testDeps({ seed: async () => dataset }));
    const { body } = await get<ClockResponse>(v, clock, "/api/clock");
    const first = body.clock.findings[0];
    expect(first).toBeDefined();
    const ranged = (await get<ClockResponse>(v, clock, `/api/clock?hours=${first.fromHour}-${first.toHour}`)).body;
    expect(body.brush).toEqual(ranged.brush);
    expect(body.brush).toMatchObject({ fromHour: first.fromHour, toHour: first.toHour });
    expect(Object.keys(body).sort()).toEqual(["brush", "clock", "freshness"]);
    expect(Object.keys(body.brush!).sort()).toEqual(["fromHour", "market", "nappr", "toHour", "wouldFill"]);
  });

  it("without hours or findings, sends no brush", async () => {
    const v = new Visitor(testDeps({ seed: async () => emptyDataset("2026-12-11T00:00:00.000Z") }));
    const { body } = await get<ClockResponse>(v, clock, "/api/clock");
    expect(body.clock.findings).toEqual([]);
    expect(body).not.toHaveProperty("brush");
  });

  it("passes the engine's clock through untouched, adding only each finding's count", async () => {
    const { body } = await get<ClockResponse>(new Visitor(testDeps()), clock, "/api/clock");
    const data = smallDataset();
    const withoutCounts = { ...body.clock, findings: body.clock.findings.map(({ wouldFill: _, mostlyIn: __, ...f }) => f) };
    expect(withoutCounts).toEqual(JSON.parse(JSON.stringify(buildClock(data.snapshot.hotels, "demo", data.radar.generatedAt))));
  });

  it("gives every finding the count Leads shows for its stretch and zone", async () => {
    // Midtown: 20 hotels Nappr sells at noon, 30 it does not sell from 6pm to 10pm. Penn: 8 more evening hotels, so a
    // city finding and a Midtown finding for the same hours count different hotels.
    const dataset = smallDataset();
    const window = (start: string, end: string) => [{ start, end, durationMin: 0 }];
    const penn = { id: "penn", label: "Penn Station", priority: true, basis: "coordinates", anchors: [] } as const;
    for (let i = 0; i < 20; i++) {
      const h = hotel(`noon${i}`, `Noon ${i}`, "nappr", { napprStatus: "direct" });
      h.presence[0].slots = window("12:00", "14:00");
      dataset.snapshot.hotels.push(h);
    }
    for (let i = 0; i < 30; i++) {
      const h = hotel(`eve${i}`, `Evening ${i}`, "dayuse");
      h.presence[0].slots = window("18:00", "22:00");
      dataset.snapshot.hotels.push(h);
    }
    for (let i = 0; i < 8; i++) {
      const h = hotel(`penn${i}`, `Penn ${i}`, "dayuse", { zone: { ...penn, anchors: [] } });
      h.presence[0].slots = window("17:00", "22:00");
      dataset.snapshot.hotels.push(h);
    }
    // Leads are every hotel but those Nappr sells direct (as buildLeads makes them).
    dataset.leads = dataset.snapshot.hotels
      .filter((h) => h.napprStatus !== "direct")
      .map((h, i) => dataset.leads.find((l) => l.id === h.id) ?? lead(h, i + 1));
    const v = new Visitor(testDeps({ seed: async () => dataset }));
    const { body } = await get<ClockResponse>(v, clock, "/api/clock");
    expect(body.clock.findings.length).toBeGreaterThan(0);
    expect(new Set(body.clock.findings.map((f) => f.zone)).size).toBeGreaterThan(1);
    for (const f of body.clock.findings) {
      const zone = f.zone === "all" ? "" : `&zone=${f.zone}`;
      const listed = (await get<LeadsResponse>(v, leads, `/api/leads?hours=${f.fromHour}-${f.toHour}${zone}`)).body.leads;
      expect(f.wouldFill, `${f.zone} ${f.fromHour}-${f.toHour}`).toBe(listed.length);
      expect(f.wouldFill).toBeGreaterThan(0);
      // The finding's own numbers are its one hour's, as the clock's row shows them; its link opens the stretch around it.
      const row = f.zone === "all" ? body.clock.all : body.clock.zones.find((r) => r.zone === f.zone)!;
      const cell = row.cells.find((c) => c.hour === f.hour)!;
      expect([f.market, f.nappr], `${f.zone} at ${f.hour}`).toEqual([cell.market, cell.nappr]);
      expect(f.fromHour <= f.hour && f.hour < f.toHour).toBe(true);
      // Only a citywide finding says where its hotels are, and each zone's count is what Leads lists for that zone.
      if (f.zone !== "all") expect(f.mostlyIn).toBeUndefined();
      for (const z of f.mostlyIn ?? []) {
        const inZone = (await get<LeadsResponse>(v, leads, `/api/leads?hours=${f.fromHour}-${f.toHour}&zone=${z.zone}`)).body.leads;
        expect(z.hotels).toBe(inZone.length);
      }
    }
    const city = body.clock.findings.find((f) => f.zone === "all" && f.fromHour === 18 && f.toHour === 22);
    // At 6pm 38 hotels sell and Nappr sells none; the link opens 6pm to 10pm.
    expect(city).toMatchObject({ hour: 18, market: 38, nappr: 0, wouldFill: 38 });
    // 30 Midtown hotels of the 38 that would fill 6pm to 10pm: Midtown alone holds most of them.
    expect(city?.mostlyIn).toEqual([{ zone: "midtown", label: "Midtown", hotels: 30 }]);
  });

  it("names the fewest zones holding most of a citywide stretch's hotels, at most three, or none when they are spread out", () => {
    const evening = { fromHour: 18, toHour: 22 };
    const hours = (zone: string, n: number) =>
      Array.from({ length: n }, () => ({ zone: zone as never, market: 0b1111 << 18, nappr: 0 }) as never);
    const some = (spec: Record<string, number>) => Object.entries(spec).flatMap(([z, n]) => hours(z, n));
    expect(mostlyIn(some({ midtown: 6, penn: 3, jfk: 1 }), evening)?.map((z) => z.zone)).toEqual(["midtown"]);
    expect(mostlyIn(some({ midtown: 4, penn: 3, jfk: 3 }), evening)?.map((z) => z.zone)).toEqual(["midtown", "penn"]);
    expect(mostlyIn(some({ midtown: 2, penn: 2, jfk: 2, lga: 2, brooklyn: 2, queens: 2, bronx: 2 }), evening)).toBeUndefined();
    expect(mostlyIn(some({}), evening)).toBeUndefined();
  });

  it("puts every window a site lists on the row, not only the widest", async () => {
    const dataset = smallDataset();
    const aliz = dataset.snapshot.hotels[0];
    aliz.presence[0].slots = [
      { start: "14:00", end: "21:00", durationMin: 420 },
      { start: "08:00", end: "17:00", durationMin: 540 },
      { start: "14:00", end: "21:00", durationMin: 420 },
    ];
    dataset.leads[0] = { ...dataset.leads[0], hotel: aliz };
    const { body } = await get<LeadsResponse>(new Visitor(testDeps({ seed: async () => dataset })), leads, "/api/leads?q=aliz");
    expect(body.leads[0].slots).toEqual([
      { platform: "dayuse", start: "08:00", end: "17:00" },
      { platform: "dayuse", start: "14:00", end: "21:00" },
    ]);
  });

  it("takes every score on the radar from the lead", async () => {
    const dataset = smallDataset();
    dataset.radar.gaps = [{ hotelId: "aliz", name: "Aliz", zone: "midtown", platforms: ["dayuse"], leadScore: 12 }];
    const { body } = await get<RadarResponse>(new Visitor(testDeps({ seed: async () => dataset })), radar, "/api/radar");
    const leadScore = dataset.leads.find((l) => l.id === "aliz")!.score.total;
    expect(body.radar.gaps[0].leadScore).toBe(leadScore);
    expect(body.map.find((h) => h.id === "aliz")?.score).toBe(leadScore);
  });

  it("serves an older frozen share (no checked status) and new fields untouched", async () => {
    const deps = testDeps();
    const token = "a".repeat(32);
    const old = {
      token,
      hotelId: "aliz",
      createdAt: NOW.toISOString(),
      sender: { name: "Jared Lerner", title: "Founder", company: "Nappr" },
      sheet: {
        hotelId: "aliz",
        name: "Aliz Hotel Times Square",
        zoneLabel: "Midtown",
        capturedOn: "2026-12-11",
        rows: [{ platform: "dayuse", url: "https://example.test", slots: [], capturedAt: NOW.toISOString(), via: "saved" }],
        soldHours: 0,
        unsoldHours: 0,
        unsoldRanges: [],
        neighbours: [],
        facts: ["A fact."],
        checked: [
          { platform: "dayuse", label: "Dayuse", listed: true },
          { platform: "byhours", label: "BYHOURS", listed: false, status: "not_read", readOn: "2026-12-10" },
        ],
      },
    } as unknown as DaySheetShare;
    await deps.store.set(API_KEYS.sheet(token), old);
    const res = await new Visitor(deps).call(publicSheet, `/api/d/${token}`, {}, { token });
    expect(res.status).toBe(200);
    expect(((await res.json()) as PublicDaySheet).sheet).toEqual(old.sheet);
  });
});

describe("which sites the crawl read", () => {
  const withSources = () => {
    const dataset = smallDataset();
    dataset.snapshot.sources = {
      dayuse: { readOn: "2026-12-11", ok: true, via: "fetch" },
      byhours: { readOn: "2026-12-10", ok: false, via: "saved" },
    };
    return dataset;
  };

  it("builds the sheet with the snapshot's sources, in any session", async () => {
    const dataset = withSources();
    const deps = privateDeps({ seed: async () => dataset });
    for (const visitor of [new Visitor(deps), await signedIn(deps)]) {
      vi.mocked(buildDaySheet).mockClear();
      expect((await visitor.call(sheet, "/api/sheet/aliz", {}, { hotelId: "aliz" })).status).toBe(200);
      expect(vi.mocked(buildDaySheet).mock.calls[0][2]).toMatchObject({ sources: dataset.snapshot.sources });
    }
  });

  it("states them with the freshness of every read endpoint", async () => {
    const dataset = withSources();
    const v = new Visitor(testDeps({ seed: async () => dataset }));
    for (const [handler, path] of [[leads, "/api/leads"], [summary, "/api/summary"], [radar, "/api/radar"], [clock, "/api/clock"]] as const) {
      const { body } = await get<{ freshness: { sources?: unknown } }>(v, handler, path);
      expect(body.freshness.sources, path).toEqual(dataset.snapshot.sources);
    }
  });

  it("serves a share frozen before sources existed exactly as it was stored", async () => {
    const deps = testDeps({ seed: async () => withSources() });
    const nappr = await signedIn(deps);
    const link = (await (await shareAliz(nappr)).json()) as DaySheetLink;
    const stored = deps.store.data.get(API_KEYS.sheet(link.token)) as DaySheetShare;
    // Rewrite it as an old share: no per-site status or read date.
    const old = { ...stored, sheet: { ...stored.sheet, checked: stored.sheet.checked.map(({ platform, label, listed }) => ({ platform, label, listed })) } };
    deps.store.data.set(API_KEYS.sheet(link.token), old);
    const body = (await (await new Visitor(deps).call(publicSheet, `/api/d/${link.token}`, {}, { token: link.token })).json()) as PublicDaySheet;
    expect(body.sheet).toEqual(old.sheet);
  });
});
