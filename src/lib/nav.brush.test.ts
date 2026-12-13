import { describe, expect, it } from "vitest";
import { NAV, paletteLinks, withBrush } from "./nav";

describe("the hour brush survives navigation", () => {
  const here = "?hours=18-22&tab=map&zone=penn";

  it("links to Today, Leads and Radar keep ?hours= and nothing else from the current page", () => {
    const to = Object.fromEntries(NAV.map((n) => [n.label, withBrush(n.to, here)]));
    expect(to.Today).toBe("/?hours=18-22");
    expect(to.Leads).toBe("/leads?hours=18-22");
    expect(to.Radar).toBe("/radar?hours=18-22");
  });

  it("links to Runs, Settings and About do not carry it", () => {
    const to = Object.fromEntries(NAV.map((n) => [n.label, withBrush(n.to, here)]));
    expect(to.Runs).toBe("/runs");
    expect(to.Settings).toBe("/settings");
    expect(to.About).toBe("/about");
  });

  it("palette views keep it, unless the view sets its own hours", () => {
    const links = Object.fromEntries(paletteLinks(false).map((l) => [l.label, withBrush(l.to, here)]));
    expect(links["Open the market clock"]).toBe("/radar?tab=clock&hours=18-22");
    expect(links["Radar · Prices"]).toBe("/radar?tab=prices&hours=18-22");
    expect(links["Hotels that would fill early mornings (6am to 9am)"]).toBe("/leads?hours=6-9");
  });

  it("lead links keep it, and nothing changes without a valid brush", () => {
    expect(withBrush("/leads/abc", here)).toBe("/leads/abc?hours=18-22");
    expect(withBrush("/leads", "")).toBe("/leads");
    expect(withBrush("/leads", "?hours=22-18")).toBe("/leads");
    expect(withBrush("/radar", new URLSearchParams("hours=6-9"))).toBe("/radar?hours=6-9");
    expect(withBrush("/leadsx", here)).toBe("/leadsx");
  });
});
