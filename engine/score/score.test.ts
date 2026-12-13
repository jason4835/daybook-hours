import { describe, expect, it } from "vitest";
import { PLATFORMS } from "../../shared/constants";
import type { CompetitorId, Contact, Hotel, PlatformId, PlatformPresence } from "../../shared/types";

/** Every platform that could supply Nappr: supplier-dependent checks run for each, so none is singled out. */
const SUPPLIERS = (Object.keys(PLATFORMS) as PlatformId[]).filter((p): p is CompetitorId => p !== "nappr" && p !== "direct");
import { assignZone } from "../resolve";
import { buildLeads, hasSendableEmail, NAPPR_LISTED_POINTS, primaryContact, scoreLead } from "./score";

const AT = "2026-12-11T12:00:00.000Z";

function presence(platform: PlatformId, over: Partial<PlatformPresence> = {}): PlatformPresence {
  return { platform, url: `https://example.test/${platform}`, slots: [], offers: [], capturedAt: AT, ...over };
}

function hotel(over: Partial<Hotel> = {}): Hotel {
  return {
    id: "fictional-manhattan",
    name: "Fictional Hotel",
    normalizedName: "fictional",
    zone: assignZone({ lat: 40.7555, lng: -73.9863 }), // Times Square: midtown
    rating: 4.4,
    reviewCount: 900,
    stars: 4,
    brand: { kind: "independent" },
    isMotel: false,
    presence: [],
    napprStatus: "not_on_nappr",
    matchConfidence: 1,
    sources: [],
    ...over,
  };
}

function contact(over: Partial<Contact> = {}): Contact {
  return {
    id: "c1",
    name: "Avery Placeholder",
    title: "General Manager",
    role: "gm",
    emailStatus: "none",
    confidence: 0.8,
    sources: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/avery-placeholder", kind: "linkedin" }],
    foundAt: AT,
    ...over,
  };
}

const slot = { start: "10:00", end: "15:00", durationMin: 300 };

