/**
 * Supplier privacy and the supplier trace, against the REAL engine and the real seed (no engine mock here): whatever
 * the score texts say, a demo-mode response must not state which platform Nappr gets a hotel through. The bundled seed
 * names no supplier, so each check gives it one (`withSupplier`) for every room platform in turn.
 */
import { describe, expect, it } from "vitest";
import type { DaySheetResponse, LeadDetail, LeadsResponse, PublicDaySheet, RadarResponse, Summary } from "../../../shared/api";
import { PLATFORMS, ROOM_PLATFORMS } from "../../../shared/constants";
import type { Alert, Brief, CompetitorId, DaySheetShare, Hotel, PriceComparison } from "../../../shared/types";
import { handle as alerts } from "../alerts";
import { handle as briefs } from "../briefs";
import { handle as publicSheetPage } from "../day-sheet-public";
import { handle as exportCsv } from "../export";
import { handle as leads } from "../leads";
import { handle as radar } from "../radar";
import { handle as sheet } from "../sheet";
import { handle as summary } from "../summary";
import { API_KEYS } from "../lib/keys";
import { mintToken } from "../lib/sheets";
import { buildSupplierTrace, hideSupplierText, hideSuppliers } from "../lib/suppliers";
import { hotel } from "./builders";
import { testDeps, Visitor } from "./fakes";
import { napprHotelUrl, seed, SUPPLIER_STATEMENT, SUPPLIERS, withSupplier } from "./supplied";

const CITY_PAGE = "https://www.nappr.io/hotels/us/new-york-ny-usa";
/** Another supplier than `p`, for a comparison that is NOT with the hotel's own supplier. */
const otherThan = (p: CompetitorId) => SUPPLIERS.find((q) => q !== p)!;

describe.each(SUPPLIERS)("hideSupplierText, %s as the platform", (platform) => {
  const label = PLATFORMS[platform].label;

  it("rewrites every way of naming the supplier", () => {
    expect(hideSupplierText(`Sold on Nappr through ${label} (from $89)`)).toBe("Sold on Nappr through an aggregator (from $89)");
    expect(hideSupplierText(`On Nappr via ${label}.`)).toBe("On Nappr via an aggregator.");
    expect(hideSupplierText(`Nappr gets this hotel through ${label}`)).toBe("Nappr gets this hotel through an aggregator");
    expect(hideSupplierText(`${label}, the source of the Nappr listing`)).toBe("An aggregator, the source of the Nappr listing");
  });

  it("leaves public facts alone", () => {
    for (const text of [`Also listed on ${label} (from $99)`, `Sells day rooms on ${label}`, "On Nappr via aggregator", "Not on Nappr."]) {
      expect(hideSupplierText(text)).toBe(text);
    }
  });
});

describe("hideSupplierText on links", () => {
  it("turns a Nappr hotel link, whose path holds the supplier's id and provider code, into Nappr's city page", () => {
    const link = napprHotelUrl("3157");
    expect(hideSupplierText(link)).toBe(CITY_PAGE);
    expect(hideSupplierText(`Book it at ${link}.`)).toBe(`Book it at ${CITY_PAGE}.`);
    expect(hideSupplierText(link.replace(/^https:\/\/www\./, "").replace(/\/us\/.*$/, ""))).toBe(PLATFORMS.nappr.url);
    expect(hideSupplierText(CITY_PAGE)).toBe(CITY_PAGE);
  });
});

