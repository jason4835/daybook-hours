import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { Brief, Run } from "@shared/types";
import { allFromCache, countLabel, historyMetaText, stepCountsText, WeeklyBriefPanel } from "./Runs";

const zero: Brief["counts"] = { newListings: 0, delisted: 0, priceChanges: 0, slotChanges: 0, newDirectSellers: 0, napprLessCompetitive: 0, leadsA: 4, leadsB: 9, gaps: 30 };
const brief = (counts: Brief["counts"]): Brief => ({
  weekOf: "2026-12-07",
  generatedAt: "2026-12-07T12:00:00Z",
  headline: "Twelve hotels in the priority zones sell day rooms Nappr does not show",
  counts,
  topLeads: Array.from({ length: 7 }, (_, i) => ({ hotelId: `h${i}`, name: `Hotel ${i}`, score: 90 - i, zone: "midtown" as const, reason: "" })),
  topAlerts: [],
  summary: "A short summary of the week.",
  generatedBy: "template",
});
const panel = (b: Brief | null | undefined, loading = false) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <WeeklyBriefPanel brief={b} loading={loading} />
    </MemoryRouter>,
  );

describe("weekly brief on Runs", () => {
  it("shows the week, headline and summary, without repeating the leads list", () => {
    const h = panel(brief(zero));
    expect(h).toContain("Week of Dec 7");
    expect(h).toContain("Twelve hotels");
    expect(h).toContain("A short summary of the week.");
    expect(h).not.toMatch(/href="\/leads\/h\d"/);
    expect(h).not.toContain("new listings");
    expect(h).not.toMatch(/slot|dearer|less competitive/i);
  });

  it("has empty and loading states", () => {
    expect(panel(null)).toContain("The first brief is written on Monday at 7am.");
    expect(panel(undefined, true)).toContain("Loading the weekly brief");
  });
});

describe("step counts", () => {
  it("reads as one line of text", () => {
    expect(countLabel("onNappr")).toBe("on Nappr");
    expect(countLabel("tierA")).toBe("tier A");
    expect(countLabel("lookedUp")).toBe("looked up");
    expect(stepCountsText({ listings: 480, hotels: 275, onNappr: 80 })).toBe("480 listings, 275 hotels, 80 on Nappr");
  });
});

describe("history rows", () => {
  const totals = (calls: number, cached: number): Run["totals"] => ({ calls, cached, credits: 0, listings: 0, hotels: 0, leads: 0, alerts: 0 });
  const run = (calls: number, cached: number) => ({ trigger: "seed" as const, totals: totals(calls, cached), keyless: true, startedAt: "2026-12-11T12:00:00Z", endedAt: "2026-12-11T12:00:00.445Z" });

  it("says a run served entirely from cache was rebuilt from cached pages", () => {
    expect(allFromCache(totals(21, 21))).toBe(true);
    expect(historyMetaText(run(21, 21))).toBe("Seed dataset. Rebuilt from cached pages, 0 credits");
  });

  it("keeps the call count for a run that made live calls", () => {
    expect(allFromCache(totals(21, 20))).toBe(false);
    expect(allFromCache(totals(0, 0))).toBe(false);
    expect(historyMetaText(run(21, 20))).toMatch(/^Seed dataset, 21 calls, .*, keyless$/);
  });

  it("names a manual run as a fact, not as the button (which would read as an instruction)", () => {
    const manual = { ...run(21, 20), trigger: "manual" as const, keyless: false };
    expect(historyMetaText(manual)).toMatch(/^Started with Run now, 21 calls, /);
    expect(historyMetaText(manual)).not.toMatch(/^Run now/);
  });
});

describe("About privacy", () => {
  it("does not state how much of Nappr's inventory comes from where", () => {
    const src = readFileSync(new URL("./About.tsx", import.meta.url), "utf8");
    expect(src).not.toContain("Most of that inventory");
    // The requirement table left About for the README; the mapping for daily updates must still be there.
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    expect(readme).toContain("Today: what changed since the last crawl; Runs: the schedule and the weekly brief");
  });
});
