import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { PlatformId } from "@shared/types";
import { contrast } from "./contrast";
import { barTextDark, googleHotelsLine, pausedDataText, platformLabel, sourceLines, sourcesIntro, type SourceReads } from "./platform";

const reads: SourceReads = {
  dayuse: { readOn: "2026-12-11", ok: true, via: "fetch" },
  hotelsbyday: { readOn: "2026-12-11", ok: true, via: "saved" },
  byhours: { readOn: "2026-12-12", ok: true, via: "browser" },
  daybreak: { readOn: "2026-12-11", ok: false, via: "fetch" },
  resortpass: { readOn: "2026-12-11", ok: true, via: "fetch" },
  nappr: { readOn: "2026-12-11", ok: true, via: "saved" },
  // direct: no entry
};
const line = (name: string, s: SourceReads | undefined = reads) => sourceLines(s).find((l) => l.name === name)!;

describe("sources table from freshness.sources", () => {
  it("reports a saved page as saved, with its own date", () => {
    expect(line("HotelsByDay").how).toBe("Saved page of Dec 11 (String Browser when a key is set)");
    expect(line("HotelsByDay").status).toBe("saved");
    expect(line("Nappr (public)").how).not.toMatch(/stealth/i);
  });

  it("reports String Browser only when it ran", () => {
    expect(line("BYHOURS").how).toBe("String Browser (stealth), read Dec 12");
  });

  it("reports a fetch with its read date", () => {
    expect(line("Dayuse").how).toBe("String Fetch of the public New York search pages, read Dec 11");
  });

  it("says a failed or missing source was not read", () => {
    expect(line("DayBreakHotels").how).toBe("Not read in the latest crawl");
    expect(line("Hotel websites and search").how).toBe("Not read in the latest crawl");
  });

  it("says Google Hotels was read only when the dataset holds Google rows, and with their date", () => {
    for (const s of [reads, undefined]) {
      expect(line("Google Hotels", s)).toMatchObject({ how: "String site integration: not in this dataset", status: "missing" });
    }
    const read = sourceLines(reads, { hotels: 43, readOn: "2026-12-12" }).find((l) => l.name === "Google Hotels")!;
    expect(read).toMatchObject({ how: "String site integration, read Dec 12; 43 hotels in this dataset", status: "integration" });
    expect(googleHotelsLine({ hotels: 0, readOn: "" }).status).toBe("missing");
    // The intro counts the crawled sites only, with or without Google.
    expect(sourcesIntro(reads)).not.toMatch(/Google/);
  });

  it("falls back to neutral wording with no dates when sources is absent", () => {
    for (const l of sourceLines(undefined)) {
      expect(l.how).not.toMatch(/Dec|saved|stealth|Not read/i);
    }
    expect(sourcesIntro(undefined)).toBe("Every source below is read through String.");
  });

  it("builds the intro from the same data", () => {
    expect(sourcesIntro(reads)).toBe(
      "2 of the 7 sources below were read from a saved public page, because String Browser runs only when a key is set; 3 were read live through String; 2 were not read in the latest crawl.",
    );
    const allLive: SourceReads = Object.fromEntries(
      (["dayuse", "hotelsbyday", "byhours", "daybreak", "resortpass", "nappr", "direct"] as const).map((p) => [p, { readOn: "2026-12-12", ok: true, via: "fetch" as const }]),
    );
    expect(sourcesIntro(allLive)).toBe("All 7 sources below were read live through String.");
  });

  it("never calls ResortPass passes", () => {
    expect(platformLabel("resortpass")).toBe("ResortPass");
    for (const s of [reads, undefined]) for (const l of sourceLines(s)) expect(`${l.name} ${l.how} ${l.yields}`).not.toMatch(/passes/i);
    expect(line("ResortPass").yields).toContain("its page shows no hours");
  });
});

describe("text on a platform's bar", () => {
  const css = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");
  const hex = (name: string) => new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css)?.[1];

  it("reaches 4.5:1 against every --color-p-* bar", () => {
    const ink = hex("ink");
    expect(ink).toBeDefined();
    const bars = [...css.matchAll(/--color-p-([a-z]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => ({ p: m[1], bg: m[2] }));
    expect(bars.length).toBeGreaterThanOrEqual(7);
    for (const { p, bg } of bars) {
      const text = barTextDark(p as PlatformId) ? ink! : "#ffffff";
      expect({ p, ratio: Number(contrast(text, bg).toFixed(2)) }).toEqual({ p, ratio: expect.toSatisfy((r: number) => r >= 4.5) });
    }
  });
});

describe("pausedDataText", () => {
  it("names the bundled reading and its date, or the last crawl, in place of a next-crawl time", () => {
    expect(pausedDataText({ source: "seed", snapshotDate: "2026-12-11", capturedAt: "2026-12-11T11:00:00Z" })).toBe("data is the bundled reading of Dec 11");
    expect(pausedDataText({ source: "live", snapshotDate: "2026-12-12", capturedAt: "2026-12-12T11:00:00Z" })).toMatch(/^data is from the last crawl, /);
    expect(pausedDataText(undefined)).toBe("data stays as last read");
  });
});