describe("scoreLead: evidence (max 45)", () => {
  it.each([
    ["Dayuse only", [presence("dayuse")], 25],
    ["Dayuse + HotelsByDay", [presence("dayuse"), presence("hotelsbyday")], 35],
    ["Dayuse + three others (cap +15 for others)", [presence("dayuse"), presence("hotelsbyday"), presence("byhours"), presence("daybreak")], 40],
    ["HotelsByDay only", [presence("hotelsbyday")], 10],
    ["Dayuse + others + direct (cap 45)", [presence("dayuse"), presence("hotelsbyday"), presence("byhours"), presence("direct", { evidence: "Day Pass" })], 45],
    ["Direct only", [presence("direct", { evidence: "Book a day room" })], 15],
  ])("%s -> %i", (_label, p, expected) => {
    expect(scoreLead(hotel({ presence: p }), []).evidence).toBe(expected);
  });

  describe.each([undefined, ...SUPPLIERS])("every listed site earns the same points; being on Nappr is its own line (supplier: %s)", (supplier) => {
    const viaAny = { napprStatus: "via_aggregator" as const, napprVia: supplier };
    it.each([
      ["on Nappr, Dayuse + HotelsByDay", [presence("nappr"), presence("dayuse"), presence("hotelsbyday")], 32],
      ["on Nappr, HotelsByDay only", [presence("nappr"), presence("hotelsbyday")], 7],
      ["on Nappr, Dayuse + HotelsByDay + DayBreak", [presence("nappr"), presence("dayuse"), presence("hotelsbyday"), presence("daybreak")], 37],
      ["on Nappr, Dayuse + HotelsByDay + DayBreak + BYHOURS (cap +15)", [presence("nappr"), presence("dayuse"), presence("hotelsbyday"), presence("daybreak"), presence("byhours")], 37],
      ["on Nappr, all sites and direct (cap 45, then the Nappr line)", [presence("nappr"), presence("dayuse"), presence("hotelsbyday"), presence("byhours"), presence("direct")], 42],
    ])("%s", (_label, p, expected) => {
      expect(scoreLead(hotel({ ...viaAny, presence: p }), []).evidence).toBe(expected);
    });

    it("gives the same points and reasons whichever site supplies Nappr", () => {
      const p = [presence("nappr"), presence("dayuse"), presence("hotelsbyday", { fromPrice: 159, slots: [slot] }), presence("daybreak")];
      const a = scoreLead(hotel({ ...viaAny, presence: p }), []);
      for (const other of [undefined, ...SUPPLIERS]) {
        const b = scoreLead(hotel({ napprStatus: "via_aggregator", napprVia: other, presence: p }), []);
        expect(b.reasons).toEqual(a.reasons);
        expect(b.total).toBe(a.total);
      }
      const evidence = a.reasons.filter((r) => r.signal === "evidence");
      expect(evidence.map((r) => [r.points, r.reason])).toEqual([
        [25, "Sells day rooms on Dayuse"],
        [10, "Also listed on HotelsByDay (from $159, 10am–3pm)"],
        [5, "Also listed on DayBreakHotels"],
        [NAPPR_LISTED_POINTS, "Already on Nappr’s public page"],
      ]);
      expect(evidence[3].sourceUrl).toBe("https://example.test/nappr");
      expect(JSON.stringify(a.reasons)).not.toMatch(/through|supplie|feed|aggregator|third.party|lowest rate/i);
    });

    it("never takes evidence below zero", () => {
      const s = scoreLead(hotel({ ...viaAny, zone: assignZone({ lat: 40.78, lng: -73.98 }), presence: [presence("nappr")] }), []);
      expect(s.evidence).toBe(0);
    });

    it("ranks a net-new hotel on Dayuse + HotelsByDay above a Nappr hotel with the same two listings", () => {
      const p = [presence("dayuse"), presence("hotelsbyday")];
      const netNew = scoreLead(hotel({ presence: p }), []);
      const convert = scoreLead(hotel({ ...viaAny, presence: [presence("nappr"), ...p] }), []);
      expect(netNew.evidence).toBe(35);
      expect(convert.evidence).toBe(32);
      expect(netNew.total).toBeGreaterThan(convert.total);
    });
  });

  it("gives an airport hotel with no listing a small proxy score, and says why", () => {
    const s = scoreLead(hotel({ zone: assignZone({ lat: 40.6672, lng: -73.7942 }) }), []);
    expect(s.evidence).toBe(5);
    expect(s.reasons.find((r) => r.signal === "evidence")?.reason).toMatch(/airport hotel.*JFK Airport/);
  });

  it("says plainly when there is no evidence", () => {
    const s = scoreLead(hotel({ zone: assignZone({ lat: 40.78, lng: -73.98 }) }), []);
    expect(s.evidence).toBe(0);
    expect(s.reasons[0]).toMatchObject({ signal: "evidence", points: 0, reason: "No day-use listing or daytime offer found yet" });
  });

  it("cites the listing with its price and window", () => {
    const s = scoreLead(hotel({ presence: [presence("dayuse", { fromPrice: 89, slots: [slot], url: "https://www.dayuse.com/hotels/fictional" })] }), []);
    expect(s.reasons[0]).toEqual({
      signal: "evidence",
      points: 25,
      reason: "Sells day rooms on Dayuse (from $89, 10am–3pm)",
      sourceUrl: "https://www.dayuse.com/hotels/fictional",
    });
  });
});

describe("scoreLead: location (max 30)", () => {
  it.each([
    ["midtown", 40.7555, -73.9863, 30],
    ["penn", 40.7506, -73.9935, 30],
    ["jfk", 40.6672, -73.7942, 30],
    ["fidi", 40.7084, -74.0137, 28],
    ["lga", 40.7682, -73.9117, 28],
  ])("priority zone %s -> %i", (zone, lat, lng, points) => {
    const h = hotel({ zone: assignZone({ lat, lng }) });
    expect(h.zone.id).toBe(zone);
    expect(scoreLead(h, []).location).toBe(points);
  });

  it("scores other areas 6 to 22 from demand anchors", () => {
    const brooklynNearAtlantic = scoreLead(hotel({ zone: assignZone({ lat: 40.6894, lng: -73.9881 }) }), []);
    const farNj = scoreLead(hotel({ zone: assignZone({ lat: 41.0545, lng: -74.1205 }) }), []);
    expect(brooklynNearAtlantic.location).toBeGreaterThan(farNj.location);
    expect(brooklynNearAtlantic.location).toBeLessThanOrEqual(22);
    expect(farNj.location).toBe(6);
  });
});

