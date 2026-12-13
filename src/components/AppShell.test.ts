import { describe, expect, it } from "vitest";
import { hashKey } from "@tanstack/react-query";
import { keys, leadsQuery } from "@/api/hooks";
import { parseFilters } from "@/lib/filters";
import { withBrush } from "@/lib/nav";
import { listingsReadText, preloadTarget } from "./AppShell";

describe("data age wording", () => {
  it("reads Data last pulled Dec 11, never Seed data", () => {
    const t = listingsReadText("seed", "2026-12-11", "2026-12-11T12:00:00Z");
    expect(t).toBe("Data last pulled Dec 11");
    expect(listingsReadText("live", "2026-12-11", "2026-12-11T12:00:00Z")).toMatch(/^Data last pulled /);
  });
});

describe("preloading a nav link", () => {
  it("warms the same Leads query the screen reads, brush included", () => {
    const to = withBrush("/leads", "?hours=18-22&tab=map");
    expect(to).toContain("hours=18-22");
    const preload = preloadTarget(to);
    expect(preload.path).toBe("/leads");
    // The screen reads `useLeads(parseFilters(searchParams))`; useLeads uses `leadsQuery`.
    const screen = leadsQuery(parseFilters(new URLSearchParams(to.slice(to.indexOf("?") + 1)))).queryKey;
    expect(hashKey(preload.queryKey!)).toBe(hashKey(screen));
    expect(hashKey(preload.queryKey!)).toBe(hashKey(keys.leads({ hours: "18-22" })));
  });
});