describe.each(SUPPLIERS)("hideSuppliers, %s as the supplier", (platform) => {
  const suppliedSeed = async () => withSupplier(await seed(), platform);

  it("drops Nappr's id and any other site's id equal to it, and keeps the rest", () => {
    const other = otherThan(platform);
    const shaped = hideSuppliers({
      presence: [
        { platform: "nappr", platformHotelId: "3157", url: napprHotelUrl("3157") },
        { platform, platformHotelId: "3157", url: "https://listing.example/a" },
        { platform: other, platformHotelId: "88", url: "https://listing.example/b" },
      ],
    });
    expect(shaped.presence).toEqual([
      { platform: "nappr", url: CITY_PAGE },
      { platform, url: "https://listing.example/a" },
      { platform: other, platformHotelId: "88", url: "https://listing.example/b" },
    ]);
  });

  it("gives a guest no Nappr hotel link and no id that pairs a Nappr listing with its supplier's, anywhere", async () => {
    const dataset = await suppliedSeed();
    const supplied = dataset.snapshot.hotels.filter((h) => h.napprStatus === "via_aggregator" && h.napprVia);
    const napprId = (h: Hotel) => h.presence.find((p) => p.platform === "nappr")?.platformHotelId;
    const ids = new Set(supplied.map(napprId).filter((id): id is string => id !== undefined));
    // Sanity: in the seed most supplied hotels carry the supplier's id on Nappr, so the checks below can fail.
    const paired = supplied.filter((h) => h.presence.some((p) => p.platform === h.napprVia && p.platformHotelId === napprId(h)));
    expect(paired.length).toBeGreaterThan(supplied.length / 2);

    const v = new Visitor(testDeps({ seed: async () => dataset }));
    const texts: [string, string][] = [];
    const read = async (label: string, res: Promise<Response>) => {
      const r = await res;
      expect(r.status, label).toBe(200);
      const text = await r.text();
      texts.push([label, text]);
      return text;
    };
    await read("radar", v.call(radar, "/api/radar"));
    await read("leads", v.call(leads, "/api/leads"));
    await read("summary", v.call(summary, "/api/summary"));
    await read("csv", v.call(exportCsv, "/api/export.csv?status=all"));
    for (const h of paired.slice(0, 10)) {
      const detail = JSON.parse(await read(`detail ${h.id}`, v.call(leads, `/api/leads/${h.id}`, {}, { id: h.id }))) as LeadDetail;
      for (const p of detail.lead.hotel.presence) expect(ids.has(p.platformHotelId ?? ""), `${h.id} ${p.platform}`).toBe(false);
      const s = JSON.parse(await read(`sheet ${h.id}`, v.call(sheet, `/api/sheet/${h.id}`, {}, { hotelId: h.id }))) as DaySheetResponse;
      expect(s.sheet.rows.find((r) => r.platform === "nappr")?.url, h.id).toBe(CITY_PAGE);
    }
    for (const [label, text] of texts) expect(text, label).not.toMatch(/nappr\.io\/hotel\//i);

    // A sheet shared before links were rewritten still holds the hotel's Nappr page; the public page does not.
    const fed = paired[0];
    const link = fed.presence.find((p) => p.platform === "nappr")!.url;
    const token = mintToken();
    const old: DaySheetShare = {
      token,
      hotelId: fed.id,
      createdAt: "2026-12-12T12:00:00.000Z",
      sheet: { ...(JSON.parse(texts.find(([l]) => l === `sheet ${fed.id}`)![1]) as DaySheetResponse).sheet },
      sender: { name: "Sam Sender", title: "Partnerships", company: "Nappr" },
    };
    old.sheet.rows = old.sheet.rows.map((r) => (r.platform === "nappr" ? { ...r, url: link } : r));
    const deps = testDeps({ seed: async () => dataset });
    await deps.store.set(API_KEYS.sheet(token), old);
    const page = await new Visitor(deps).call(publicSheetPage, `/api/d/${token}`, {}, { token });
    expect(page.status).toBe(200);
    const body = (await page.json()) as PublicDaySheet;
    expect(body.sheet.rows.find((r) => r.platform === "nappr")?.url).toBe(CITY_PAGE);

    // Where suppliers may be shown, the links and ids are kept (so the checks above can fail).
    const open = testDeps({ seed: async () => dataset });
    open.config.publicSuppliers = true;
    const text = await (await new Visitor(open).call(leads, `/api/leads/${fed.id}`, {}, { id: fed.id })).text();
    expect(text).toContain(link);
  });

  it("gives a supplied hotel's reasons the same form as a hotel with the same listings, and no supplier words", async () => {
    const dataset = await suppliedSeed();
    const v = new Visitor(testDeps({ seed: async () => dataset }));
    const sites = (h: Hotel) => h.presence.map((p) => p.platform).filter((p) => p !== "nappr").sort().join(",");
    const supplied = dataset.snapshot.hotels.filter((h) => h.napprStatus === "via_aggregator" && h.napprVia);
    const pair = supplied
      .map((h) => [h, dataset.snapshot.hotels.find((o) => o.napprStatus === "not_on_nappr" && sites(o) === sites(h))] as const)
      .find(([, twin]) => twin !== undefined);
    // Not every platform has such a twin in the seed; the supplier-word check below still runs for every platform.
    if (pair) {
      const [fed, twin] = pair as readonly [Hotel, Hotel];
      const detail = async (id: string) => (await (await v.call(leads, `/api/leads/${id}`, {}, { id })).json()) as LeadDetail;
      // Form: each evidence line with its offer detail removed, and its points. The Nappr line is the one public extra.
      const form = (d: LeadDetail) =>
        d.lead.score.reasons
          .filter((r) => r.signal === "evidence" && r.reason !== "Already on Nappr’s public page")
          .map((r) => [r.reason.replace(/ \(.*\)$/, ""), r.points]);
      const [a, b] = [await detail(fed.id), await detail(twin.id)];
      expect(form(a)).toEqual(form(b));
      expect(a.lead.hotel).not.toHaveProperty("napprVia");
    }
    expect(supplied.length, "sanity: hotels are supplied by this platform").toBeGreaterThan(0);

    // No reason on any guest lead detail characterises how a hotel reaches Nappr.
    const banned = /through|aggregator|third party|supplier/i;
    for (const h of supplied) {
      const res = await v.call(leads, `/api/leads/${h.id}`, {}, { id: h.id });
      if (res.status === 404) continue;
      const d = (await res.json()) as LeadDetail;
      for (const r of d.lead.score.reasons) expect(r.reason, h.id).not.toMatch(banned);
      expect(d.lead.score.explanation, h.id).not.toMatch(banned);
    }
  });

  it("gives a guest no comparison between Nappr and a hotel's own supplier, and no Nappr platform id", async () => {
    const dataset = await suppliedSeed();
    const supplierOf = new Map(dataset.snapshot.hotels.filter((h) => h.napprVia).map((h) => [h.id, h.napprVia]));
    const pairs = (prices: PriceComparison[]) => prices.filter((p) => supplierOf.get(p.hotelId) === p.competitor.platform);
    expect(pairs(dataset.radar.prices).length, "sanity: the seed has such comparisons").toBeGreaterThan(0);
    const v = new Visitor(testDeps({ seed: async () => dataset }));

    const r = (await (await v.call(radar, "/api/radar")).json()) as RadarResponse;
    expect(pairs(r.radar.prices)).toEqual([]);
    expect(r.radar.prices.length).toBe(dataset.radar.prices.length - pairs(dataset.radar.prices).length);
    for (const id of supplierOf.keys()) {
      const res = await v.call(leads, `/api/leads/${id}`, {}, { id });
      if (res.status === 404) continue;
      const detail = (await res.json()) as LeadDetail;
      expect(pairs(detail.prices), id).toEqual([]);
      expect(detail.lead.hotel.presence.filter((p) => p.platform === "nappr" && "platformHotelId" in p), id).toEqual([]);
      expect(detail.prices.every((p) => !("platformHotelId" in p.nappr)), id).toBe(true);
    }
    // The same view with suppliers allowed still has them (so the checks above can fail).
    const deps = testDeps({ seed: async () => dataset });
    deps.config.publicSuppliers = true;
    const open = (await (await new Visitor(deps).call(radar, "/api/radar")).json()) as RadarResponse;
    expect(pairs(open.radar.prices).length).toBe(pairs(dataset.radar.prices).length);
  });

  it("drops supplier comparisons from alerts and the brief, and the brief's count with them", async () => {
    const dataset = await suppliedSeed();
    const via = dataset.snapshot.hotels.find((h) => h.napprVia === platform)!;
    const other = dataset.snapshot.hotels.find((h) => h.napprVia === platform && h.id !== via.id) ?? via;
    const supplierAlert: Alert = { id: "s", date: dataset.snapshot.date, type: "nappr_less_competitive", severity: "medium", title: `Nappr higher at ${via.name}`, hotelId: via.id, platform };
    const fairAlert: Alert = { ...supplierAlert, id: "f", hotelId: other.id, platform: otherThan(platform), title: `Nappr higher at ${other.name}` };
    dataset.alerts = [supplierAlert, fairAlert];
    dataset.brief = {
      ...(dataset.brief as Brief),
      weekOf: dataset.snapshot.date,
      generatedAt: "2099-01-01T00:00:00.000Z",
      counts: { ...(dataset.brief as Brief).counts, napprLessCompetitive: 2 },
      topAlerts: [supplierAlert, fairAlert],
    };
    const v = new Visitor(testDeps({ seed: async () => dataset }));
    const a = (await (await v.call(alerts, "/api/alerts")).json()) as { alerts: Alert[] };
    expect(a.alerts.map((x) => x.id)).toEqual(["f"]);
    const { brief } = (await (await v.call(briefs, "/api/briefs/latest")).json()) as { brief: Brief };
    expect(brief.topAlerts.map((x) => x.id)).toEqual(["f"]);
    expect(brief.counts.napprLessCompetitive).toBe(1);
    const s = (await (await v.call(summary, "/api/summary")).json()) as Summary;
    expect(s.alerts.map((x) => x.id)).toEqual(["f"]);
  });

  it("leaves no supplier statement in a demo-mode leads list, every lead detail, the summary, alerts, brief or CSV", async () => {
    const dataset = await suppliedSeed();
    // Sanity: the alert below states the supplier unshaped, so the check at the end can fail.
    // An alert and a brief worded the way the engine words them, so those routes are exercised too.
    const via = dataset.leads.find((l) => l.hotel.napprVia)!;
    const alert: Alert = { id: "x", date: dataset.snapshot.date, type: "new_listing", severity: "low", title: `Dayuse added ${via.hotel.name}`, detail: `On Nappr via ${PLATFORMS[platform].label}.` };
    expect(JSON.stringify(alert)).toMatch(SUPPLIER_STATEMENT);
    dataset.alerts = [alert, ...dataset.alerts];
    dataset.brief = {
      ...(dataset.brief as Brief),
      generatedAt: "2099-01-01T00:00:00.000Z",
      topLeads: [{ hotelId: via.id, name: via.hotel.name, score: 1, zone: via.hotel.zone.id, reason: via.score.reasons[0].reason }],
      topAlerts: [alert],
    };
    const v = new Visitor(testDeps({ seed: async () => dataset }));

    const texts: [string, string][] = [];
    const read = async (label: string, path: string, params?: Record<string, string>) => {
      const handler = path.startsWith("/api/leads") ? leads : path.startsWith("/api/summary") ? summary : path.startsWith("/api/alerts") ? alerts : path.startsWith("/api/briefs") ? briefs : exportCsv;
      const res = await v.call(handler, path, {}, params);
      expect(res.status, label).toBe(200);
      const text = await res.text();
      texts.push([label, text]);
      return text;
    };

    const list = JSON.parse(await read("leads", "/api/leads")) as LeadsResponse;
    expect(list.leads.some((r) => r.napprStatus === "via_aggregator")).toBe(true);
    for (const row of list.leads.filter((r) => r.napprStatus === "via_aggregator")) {
      const detail = JSON.parse(await read(`detail ${row.id}`, `/api/leads/${row.id}`, { id: row.id })) as LeadDetail;
      expect(detail.lead.score.reasons.every((r) => !SUPPLIER_STATEMENT.test(r.reason)), row.id).toBe(true);
    }
    const s = JSON.parse(await read("summary", "/api/summary")) as Summary;
    expect(s.session.showSuppliers).toBe(false);
    await read("alerts", "/api/alerts");
    await read("brief", "/api/briefs/latest");
    const csv = await read("csv", "/api/export.csv?status=all");
    expect(csv).toContain("On Nappr via aggregator");

    for (const [label, text] of texts) {
      expect(text, label).not.toMatch(SUPPLIER_STATEMENT);
      expect(text, label).not.toContain('"napprVia"');
    }
  });

  it("changes nothing when suppliers may be shown", async () => {
    const dataset = await suppliedSeed();
    const deps = testDeps({ seed: async () => dataset });
    deps.config.publicSuppliers = true;
    const text = await (await new Visitor(deps).call(leads, "/api/leads")).text();
    expect(text).toContain(`"napprVia":"${platform}"`);
  });
});

describe.each(SUPPLIERS)("buildSupplierTrace, %s as the main supplier", (main) => {
  const second = otherThan(main);
  /** A room platform that supplies nothing here, to list beside the supplier. */
  const alsoRoom = ROOM_PLATFORMS.find((p) => p !== main && p !== second && p !== "direct")!;
  const supplied = (id: string, via: CompetitorId, also: CompetitorId[] = []): Hotel => {
    const base = hotel(id, `Hotel ${id}`, via, { napprStatus: "via_aggregator", napprVia: via });
    const extra = also.map((platform) => ({ ...base.presence[0], platform }));
    const nappr = { ...base.presence[0], platform: "nappr" as const };
    return { ...base, presence: [nappr, ...base.presence, ...extra] };
  };
  const comparison = (hotelId: string, platform: string, flag: PriceComparison["flag"], deltaPct: number): PriceComparison =>
    ({
      hotelId,
      name: hotelId,
      zone: "midtown",
      nappr: { platform: "nappr", price: 100, slot: { start: "10:00", end: "14:00", durationMin: 240 }, basis: "offer" },
      competitor: { platform, price: 90, slot: { start: "10:00", end: "14:00", durationMin: 240 }, basis: "offer" },
      deltaPct,
      flag,
    }) as PriceComparison;

  it("counts suppliers, pairs each hotel with its own supplier's price, and orders dearest first", () => {
    const hotels = [
      supplied("a", main, [alsoRoom, "resortpass"]),
      supplied("b", main),
      supplied("c", main, ["direct"]),
      supplied("d", second),
      supplied("e", main),
      hotel("plain", "Not on Nappr", second),
    ];
    const prices = [
      comparison("a", main, "nappr_higher", 8),
      comparison("a", alsoRoom, "nappr_higher", 30), // not the supplier: ignored
      comparison("b", main, "not_comparable", 50),
      comparison("c", main, "nappr_higher", 20),
      comparison("d", second, "parity", 1),
      comparison("e", main, "nappr_lower", -10),
      comparison("plain", second, "nappr_higher", 99),
    ];
    const trace = buildSupplierTrace(hotels, prices);
    expect(trace.share).toEqual([
      { supplier: main, hotels: 4, pct: 80 },
      { supplier: second, hotels: 1, pct: 20 },
    ]);
    expect(trace.rows.map((r) => [r.hotelId, r.flag, r.deltaPct])).toEqual([
      ["c", "nappr_higher", 20],
      ["a", "nappr_higher", 8],
      ["d", "parity", 1],
      ["e", "nappr_lower", -10],
      ["b", "not_comparable", 50],
    ]);
    const a = trace.rows.find((r) => r.hotelId === "a")!;
    // ResortPass is not a room platform, so it is not listed beside the supplier.
    expect(a).toMatchObject({ supplier: main, alsoOn: [alsoRoom], supplierPrice: { platform: main, price: 90 } });
    expect(trace.rows.find((r) => r.hotelId === "c")?.alsoOn).toEqual(["direct"]);
    expect(trace).toMatchObject({ comparable: 4, dearer: 2 });
  });

  it("rounds shares to one decimal and copes with no Nappr hotels", () => {
    const trace = buildSupplierTrace([supplied("a", main), supplied("b", main), supplied("c", second)], []);
    expect(trace.share.map((s) => s.pct)).toEqual([66.7, 33.3]);
    expect(buildSupplierTrace([], [])).toEqual({ share: [], rows: [], comparable: 0, dearer: 0 });
  });
});
