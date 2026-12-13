import { describe, expect, it, vi } from "vitest";
import type { Hotel, Offer, PlatformId, PlatformPresence, Snapshot, TimeSlot } from "../../shared/types";
import { budgetedLlm } from "../llm";
import type { Llm } from "../types";
import { assignZone } from "../resolve";
import { buildLeads } from "../score/score";
import { buildBrief, buildRadar, diffSnapshots, pricePoints, slotFlags, withCurrentLeads, writeBriefSummary } from "./index";
import { priceComparisons, pricePair } from "./prices";

const AT = "2026-12-11T12:00:00.000Z";
const MIDTOWN = assignZone({ lat: 40.7555, lng: -73.9863 });
const BROOKLYN = assignZone({ lat: 40.6894, lng: -73.9881 });

const s = (start: string, end: string): TimeSlot => {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return { start, end, durationMin: m(end) - m(start) };
};

function presence(platform: PlatformId, over: Partial<PlatformPresence> = {}): PlatformPresence {
  return { platform, platformHotelId: `${platform}-1`, url: `https://example.test/${platform}/1`, slots: [], offers: [], capturedAt: AT, ...over };
}

function hotel(id: string, over: Partial<Hotel> = {}): Hotel {
  return {
    id,
    name: `Fictional ${id}`,
    normalizedName: id,
    zone: MIDTOWN,
    rating: 4.3,
    brand: { kind: "independent" },
    isMotel: false,
    presence: [],
    napprStatus: "not_on_nappr",
    matchConfidence: 1,
    sources: [],
    ...over,
  };
}

const offer = (price: number, slot: TimeSlot, date?: string): Offer => ({ slot, price, currency: "USD", date });

describe("pricePoints", () => {
  it("uses exact offers on the same date when both sides have them", () => {
    const nappr = presence("nappr", {
      fromPrice: 90,
      slots: [s("10:00", "16:00")],
      offers: [offer(150, s("10:00", "16:00"), "2026-12-12"), offer(120, s("11:00", "15:00"), "2026-12-12"), offer(80, s("11:00", "15:00"), "2026-12-13")],
    });
    const dayuse = presence("dayuse", { fromPrice: 95, slots: [s("10:00", "15:00")], offers: [offer(100, s("10:00", "15:00"), "2026-12-12")] });
    const [n, c] = pricePoints(nappr, dayuse)!;
    expect(n).toMatchObject({ basis: "offer", price: 120, perHour: 30, date: "2026-12-12" });
    expect(c).toMatchObject({ basis: "offer", price: 100, perHour: 20, date: "2026-12-12" });
  });

  it("pairs a from price with its window and picks the competitor window closest to Nappr's", () => {
    const nappr = presence("nappr", { fromPrice: 125, slots: [s("09:00", "17:00")] });
    const other = presence("hotelsbyday", { fromPrice: 99, slots: [s("11:00", "15:00"), s("09:00", "16:30")] });
    const pair = pricePair(nappr, other)!;
    expect(pair.nappr).toMatchObject({ basis: "from_price", price: 125, perHour: 15.63, slot: s("09:00", "17:00") });
    // The $99 buys one of two windows of different lengths: the closest is shown, but no per-hour figure is invented.
    expect(pair.competitor).toMatchObject({ basis: "from_price", price: 99, slot: s("09:00", "16:30") });
    expect(pair.competitor.perHour).toBeUndefined();
    expect(pair.likeForLike).toBe(false);
  });

  it("compares the offers both platforms have for the same window", () => {
    const nappr = presence("nappr", { offers: [offer(140, s("09:00", "17:00")), offer(95, s("12:00", "16:00"))] });
    const daybreak = presence("daybreak", { offers: [offer(129, s("09:00", "17:00")), offer(129, s("09:00", "17:00")), offer(90, s("10:00", "13:00"))] });
    const pair = pricePair(nappr, daybreak)!;
    expect(pair.likeForLike).toBe(true);
    expect([pair.nappr.slot, pair.competitor.slot]).toEqual([s("09:00", "17:00"), s("09:00", "17:00")]);
    expect([pair.nappr.price, pair.competitor.price]).toEqual([140, 129]);
  });

  it("does not call a 15-hour band on Nappr's card a stay (New York Hilton Midtown)", () => {
    const nappr = presence("nappr", { fromPrice: 179, slots: [s("06:00", "21:00")] });
    const daybreak = presence("daybreak", { offers: [offer(129, s("09:00", "17:00"))] });
    const pair = pricePair(nappr, daybreak)!;
    expect(pair.likeForLike).toBe(false);
    expect(pair.nappr.perHour).toBeUndefined();
    expect(pair.competitor.perHour).toBe(16.13);
    const [cmp] = priceComparisons([hotel("hilton", { napprStatus: "via_aggregator", presence: [nappr, daybreak] })]);
    expect(cmp).toMatchObject({ flag: "not_comparable", deltaPct: 38.8 });
  });

  it("flags only like-for-like stays: lengths within an hour of each other", () => {
    const cmp = (napprSlot: TimeSlot, compSlot: TimeSlot) =>
      priceComparisons([
        hotel("h", { presence: [presence("nappr", { fromPrice: 150, slots: [napprSlot] }), presence("dayuse", { fromPrice: 100, slots: [compSlot] })] }),
      ])[0].flag;
    expect(cmp(s("10:00", "16:00"), s("09:00", "16:00"))).toBe("nappr_higher");
    expect(cmp(s("10:00", "18:00"), s("10:00", "14:00"))).toBe("not_comparable");
  });

  it("leaves prices under MIN_ROOM_PRICE out (a $10 parking pass is not a room)", () => {
    const nappr = presence("nappr", { fromPrice: 10, slots: [s("09:00", "16:00")] });
    expect(pricePoints(nappr, presence("dayuse", { fromPrice: 96, slots: [s("09:00", "16:00")] }))).toBeUndefined();
  });

  it("refuses to compare without a price or a window", () => {
    expect(pricePoints(presence("nappr", { fromPrice: 100 }), presence("dayuse", { fromPrice: 90, slots: [s("10:00", "15:00")] }))).toBeUndefined();
    expect(pricePoints(presence("nappr", { slots: [s("10:00", "15:00")] }), presence("dayuse", { fromPrice: 90, slots: [s("10:00", "15:00")] }))).toBeUndefined();
  });
});

