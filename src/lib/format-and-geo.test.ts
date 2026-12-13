/** Number and text formatting used across the screens, and the priority-zone outlines drawn on the map. */
import { describe, expect, it } from "vitest";
import { ZONE_GEO } from "@shared/constants";
import { cn, count, gmailComposeUrl, hostOf, mailtoUrl, money, pct, plural, rating, wordCount } from "./format";
import { hasModifier, isTypingTarget } from "./keys";
import { circleRing, priorityZoneFeatures } from "./zonesGeo";

describe("format", () => {
  it("joins class names, skipping empty parts", () => {
    expect(cn("a", false, null, undefined, "", "b")).toBe("a b");
  });

  it("formats money in dollars, with cents on request, other currencies as given, and a dash for nothing", () => {
    expect(money(89.6)).toBe("$90");
    expect(money(89.6, { cents: true })).toBe("$89.60");
    expect(money(89, { currency: "EUR" })).toBe("€89");
    expect(money(89.5, { currency: "EUR", cents: true })).toBe("€89.50");
    expect(money(89, { currency: "USD" })).toBe("$89");
    expect(money(undefined)).toBe("—");
    expect(money(null)).toBe("—");
    expect(money(Number.NaN)).toBe("—");
  });

  it("formats counts and plurals", () => {
    expect(count(12345)).toBe("12,345");
    expect(count(undefined)).toBe("—");
    expect(count(Number.POSITIVE_INFINITY)).toBe("—");
    expect(plural(1, "hotel")).toBe("1 hotel");
    expect(plural(2, "hotel")).toBe("2 hotels");
    expect(plural(2, "city", "cities")).toBe("2 cities");
  });

  it("formats percentages with a true minus sign, and a plus sign only on request", () => {
    expect(pct(12.34)).toBe("12.3%");
    expect(pct(12)).toBe("12%");
    expect(pct(-4.26)).toBe("−4.3%");
    expect(pct(5, { sign: true })).toBe("+5%");
    expect(pct(-5, { sign: true })).toBe("−5%");
    expect(pct(0, { sign: true })).toBe("0%");
    expect(pct(null)).toBe("—");
  });

  it("formats a rating to one decimal, or nothing", () => {
    expect(rating(4.25)).toBe("4.3");
    expect(rating(undefined)).toBe("");
    expect(rating(Number.NaN)).toBe("");
  });

  it("counts words", () => {
    expect(wordCount("  one two\nthree  ")).toBe(3);
    expect(wordCount("   ")).toBe(0);
  });

  it("names a link by its host, and keeps text that is not a URL", () => {
    expect(hostOf("https://www.dayuse.com/hotels/x")).toBe("dayuse.com");
    expect(hostOf("not a url")).toBe("not a url");
  });

  it("builds a Gmail draft link and a mailto link, with or without a recipient", () => {
    const gmail = new URL(gmailComposeUrl("jane@aliz.example", "Day rooms", "Hi Jane,\n\nBody"));
    expect(gmail.searchParams.get("to")).toBe("jane@aliz.example");
    expect(gmail.searchParams.get("su")).toBe("Day rooms");
    expect(gmail.searchParams.get("body")).toBe("Hi Jane,\n\nBody");
    expect(new URL(gmailComposeUrl(undefined, "s", "b")).searchParams.has("to")).toBe(false);
    expect(mailtoUrl("jane@aliz.example", "A & B", "x y")).toBe("mailto:jane%40aliz.example?subject=A%20%26%20B&body=x%20y");
    expect(mailtoUrl(undefined, "s", "b")).toBe("mailto:?subject=s&body=b");
  });
});

describe("keys", () => {
  it("is not typing without a target", () => {
    expect(isTypingTarget(null)).toBe(false);
  });

  it("knows the modifier keys", () => {
    expect(hasModifier({ metaKey: true, ctrlKey: false, altKey: false } as KeyboardEvent)).toBe(true);
    expect(hasModifier({ metaKey: false, ctrlKey: false, altKey: true } as KeyboardEvent)).toBe(true);
    expect(hasModifier({ metaKey: false, ctrlKey: false, altKey: false } as KeyboardEvent)).toBe(false);
  });
});

describe("zone outlines", () => {
  it("draws a closed circle of the given radius", () => {
    const ring = circleRing(40.75, -73.99, 1000, 8);
    expect(ring).toHaveLength(9);
    expect(ring[0]).toEqual(ring[8]);
    // East of the centre by about 1 km at this latitude, and north by about 1 km a quarter turn later.
    expect(ring[0][0] - -73.99).toBeCloseTo(1000 / (111_320 * Math.cos((40.75 * Math.PI) / 180)), 5);
    expect(ring[2][1] - 40.75).toBeCloseTo(1000 / 111_320, 5);
  });

  it("outlines the five priority zones as closed polygons from the shared geometry", () => {
    const { features } = priorityZoneFeatures();
    expect(features.map((f) => f.properties.id)).toEqual(["midtown", "penn", "fidi", "jfk", "lga"]);
    for (const f of features) {
      const [ring] = f.geometry.coordinates;
      expect(ring[0]).toEqual(ring.at(-1));
    }
    const midtown = features[0].geometry.coordinates[0];
    expect(midtown[0][1]).toBe(ZONE_GEO.midtown.latMin);
    expect(midtown[2][1]).toBe(ZONE_GEO.midtown.latMax);
  });
});
