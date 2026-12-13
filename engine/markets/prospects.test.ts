import { describe, expect, it } from "vitest";
const NB = "\u00a0";
import { clockText, listText, mergeSiteHotels, scoreProspect } from "./prospects";

const PHILLY_WORDS = ["philadelphia", "philly", "phl"];

describe("mergeSiteHotels", () => {
  it("merges one hotel across sites, with or without the city in its name", () => {
    const groups = mergeSiteHotels(
      [
        { site: "dayuse", hotel: { n: "Sonesta Philadelphia Rittenhouse Square" } },
        { site: "daybreak", hotel: { n: "Sonesta Rittenhouse Square" } },
        { site: "resortpass", hotel: { n: "The Inn at Penn, a Hilton Hotel" } },
        { site: "hotelsbyday", hotel: { n: "The Inn at Penn, a Hilton Hotel" } },
      ],
      PHILLY_WORDS,
    );
    expect(groups.map((g) => g.map((m) => m.site))).toEqual([["dayuse", "daybreak"], ["hotelsbyday", "resortpass"]]);
  });

  it("keeps different hotels of one brand apart, and folds one site's twin cards into one", () => {
    const groups = mergeSiteHotels(
      [
        { site: "dayuse", hotel: { n: "Hampton Inn Philadelphia Center City" } },
        { site: "daybreak", hotel: { n: "Hampton Inn Philadelphia Airport" } },
        { site: "dayuse", hotel: { n: "Hampton Inn Center City", h: ["10:00-14:00"] } },
      ],
      PHILLY_WORDS,
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(1);
    expect(groups[0][0].hotel.h).toEqual(["10:00-14:00"]);
  });

  it("uses coordinates when both cards have them", () => {
    const groups = mergeSiteHotels(
      [
        { site: "dayuse", hotel: { n: "Aloft Philadelphia Downtown", la: 39.9522, lo: -75.1626 } },
        { site: "daybreak", hotel: { n: "Aloft Philadelphia Downtown", la: 40.2, lo: -75.6 } },
      ],
      PHILLY_WORDS,
    );
    expect(groups).toHaveLength(2);
  });
});

describe("scoreProspect", () => {
  const base = { marketName: "Philadelphia", onNappr: "no" as const };

  it("scores sites, hours, rating and price, and gives the reasons most important first", () => {
    const { score, reasons } = scoreProspect({
      ...base,
      sites: ["dayuse", "daybreak", "resortpass"],
      windows: ["09:00-17:00", "13:00-21:00"],
      rating: 4.5,
      reviewCount: 999,
      prices: [119, 99.5],
    });
    // 35 sites + 25 hours + 9 rating + 8 reviews + 15 price
    expect(score).toBe(92);
    expect(reasons).toEqual([
      "Sells day rooms on 3 sites: Dayuse, DayBreakHotels and ResortPass.",
      `Hours on offer run from 9am to 9pm, a 12${NB}h span.`,
      "Rated 4.5 out of 5 from 999 reviews.",
      "Shows a price: from $99.50.",
      "Not on Nappr’s public page.",
    ]);
  });

  it("gives a bare listing a low score and says what is missing", () => {
    const { score, reasons } = scoreProspect({ ...base, sites: ["hotelsbyday"], windows: [], prices: [] });
    expect(score).toBe(15);
    expect(reasons).toEqual(["Sells day rooms on HotelsByDay only.", "No hours shown on its listings.", "Not on Nappr’s public page."]);
  });

  it("halves the score of a hotel already on Nappr and says so first", () => {
    const off = scoreProspect({ ...base, sites: ["dayuse", "daybreak"], windows: ["10:00-16:00"], prices: [90] });
    const on = scoreProspect({ ...base, onNappr: "yes", sites: ["dayuse", "daybreak"], windows: ["10:00-16:00"], prices: [90] });
    expect(on.score).toBe(Math.round(off.score / 2));
    expect(on.reasons[0]).toBe("Already on Nappr’s public page, so it ranks below hotels that are not.");
  });

  it("says when Nappr's page was not read", () => {
    const { reasons } = scoreProspect({ ...base, onNappr: "unknown", sites: ["dayuse"], windows: [], prices: [] });
    expect(reasons.at(-1)).toBe("Nappr’s page for Philadelphia was not read, so whether it is on Nappr is unknown.");
  });

  it("never claims more than the listings show", () => {
    const { reasons } = scoreProspect({ ...base, sites: ["dayuse", "daybreak", "byhours", "resortpass", "hotelsbyday"], windows: ["00:00-24:00"], rating: 5, reviewCount: 100000, prices: [50] });
    for (const r of reasons) expect(r).not.toMatch(/unsold|empty|demand|revenue|best|quality/i);
  });
});

describe("wording helpers", () => {
  it("writes clock times and lists plainly", () => {
    expect(clockText(9 * 60)).toBe("9am");
    expect(clockText(14 * 60 + 30)).toBe("2:30pm");
    expect(clockText(0)).toBe("midnight");
    expect(clockText(12 * 60)).toBe("noon");
    expect(clockText(24 * 60)).toBe("midnight");
    expect(listText(["A", "B", "C"])).toBe("A, B and C");
    expect(listText(["A"])).toBe("A");
  });
});