describe("slotFlags", () => {
  it.each([
    [[s("10:00", "16:00")], [s("09:00", "15:00")], ["competitor_earlier"]],
    [[s("10:00", "16:00")], [s("11:00", "18:00")], ["competitor_later", "competitor_longer"]],
    [[s("10:00", "16:00")], [s("10:00", "16:00")], []],
    [[s("10:00", "14:00")], [s("08:00", "20:00")], ["competitor_earlier", "competitor_later", "competitor_longer"]],
  ])("nappr %j vs %j", (nappr, competitor, flags) => {
    expect(slotFlags(nappr, competitor)).toEqual(flags);
  });
});

describe("buildRadar", () => {
  const hotels = [
    hotel("onboth", {
      napprStatus: "via_aggregator",
      presence: [
        presence("nappr", { fromPrice: 120, slots: [s("10:00", "16:00")] }),
        presence("dayuse", { fromPrice: 100, slots: [s("09:00", "15:00")] }),
        presence("hotelsbyday", { fromPrice: 118, slots: [s("10:00", "16:00")] }),
      ],
    }),
    hotel("gap-brooklyn-dayuse", { zone: BROOKLYN, presence: [presence("dayuse", { fromPrice: 80 })] }),
    hotel("gap-midtown-hbd", { presence: [presence("hotelsbyday", { fromPrice: 140 })] }),
    hotel("gap-midtown-dayuse", { presence: [presence("dayuse", { fromPrice: 89 }), presence("daybreak", { fromPrice: 79 })] }),
    hotel("direct-only", { presence: [presence("direct")] }),
  ];
  const radar = buildRadar(hotels, null, buildLeads(hotels, {}));

  it("summarizes each platform with Nappr status counts", () => {
    const dayuse = radar.platforms.find((p) => p.platform === "dayuse");
    expect(dayuse).toMatchObject({ total: 3, notOnNappr: 2, onNapprViaAggregator: 1, medianFromPrice: 89 });
    expect(radar.inventoryMode).toBe("demo");
  });

  it("fills a platform x zone coverage grid", () => {
    const cell = radar.coverage.find((c) => c.platform === "dayuse" && c.zone === "midtown");
    expect(cell).toEqual({ platform: "dayuse", zone: "midtown", listed: 2, notOnNappr: 1 });
    expect(radar.coverage.filter((c) => c.platform === "dayuse")).toHaveLength(12);
  });

  it("lists gaps with priority zones first, then Dayuse first; direct-only hotels are not competitor gaps", () => {
    expect(radar.gaps.map((g) => g.hotelId)).toEqual(["gap-midtown-dayuse", "gap-midtown-hbd", "gap-brooklyn-dayuse"]);
    expect(radar.gaps[0]).toMatchObject({ platforms: ["dayuse", "daybreak"], fromPrice: 79 });
    expect(radar.gaps[0].leadScore).toBeGreaterThan(0);
  });

  it("compares Nappr's price against each competitor and flags 5% or more", () => {
    const byPlatform = Object.fromEntries(radar.prices.map((p) => [p.competitor.platform, p]));
    expect(byPlatform.dayuse).toMatchObject({ hotelId: "onboth", deltaPct: 20, flag: "nappr_higher" });
    expect(byPlatform.hotelsbyday).toMatchObject({ deltaPct: 1.7, flag: "parity" });
    expect(radar.slots[0]).toMatchObject({ hotelId: "onboth", flags: ["competitor_earlier"] });
  });
});

