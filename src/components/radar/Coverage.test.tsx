import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { RadarResponse } from "@shared/api";
import { overlapColumnLabel, PlatformTable, platformNote } from "./Coverage";

const data = {
  radar: {
    generatedAt: "",
    inventoryMode: "demo",
    platforms: [
      { platform: "nappr", total: 74, notOnNappr: 0, onNapprViaAggregator: 70 },
      { platform: "hotelsbyday", total: 120, notOnNappr: 60, onNapprViaAggregator: 50 },
      { platform: "resortpass", total: 20, notOnNappr: 15, onNapprViaAggregator: 3 },
    ],
    coverage: [],
    gaps: [],
    prices: [],
    slots: [],
  },
  freshness: { snapshotDate: "2026-12-11", capturedAt: "2026-12-11T12:00:00Z", source: "seed" },
  map: [],
} as unknown as RadarResponse;

const table = (showSuppliers: boolean) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <PlatformTable data={data} showSuppliers={showSuppliers} />
    </MemoryRouter>,
  );

describe("coverage", () => {
  it("calls the overlap an overlap with Nappr's public page unless suppliers may be shown", () => {
    expect(overlapColumnLabel(false)).toBe("Also on Nappr");
    expect(overlapColumnLabel(undefined)).toBe("Also on Nappr");
    expect(overlapColumnLabel(true)).toBe("On Nappr via an aggregator");
    const pub = table(false);
    expect(pub).toContain("Also on Nappr");
    expect(pub).not.toMatch(/aggregator/i);
    expect(table(true)).toContain("On Nappr via an aggregator");
  });

  it("describes ResortPass as day rooms without hours, never as passes", () => {
    expect(platformNote("resortpass")).toContain("day rooms; its page shows no hours");
    const h = table(false);
    expect(h).toContain("ResortPass");
    expect(h).not.toMatch(/passes/i);
  });
});
