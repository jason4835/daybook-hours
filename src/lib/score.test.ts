import { describe, expect, it } from "vitest";
import { describeScore, impliedMultiplier, scoreSegments, tierFor } from "./score";

describe("three-signal score segments", () => {
  it("sizes segments to 45 / 30 / 25 in fixed order", () => {
    const s = scoreSegments({ evidence: 0, location: 0, relationship: 0 });
    expect(s.map((x) => x.signal)).toEqual(["evidence", "location", "relationship"]);
    expect(s.map((x) => x.size)).toEqual([45, 30, 25]);
    expect(s.map((x) => x.offset)).toEqual([0, 45, 75]);
  });
  it("fills each segment to its points", () => {
    const s = scoreSegments({ evidence: 35, location: 30, relationship: 12.5 });
    expect(s[0].fill).toBeCloseTo(35 / 45);
    expect(s[1].fill).toBe(1);
    expect(s[2].fill).toBe(0.5);
  });
  it("clamps out-of-range points", () => {
    const s = scoreSegments({ evidence: 60, location: -3, relationship: Number.NaN });
    expect(s.map((x) => x.fill)).toEqual([1, 0, 0]);
  });
  it("recovers the quality multiplier from a row", () => {
    expect(impliedMultiplier(41, { evidence: 25, location: 30, relationship: 27 })).toBe(0.5);
    expect(impliedMultiplier(82, { evidence: 35, location: 30, relationship: 17 })).toBe(1);
    expect(impliedMultiplier(0, { evidence: 0, location: 0, relationship: 0 })).toBe(1);
  });
  it("tiers at 75 and 55", () => {
    expect(tierFor(75)).toBe("A");
    expect(tierFor(74)).toBe("B");
    expect(tierFor(55)).toBe("B");
    expect(tierFor(54)).toBe("C");
  });
  it("describes the score in words", () => {
    expect(describeScore(82, { evidence: 35, location: 30, relationship: 17 })).toBe(
      "Score 82 of 100. Day-use evidence 35 of 45; Location and demand 30 of 30; Direct relationship 17 of 25.",
    );
  });
});
