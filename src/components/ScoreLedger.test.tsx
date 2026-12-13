import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ScoreReason } from "@shared/types";
import { groupReviewCounts, QualityGate, SignalLedger, signedPoints, spokenPoints, walkOrDistance } from "./ScoreLedger";

const reasons: ScoreReason[] = [
  { signal: "evidence", points: 25, reason: "Sells day rooms on Dayuse (from $299, 10am–4pm)", sourceUrl: "https://example.com/a" },
  { signal: "evidence", points: -3, reason: "Already on Nappr’s public page", sourceUrl: "https://example.com/b" },
  { signal: "location", points: 30, reason: "Midtown, one of Nappr’s NYC priority zones" },
  { signal: "quality", points: 0, reason: "Meets the quality bar: 5 stars, rated 4.3/5 from 2523 reviews" },
];

describe("ScoreLedger", () => {
  it("signs points with a real minus and speaks them in words", () => {
    expect(signedPoints(25)).toBe("+25");
    expect(signedPoints(-3)).toBe("−3");
    expect(signedPoints(0)).toBe("0");
    expect(spokenPoints(-3)).toBe("minus 3 points");
    expect(spokenPoints(1)).toBe("plus 1 point");
  });

  it("groups review counts for display only", () => {
    expect(groupReviewCounts("rated 4.3/5 from 2523 reviews")).toBe("rated 4.3/5 from 2,523 reviews");
    expect(groupReviewCounts("from 194 reviews")).toBe("from 194 reviews");
  });

  it("renders one h3 per signal, a list of reasons, the deduction in the bad tone and an empty group line", () => {
    const html = renderToStaticMarkup(<SignalLedger reasons={reasons} points={{ evidence: 22, location: 30, relationship: 0 }} />);
    expect(html.match(/<h3/g)?.length).toBe(3);
    expect(html).toContain("minus 3 points");
    expect(html).toContain("text-bad");
    expect(html).toContain("No points from this signal.");
    expect(html).toContain("(opens in a new tab)");
    expect(html).toContain('<span class="text-ink-2">(from $299, 10am–4pm)</span>');
  });

  it("shows Passed or the multiplier on the quality gate", () => {
    expect(renderToStaticMarkup(<QualityGate reasons={reasons} multiplier={1} />)).toContain("Passed");
    const reduced = renderToStaticMarkup(<QualityGate reasons={reasons} multiplier={0.5} />);
    expect(reduced).toContain("Score × 0.50");
    expect(reduced).toContain("2,523 reviews");
  });

  it("says distance as a walk up to 20 minutes, then in kilometres", () => {
    expect(walkOrDistance(30)).toBe("about 1 min walk");
    expect(walkOrDistance(450)).toBe("about 6 min walk");
    expect(walkOrDistance(1600)).toBe("about 20 min walk");
    expect(walkOrDistance(15200)).toBe("15.2 km away");
  });

  it("lists the nearest places inside the Location signal, nearest first, three at most", () => {
    const anchors = [
      { kind: "airport", name: "JFK", distanceM: 18000 },
      { kind: "transit", name: "Penn Station", distanceM: 450 },
      { kind: "business", name: "Midtown", distanceM: 300 },
      { kind: "tourist", name: "Times Square", distanceM: 900 },
    ] as never;
    const html = renderToStaticMarkup(<SignalLedger reasons={reasons} points={{ evidence: 22, location: 30, relationship: 0 }} anchors={anchors} />);
    expect(html.indexOf("Midtown")).toBeLessThan(html.indexOf("Penn Station"));
    expect(html).toContain("business district, about 4 min walk");
    // A place whose name already says what it is does not say it twice.
    const named = renderToStaticMarkup(<SignalLedger reasons={reasons} points={{ evidence: 22, location: 30, relationship: 0 }} anchors={[{ kind: "business", name: "Midtown business district", distanceM: 300 }] as never} />);
    expect(named.replace(/<[^>]+>/g, "")).toContain("Midtown business district, about 4 min walk");
    expect(html).toContain("transit, about 6 min walk");
    expect(html).not.toContain("JFK");
    expect(html.match(/<h3/g)?.length).toBe(3);
  });
});