describe("scoreLead: relationship (max 25)", () => {
  it.each([
    ["independent", { kind: "independent" as const }, 12],
    ["soft brand", { name: "Tapestry Collection", parent: "Hilton", kind: "soft_brand" as const }, 8],
    ["franchise", { name: "Hampton Inn", parent: "Hilton", kind: "franchise" as const }, 8],
    ["managed chain", { name: "Hilton", parent: "Hilton", kind: "managed_chain" as const }, 4],
  ])("%s", (_label, brand, points) => {
    expect(scoreLead(hotel({ brand }), []).relationship).toBe(points);
  });

  it.each([
    ["GM with LinkedIn", [contact({ linkedinUrl: "https://www.linkedin.com/in/avery-placeholder" })], 12 + 6 + 3],
    ["GM with published email and LinkedIn", [contact({ email: "avery@fictional.test", emailStatus: "published", linkedinUrl: "https://www.linkedin.com/in/avery-placeholder" })], 25],
    ["GM with pattern email", [contact({ email: "avery.placeholder@fictional.test", emailStatus: "pattern" })], 12 + 6 + 2],
    ["Contact who is not a decision-maker", [contact({ role: "other", title: "Front Desk Agent" })], 12],
  ])("%s", (_label, contacts, points) => {
    expect(scoreLead(hotel(), contacts).relationship).toBe(points);
  });
});

describe("scoreLead: quality gate", () => {
  it.each([
    ["good", { rating: 4.4, stars: 4 }, 1, false],
    ["slightly low rating", { rating: 3.6 }, 0.85, false],
    ["poor rating", { rating: 3.2 }, 0.5, true],
    ["below 2.5 stars", { stars: 2 }, 0.5, true],
    ["motel", { isMotel: true }, 0.5, true],
    ["unknown rating", { rating: undefined, reviewCount: undefined }, 0.9, false],
    ["high rating from 5 reviews: not enough to earn the full multiplier", { rating: 4.8, reviewCount: 5 }, 0.9, false],
    ["poor rating from 4 reviews: not enough to deprioritize", { rating: 3.3, reviewCount: 4 }, 0.9, false],
    ["rating with no review count", { rating: 4.6, reviewCount: undefined }, 0.9, false],
    ["good rating from exactly 20 reviews", { rating: 4.2, reviewCount: 20 }, 1, false],
    ["poor rating from 20 reviews", { rating: 3.3, reviewCount: 20 }, 0.5, true],
  ])("%s", (_label, over, multiplier, deprioritized) => {
    const s = scoreLead(hotel({ ...over, presence: [presence("dayuse")] }), []);
    expect(s.qualityMultiplier).toBe(multiplier);
    expect(s.deprioritized).toBe(deprioritized);
    expect(s.total).toBe(Math.round(s.raw * multiplier));
    if (deprioritized) expect(s.deprioritizedReason).toBeTruthy();
  });

  it("says why a rating from few reviews does not count", () => {
    const s = scoreLead(hotel({ rating: 4.8, reviewCount: 5, presence: [presence("dayuse")] }), []);
    expect(s.reasons.at(-1)?.reason).toBe("Rated 4.8/5 from only 5 reviews: too few to judge, so treated as unknown until there are 20 (score x0.9)");
    expect(s.explanation).toContain("too few to judge");
  });
});

