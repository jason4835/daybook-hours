import { describe, expect, it } from "vitest";
import type { LeadRow } from "@shared/api";
import type { PlatformId } from "@shared/types";
import { PLATFORMS } from "@shared/constants";
import { rangeMask } from "@shared/hours";
import {
  napprTip,
  priceTip,
  rankTip,
  ratingTip,
  rowTips,
  scoreTip,
  siteChipTip,
  siteChipTips,
  starsTip,
  stripTip,
  zoneTip,
} from "./rowTips";

const NB = " ";
const SITE_NAMES = ["Dayuse", "HotelsByDay", "BYHOURS", "DayBreakHotels", "ResortPass"];

function row(over: Partial<LeadRow> = {}): LeadRow {
  return {
    id: "h1",
    rank: 3,
    name: "Hotel One",
    zone: "midtown",
    zoneLabel: "Midtown",
    independent: true,
    napprStatus: "not_on_nappr",
    platforms: ["dayuse", "direct"],
    sellsDirect: true,
    score: 72,
    evidence: 30,
    location: 22,
    relationship: 20,
    tier: "B",
    segment: "net_new",
    deprioritized: false,
    stars: 4,
    rating: 4.31,
    reviewCount: 1234,
    fromPrice: 260,
    slots: [
      { platform: "dayuse", start: "10:00", end: "16:00" },
      { platform: "dayuse", start: "11:00", end: "15:00" },
      { platform: "direct", start: "09:00", end: "17:00" },
    ],
    hasEmail: false,
    hasLinkedin: false,
    outreachStatus: "none",
    ...over,
  } as LeadRow;
}

const strip = (r: LeadRow) => {
  const map = new Map<string, { platform: LeadRow["slots"][number]["platform"]; slots: { start: string; end: string }[] }>();
  for (const s of r.slots) {
    const x = map.get(s.platform) ?? { platform: s.platform, slots: [] };
    x.slots.push({ start: s.start, end: s.end });
    map.set(s.platform, x);
  }
  return [...map.values()];
};

describe("row tips: small facts", () => {
  it("rank says it is by score among all leads", () => {
    expect(rankTip(3)).toBe("Rank 3 by score among all leads.");
  });

  it("zone: a priority zone, and one outside them", () => {
    expect(zoneTip({ zone: "midtown", zoneLabel: "Midtown" })).toBe("Midtown, one of Nappr’s priority zones.");
    expect(zoneTip({ zone: "brooklyn", zoneLabel: "Brooklyn" })).toBe(
      "Brooklyn: outside Nappr’s priority zones (Midtown, Penn Station, Financial District, JFK and LaGuardia).",
    );
  });

  it("class, rating and price, with a non-breaking space before units", () => {
    expect(starsTip(4)).toBe(`Hotel class: 4${NB}stars.`);
    expect(starsTip(3.4)).toBe(`Hotel class: 3.5${NB}stars.`);
    expect(starsTip(1)).toBe(`Hotel class: 1${NB}star.`);
    expect(ratingTip(4.31, 1234)).toBe(`Guest rating: 4.3 out of 5, from 1,234${NB}reviews.`);
    expect(ratingTip(4.3)).toBe("Guest rating: 4.3 out of 5.");
    expect(priceTip(260)).toBe("Lowest day-room price listed for this hotel on any site: $260.");
  });

  it("claims no value the row does not have", () => {
    expect(starsTip(undefined)).toBeUndefined();
    expect(starsTip(0)).toBeUndefined();
    expect(ratingTip(undefined)).toBeUndefined();
    expect(priceTip(undefined)).toBeUndefined();
    const t = rowTips(row({ stars: undefined, rating: undefined, reviewCount: undefined, fromPrice: undefined }));
    expect(t.stars).toBeUndefined();
    expect(t.rating).toBeUndefined();
    expect(t.price).toBeUndefined();
    const all = [t.rank, t.zone, t.score, stripTip([]), ...Object.values(t.chips), t.nappr(false)].join(" ");
    expect(all).not.toMatch(/star|rating|\$/i);
  });
});

describe("row tips: score", () => {
  it("names the three signals with points out of each maximum and what each measures", () => {
    const t = scoreTip(72, { evidence: 30, location: 22, relationship: 20 });
    expect(t.split("\n")).toEqual([
      "Lead score: 72 of 100.",
      `Day-use evidence: 30 of 45${NB}points. Does the hotel already sell, or look receptive to, daytime stays?`,
      `Location and demand: 22 of 30${NB}points. Is it where daytime demand is?`,
      `Direct relationship: 20 of 25${NB}points. How likely is a direct deal with the decision-maker?`,
    ]);
  });

  it("adds the quality gate when the score was reduced", () => {
    const t = scoreTip(36, { evidence: 30, location: 22, relationship: 20 });
    expect(t).toContain("Quality gate: the score is multiplied by 0.50.");
  });
});

