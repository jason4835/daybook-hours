import { describe, expect, it } from "vitest";
import { contrast } from "./contrast";

describe("contrast", () => {
  it("matches the WCAG reference values", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBe(1);
    // #767676 on white is the usual "just passes AA" grey (4.54:1).
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });
});
