import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #22: below 1280 px the list is a page Back returns to by the window's scroll position, on a freshly mounted list.
// Rows that skip layout there count as their 96 px placeholder, so the tapped row came back far from where it was.
describe("lead rows", () => {
  const src = readFileSync(fileURLToPath(new URL("./Leads.tsx", import.meta.url)), "utf8");

  it("skip layout off screen only in the split view", () => {
    const uses = src.match(/\S*\[content-visibility:auto\]/g) ?? [];
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/(^|")xl:\[content-visibility:auto\]$/);
    for (const u of src.match(/\S*\[contain-intrinsic-size:[^\]]*\]/g) ?? []) expect(u.startsWith("xl:")).toBe(true);
  });
});