describe("scoreLead: totals, tiers, segments, explanation", () => {
  it("adds up, tiers, and explains in Jared's order", () => {
    const h = hotel({
      presence: [presence("dayuse", { fromPrice: 89, slots: [slot] }), presence("hotelsbyday")],
      napprStatus: "not_on_nappr",
    });
    const s = scoreLead(h, [contact({ linkedinUrl: "https://www.linkedin.com/in/avery-placeholder" })]);
    expect([s.evidence, s.location, s.relationship]).toEqual([35, 30, 21]);
    expect(s.raw).toBe(86);
    expect(s.total).toBe(86);
    expect(s.tier).toBe("A");
    expect(s.segment).toBe("net_new");
    const sentences = s.explanation.split(/(?<=\.) /);
    expect(sentences[0]).toBe("Sells day rooms on Dayuse (from $89, 10am–3pm).");
    expect(sentences[1]).toMatch(/^Midtown, one of Nappr’s NYC priority zones \(.+ from Times Square/);
    expect(sentences[2]).toBe("Independent hotel: the owner or GM can sign.");
    expect(sentences).toHaveLength(3);
    const signals = s.reasons.map((r) => r.signal);
    expect(signals).toEqual([...signals].sort((a, b) => ["evidence", "location", "relationship", "quality"].indexOf(a) - ["evidence", "location", "relationship", "quality"].indexOf(b)));
    expect(s.reasons.reduce((acc, r) => acc + r.points, 0)).toBe(s.raw);
  });

  it.each([
    ["on Nappr through another site", { napprStatus: "via_aggregator" as const, presence: [presence("dayuse"), presence("nappr")] }, "convert_direct"],
    ["on a competitor only", { presence: [presence("dayuse")] }, "net_new"],
    ["selling direct only", { presence: [presence("direct")] }, "net_new"],
    ["nowhere", {}, "whitespace"],
  ])("segment when %s", (_label, over, segment) => {
    expect(scoreLead(hotel(over), []).segment).toBe(segment);
  });

  it.each([
    ["Dayuse + HotelsByDay + GM in Midtown", { presence: [presence("dayuse"), presence("hotelsbyday")] }, [contact({ linkedinUrl: "https://www.linkedin.com/in/avery-placeholder" })], "A"],
    ["Dayuse only in Midtown, no contact", { presence: [presence("dayuse")] }, [], "B"],
    ["no presence, uptown", { zone: assignZone({ lat: 40.78, lng: -73.98 }) }, [], "C"],
  ])("tier: %s", (_label, over, contacts, tier) => {
    expect(scoreLead(hotel(over), contacts).tier).toBe(tier);
  });

  it("is deterministic", () => {
    const h = hotel({ presence: [presence("dayuse"), presence("byhours")] });
    expect(scoreLead(h, [contact()])).toEqual(scoreLead(h, [contact()]));
  });
});

describe("buildLeads", () => {
  const hotels = [
    hotel({ id: "a", name: "Direct Partner", napprStatus: "direct", presence: [presence("nappr")] }),
    hotel({ id: "b", name: "Converted Candidate", napprStatus: "via_aggregator", presence: [presence("daybreak"), presence("nappr")] }),
    hotel({ id: "c", name: "Dayuse Star", presence: [presence("dayuse"), presence("hotelsbyday")] }),
    hotel({ id: "d", name: "Poor Motel", isMotel: true, presence: [presence("dayuse"), presence("hotelsbyday")] }),
    hotel({ id: "e", name: "Quiet Whitespace", zone: assignZone({ lat: 40.78, lng: -73.98 }) }),
  ];
  const contacts = {
    c: [
      contact({ id: "rev", role: "dorm", title: "Director of Revenue", confidence: 0.9 }),
      contact({ id: "sales", role: "dos", title: "Director of Sales", confidence: 0.7 }),
      contact({ id: "gm", role: "gm", confidence: 0.6 }),
    ],
    b: [contact({ id: "rev-b", role: "dorm", title: "Director of Revenue Management" }), contact({ id: "sales-b", role: "dos", title: "Director of Sales" })],
  };
  const leads = buildLeads(hotels, contacts);

  it("excludes hotels Nappr already has directly and ranks by final score", () => {
    expect(leads.map((l) => l.id)).toEqual(["c", "b", "d", "e"]);
    expect(leads.map((l) => l.rank)).toEqual([1, 2, 3, 4]);
    for (let i = 1; i < leads.length; i++) expect(leads[i - 1].score.total).toBeGreaterThanOrEqual(leads[i].score.total);
  });

  it("keeps deprioritized hotels, ranked by their reduced score", () => {
    const motel = leads.find((l) => l.id === "d");
    expect(motel?.score.deprioritized).toBe(true);
  });

  it("prefers a decision-maker who can be written to over a more senior one who cannot", () => {
    const gm = contact({ id: "gm", role: "gm" });
    const guessedGm = contact({ id: "gm", role: "gm", email: "a.p@hotel.example", emailStatus: "pattern" });
    const sales = contact({ id: "sales", role: "dos", title: "Director of Sales", email: "sales@hotel.example", emailStatus: "verified" });
    const published = contact({ id: "rev", role: "dorm", title: "Director of Revenue", email: "rev@hotel.example", emailStatus: "published" });
    expect(primaryContact([gm, sales])?.id).toBe("sales");
    // A guessed address is not one an approval may send to, so it earns no preference.
    expect(primaryContact([guessedGm, sales])?.id).toBe("sales");
    // Among people who can be written to, seniority decides as before.
    expect(primaryContact([published, sales])?.id).toBe("sales");
    expect(primaryContact([contact({ id: "gm", role: "gm", email: "gm@hotel.example", emailStatus: "published" }), sales])?.id).toBe("gm");
    expect(primaryContact([gm, contact({ id: "sales", role: "dos" })])?.id).toBe("gm");
    expect([gm, guessedGm, sales, published].map(hasSendableEmail)).toEqual([false, false, true, true]);
  });

  it("picks the GM first, then Director of Sales, then Director of Revenue", () => {
    expect(leads.find((l) => l.id === "c")?.primaryContactId).toBe("gm");
    expect(leads.find((l) => l.id === "b")?.primaryContactId).toBe("sales-b");
    expect(leads.find((l) => l.id === "e")?.primaryContactId).toBeUndefined();
  });
});