function snapshot(date: string, hotels: Hotel[]): Snapshot {
  return { date, capturedAt: `${date}T11:00:00.000Z`, inventoryMode: "demo", hotels, listings: [] };
}

describe("diffSnapshots", () => {
  const base = hotel("aliz", {
    name: "Fictional Aliz Hotel",
    presence: [presence("dayuse", { platformHotelId: "10617", fromPrice: 89, slots: [s("10:00", "16:00")] }), presence("hotelsbyday", { platformHotelId: "1", fromPrice: 120, slots: [s("10:00", "16:00")] })],
  });
  const prev = snapshot("2026-12-10", [base, hotel("other", { presence: [presence("hotelsbyday", { platformHotelId: "2", fromPrice: 100 })] })]);

  it("returns no alerts on the first crawl", () => {
    expect(diffSnapshots(null, prev)).toEqual([]);
  });

  it("returns no alerts when nothing changed", () => {
    expect(diffSnapshots(prev, snapshot("2026-12-11", prev.hotels))).toEqual([]);
  });

  it("reports a new Dayuse listing in a priority zone with a readable title", () => {
    const added = hotel("newbie", { name: "Fictional New Hotel", presence: [presence("dayuse", { platformHotelId: "777", fromPrice: 89, slots: [s("10:00", "16:00")] })] });
    const alerts = diffSnapshots(prev, snapshot("2026-12-11", [...prev.hotels, added]));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      type: "new_listing",
      severity: "high",
      title: "Dayuse added Fictional New Hotel in Midtown (from $89, 10am–4pm)",
      detail: "Not on Nappr.",
      platform: "dayuse",
      zone: "midtown",
    });
  });

  it("reports price, slot, delisting and direct-seller changes", () => {
    const changed = {
      ...base,
      presence: [
        presence("dayuse", { platformHotelId: "10617", fromPrice: 110, slots: [s("09:00", "17:00")] }),
        presence("direct", { platformHotelId: undefined, url: "https://fictional-aliz.test/day-pass", evidence: "Day pass from $99" }),
      ],
    };
    const alerts = diffSnapshots(prev, snapshot("2026-12-11", [changed, prev.hotels[1]]));
    const byType = Object.fromEntries(alerts.map((a) => [a.type, a]));
    expect(byType.new_direct_seller.title).toBe("Fictional Aliz Hotel now sells day stays on its own website");
    expect(byType.price_change.title).toBe("Fictional Aliz Hotel on Dayuse: from $89 to $110 (+24%)");
    expect(byType.slot_change.title).toBe("Fictional Aliz Hotel on Dayuse now sells 9am–5pm (was 10am–4pm)");
    expect(byType.delisted.title).toBe("HotelsByDay dropped Fictional Aliz Hotel (Midtown)");
    expect(alerts[0].type).toBe("new_direct_seller");
  });

  it("ignores price moves under 10%", () => {
    const nudged = { ...base, presence: [presence("dayuse", { platformHotelId: "10617", fromPrice: 95, slots: [s("10:00", "16:00")] }), base.presence[1]] };
    expect(diffSnapshots(prev, snapshot("2026-12-11", [nudged, prev.hotels[1]]))).toEqual([]);
  });

  it("does not call a whole platform delisted when it was not crawled this time", () => {
    const withoutHbd = [{ ...base, presence: [base.presence[0]] }];
    expect(diffSnapshots(prev, snapshot("2026-12-11", withoutHbd))).toEqual([]);
  });

  it("alerts when Nappr becomes the dearer option", () => {
    const onNappr = (napprPrice: number) =>
      hotel("both", {
        name: "Fictional Both Hotel",
        napprStatus: "via_aggregator",
        presence: [presence("nappr", { fromPrice: napprPrice, slots: [s("10:00", "16:00")] }), presence("dayuse", { fromPrice: 100, slots: [s("10:00", "16:00")] })],
      });
    const alerts = diffSnapshots(snapshot("2026-12-10", [onNappr(100)]), snapshot("2026-12-11", [onNappr(112)]));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ type: "nappr_less_competitive", severity: "high", title: "Fictional Both Hotel is 12% dearer on Nappr than on Dayuse ($112 vs $100)" });
  });

  it("gives the same change the same id", () => {
    const added = hotel("newbie", { presence: [presence("dayuse", { platformHotelId: "777", fromPrice: 89 })] });
    const a = diffSnapshots(prev, snapshot("2026-12-11", [...prev.hotels, added]));
    const b = diffSnapshots(prev, snapshot("2026-12-11", [added, ...prev.hotels]));
    expect(a.map((x) => x.id)).toEqual(b.map((x) => x.id));
    expect(a[0].id).toMatch(/^new_listing-newbie-dayuse-[a-z0-9]+$/);
  });
});