describe("row tips: Nappr badge", () => {
  it("not on Nappr, selling elsewhere: a hotel to sign", () => {
    expect(napprTip({ status: "not_on_nappr", platforms: ["dayuse", "byhours"], demo: false })).toBe(
      "Sells day rooms on other sites but is not on Nappr: a hotel to sign.",
    );
    expect(napprTip({ status: "not_on_nappr", platforms: ["dayuse"], demo: false })).toBe("Sells day rooms on another site but is not on Nappr: a hotel to sign.");
  });

  it("in demo mode limits the claim to Nappr’s public page", () => {
    const t = napprTip({ status: "not_on_nappr", platforms: ["dayuse"], demo: true });
    expect(t).toBe("Sells day rooms on another site but is not on Nappr’s public New York page: a hotel to sign. In demo mode that page is Daybook’s only Nappr source.");
  });

  it("not on Nappr and no sales found elsewhere", () => {
    expect(napprTip({ status: "not_on_nappr", platforms: [], demo: false })).toBe("Not on Nappr, and no day-room sales found on other sites yet.");
  });

  it("via an aggregator: names no site for a guest session (no via)", () => {
    const t = napprTip({ status: "via_aggregator", platforms: ["nappr", "hotelsbyday", "byhours"], demo: true });
    expect(t).toBe("Nappr lists this hotel through another booking site, not directly: a candidate for a direct deal.");
    for (const name of SITE_NAMES) expect(t).not.toContain(name);
    // The whole row's tips name no supplier either (chips name the sites the hotel sells on, which is public).
    const r = row({ napprStatus: "via_aggregator", napprVia: undefined, platforms: ["nappr", "hotelsbyday", "dayuse"] });
    for (const name of SITE_NAMES) expect(rowTips(r).nappr(false)).not.toContain(name);
  });

  it.each((Object.keys(PLATFORMS) as PlatformId[]).filter((p) => p !== "nappr" && p !== "direct"))("names the supplying site when the signed-in session has via (%s)", (via) => {
    expect(napprTip({ status: "via_aggregator", via, platforms: ["nappr", via], demo: false })).toBe(
      `Nappr lists this hotel through ${PLATFORMS[via].label}, not directly: a candidate for a direct deal.`,
    );
  });

  it("direct", () => {
    expect(napprTip({ status: "direct", platforms: ["nappr"], demo: false })).toBe("Nappr sells this hotel directly, with no booking site in between.");
  });
});

describe("row tips: site chips", () => {
  it("filled chips say the site sells day rooms, with the hours there", () => {
    expect(siteChipTip("dayuse", true, [{ start: "10:00", end: "16:00" }, { start: "11:00", end: "15:00" }])).toBe(
      "Dayuse: sells day rooms for this hotel, 10am–4pm, 11am–3pm.",
    );
    expect(siteChipTip("direct", true, [{ start: "09:00", end: "17:00" }])).toBe("Hotel direct: sells day rooms on its own website, 9am–5pm.");
    expect(siteChipTip("resortpass", true)).toBe("ResortPass: sells day rooms for this hotel; its page shows no hours.");
    expect(siteChipTip("byhours", true)).toBe("BYHOURS: sells day rooms for this hotel; no hours listed.");
  });

  it("outlined chips say the hotel is not listed there", () => {
    expect(siteChipTip("daybreak", false)).toBe("DayBreakHotels: not listed there.");
    expect(siteChipTip("direct", false)).toBe("Hotel direct: no day-room offer found on the hotel’s own website.");
  });

  it("one tip per chip, Nappr excluded", () => {
    const t = siteChipTips(row());
    expect(Object.keys(t)).toEqual(["dayuse", "hotelsbyday", "byhours", "daybreak", "resortpass", "direct"]);
    expect(t.dayuse).toBe("Dayuse: sells day rooms for this hotel, 10am–4pm, 11am–3pm.");
    expect(t.hotelsbyday).toBe("HotelsByDay: not listed there.");
  });
});

describe("row tips: day strip", () => {
  it("says what the strip is, then this hotel’s lines", () => {
    const r = row();
    expect(stripTip(strip(r)).split("\n")).toEqual([
      "The day from 6am to midnight. Each line is one site, drawn across the hours it sells a day room.",
      "Dayuse 10am–4pm, 11am–3pm; Hotel direct 9am–5pm.",
    ]);
  });

  it("with no hours", () => {
    expect(stripTip([])).toContain("No hours listed on any site.");
  });

  it("keeps the brush and reply wording", () => {
    const t = stripTip(strip(row()), { fromHour: 18, toHour: 22 }, rangeMask(7, 10));
    expect(t.split("\n")[2]).toBe("Brushed hours: 6pm to 10pm. Offered in a reply: 7am to 10am.");
  });

  it("never calls hours unsold or empty", () => {
    const t = rowTips(row());
    const all = [t.rank, t.zone, t.stars, t.rating, t.price, t.score, stripTip(strip(row()), { fromHour: 18, toHour: 22 }), ...Object.values(t.chips), t.nappr(true)].join(" ");
    expect(all).not.toMatch(/unsold|empty/i);
    // Ranges use an en dash, never a hyphen between times.
    expect(all).not.toMatch(/\d(am|pm)-\d/);
  });
});
