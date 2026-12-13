import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DeployStatus } from "@shared/api";
import { builtLine, datasetLine, DeployPanel, sourcesLine } from "./DeployStatus";

const NOW = new Date("2026-12-20T12:00:00Z");
const status: DeployStatus = {
  checkedAt: "2026-12-13T12:10:00Z",
  deploy: { context: "production", branch: "main", commit: "207e585aa1b2", id: "d1" },
  dataset: {
    snapshotDate: "2026-12-12",
    capturedAt: "2026-12-12T19:43:48Z",
    hotels: 288,
    leads: 288,
    people: 16,
    peopleHotels: 12,
    trigger: "seed",
    keyless: false,
    sources: [
      { platform: "dayuse", ok: true, readOn: "2026-12-12", via: "fetch" },
      { platform: "byhours", ok: false, readOn: "2026-12-11" },
    ],
  },
  checks: [
    { id: "dataset", ok: true, detail: "288 hotels and 288 leads, read 2026-12-12." },
    { id: "guest_privacy", ok: true, detail: "Checked 16 decision-makers at 12 hotels." },
  ],
  ok: true,
};

describe("This deploy", () => {
  it("says when, from what and for which context it was built", () => {
    expect(builtLine(status, NOW)).toBe("Built Dec 13, 7:10am from main at 207e585 for production.");
    expect(builtLine({ ...status, deploy: { context: "deploy-preview" } }, NOW)).toBe("Built Dec 13, 7:10am for a deploy preview.");
  });

  it("describes the bundled dataset with what each count counts", () => {
    expect(datasetLine(status.dataset)).toBe("Bundled dataset: read Dec 12 by a live crawl, 288 hotels and 288 leads, 16 decision-makers at 12 hotels.");
    expect(sourcesLine(status.dataset)).toBe("Read: Dayuse. Not read: BYHOURS.");
  });

  it("shows each check, and an honest line when there is no record", () => {
    const html = renderToStaticMarkup(<DeployPanel status={status} now={NOW} />);
    expect(html).toContain("2 of 2 checks passed");
    expect(html).toContain("Hotel staff hidden from guests");
    const none = renderToStaticMarkup(<DeployPanel status={null} />);
    expect(none).toContain("No build record here.");
    expect(none).not.toContain("checks passed");
  });
});