describe("buildBrief", () => {
  const hotels = [
    hotel("gap", { presence: [presence("dayuse", { platformHotelId: "gap", fromPrice: 89 }), presence("hotelsbyday", { platformHotelId: "gap" })] }),
    hotel("conv", { napprStatus: "via_aggregator", presence: [presence("hotelsbyday"), presence("nappr")] }),
  ];
  const leads = buildLeads(hotels, {});
  const radar = buildRadar(hotels, null, leads);
  const steady = hotel("steady", { zone: BROOKLYN, presence: [presence("dayuse", { platformHotelId: "steady" })] });
  const prev = snapshot("2026-12-10", [hotels[1], steady]);
  const alerts = diffSnapshots(prev, snapshot("2026-12-11", [...hotels, steady]));
  const brief = buildBrief({ alerts, leads, radar, weekOf: "2026-12-07" });

  it("counts the week and headlines priority-zone Dayuse gaps", () => {
    expect(brief.headline).toBe("1 hotel on Dayuse that Nappr doesn’t have is in your priority zones");
    expect(brief.counts).toMatchObject({ newListings: 2, gaps: 1, leadsA: leads.filter((l) => l.score.tier === "A").length });
    expect(brief.topLeads[0]).toMatchObject({ hotelId: "gap", reason: "Sells day rooms on Dayuse (from $89)." });
    expect(brief.generatedBy).toBe("template");
    expect(brief.summary).toMatch(/^This week: 2 new competitor listings\. /);
  });

  it("reads top leads, tier counts and the template summary from the leads as they stand now", () => {
    const stale = {
      ...brief,
      counts: { ...brief.counts, leadsA: 9, leadsB: 9 },
      topLeads: [{ ...brief.topLeads[0], name: "Old Top Hotel", score: 99 }],
      summary: "Top lead: Old Top Hotel (99, Midtown).",
    };
    const fresh = withCurrentLeads(stale, leads);
    expect(fresh.topLeads).toEqual(brief.topLeads);
    expect(fresh.counts).toEqual(brief.counts);
    expect(fresh.summary).toBe(brief.summary);
    // A summary Claude wrote cannot be rebuilt without a model, so it stays as written.
    expect(withCurrentLeads({ ...stale, generatedBy: "claude" }, leads).summary).toBe(stale.summary);
  });

  it("uses a Claude summary when it is short, and keeps the template otherwise", async () => {
    const llm = (text: string | Error): Llm => ({
      model: "claude-test",
      text: async () => {
        if (text instanceof Error) throw text;
        return { text, stopReason: "end_turn", model: "claude-test" };
      },
      json: async () => null,
    });
    expect(await writeBriefSummary(brief, llm("A quiet week with one new gap in Midtown."))).toMatchObject({ generatedBy: "claude", summary: "A quiet week with one new gap in Midtown." });
    expect(await writeBriefSummary(brief, llm(new Error("gateway down")))).toBe(brief);
    expect(await writeBriefSummary(brief, null)).toBe(brief);
  });

  it("returns the brief unchanged, without calling the model, when the AI budget refuses", async () => {
    const text = vi.fn(async () => ({ text: "A summary.", stopReason: "end_turn", model: "claude-test" }));
    const refused = budgetedLlm({ model: "claude-test", text, json: async () => null }, async () => false);
    expect(await writeBriefSummary(brief, refused)).toBe(brief);
    expect(text).not.toHaveBeenCalled();
  });
});

describe("ResortPass in price comparisons", () => {
  it("is never compared: it lists no hours or stay length", async () => {
    const { priceComparisons } = await import("./prices");
    const at = "2026-12-11T20:00:00.000Z";
    const h = {
      id: "rp",
      name: "RP Hotel",
      normalizedName: "rp",
      zone: { id: "midtown", label: "Midtown", priority: true, basis: "coordinates", anchors: [] },
      brand: { kind: "independent" },
      isMotel: false,
      presence: [
        { platform: "nappr", url: "", fromPrice: 120, slots: [{ start: "10:00", end: "16:00", durationMin: 360 }], offers: [], capturedAt: at },
        { platform: "resortpass", url: "", fromPrice: 99, slots: [], offers: [], capturedAt: at },
      ],
      napprStatus: "direct",
      matchConfidence: 1,
      sources: [],
    } as unknown as Parameters<typeof priceComparisons>[0][number];
    expect(priceComparisons([h])).toEqual([]);
  });
});
