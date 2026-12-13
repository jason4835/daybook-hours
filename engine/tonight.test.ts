import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import seed from "../seed/seed.json";
import type { StringCall } from "../shared/types";
import { tonightMarket } from "./radar";
import { spawnSync } from "node:child_process";
import { datasetWithTonight, overnightScriptMode, runTonightOnly } from "./tonight";
import type { Dataset, StringClient } from "./types";
import { fixtureOrEmpty, hasFixture } from "./fixture-files.test-helper";
const HAS_PAGES = hasFixture("googlehotels-hotel.json");

const dataset = seed as unknown as Dataset;
// One real googlehotels/hotel answer for five properties Google matched to seed leads (fixtures/googlehotels-hotel.json).
const probe = JSON.parse(fixtureOrEmpty("googlehotels-hotel.json") || '{"data":[]}') as { data: unknown[] };
const NOW = new Date("2026-12-12T22:48:00.000Z"); // 5:48pm in New York

function fakeString(hasKey: boolean) {
  const listeners = new Set<(c: StringCall) => void>();
  const asked: { items: string[]; checkIn: string; checkOut: string }[] = [];
  const string = {
    hasKey,
    onCall(fn: (c: StringCall) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async integration(site: string, action: string, body: { items: string[]; checkIn: string; checkOut: string }) {
      asked.push(body);
      const call: StringCall = { id: "c1", at: NOW.toISOString(), surface: "integration", target: `${site}/${action}`, ok: true, ms: 1, cached: false, keyless: false, credits: 5 };
      for (const fn of listeners) fn(call);
      return { ok: true, status: 200, data: probe.data, cached: false, ms: 1 };
    },
  } as unknown as StringClient;
  return { string, asked };
}

describe("scripts/overnight.ts flags", () => {
  it("does nothing unless the user picks --dry-run or --write", () => {
    expect(overnightScriptMode({})).toBeUndefined();
    expect(overnightScriptMode({ write: false, dryRun: false })).toBeUndefined();
    expect(overnightScriptMode({ write: true, dryRun: true })).toBeUndefined();
    expect(overnightScriptMode({ dryRun: true })).toBe("dry-run");
    expect(overnightScriptMode({ write: true })).toBe("write");
  });

  it("run with no flag, prints the usage and stops before reading the key or the dataset", () => {
    // A missing --in file would throw if the script went on to read it, so a clean usage exit shows it stopped first.
    const res = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/overnight.ts", "--in", "no-such-file.json"], {
      encoding: "utf8",
      env: { ...process.env, STRING_API_KEY: "" },
      timeout: 60_000,
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Choose one: --dry-run");
    expect(res.stdout).not.toContain("String calls");
  }, 60_000);
});

describe("the overnight step on its own (scripts/overnight.ts)", () => {
  it.skipIf(!HAS_PAGES)("is skipped without a key, writes no rate, and still logs the run", async () => {
    const { string, asked } = fakeString(false);
    const { dataset: next, run } = await runTonightOnly(string, dataset, { now: () => NOW });
    expect(asked).toEqual([]);
    expect(run).toMatchObject({ trigger: "cli", status: "done", keyless: true, steps: [{ id: "overnight", source: "google", status: "skipped", skippedReason: "Needs STRING_API_KEY" }] });
    expect(next.runs[0]).toBe(run);
    expect(next.snapshot.hotels.some((h) => h.overnight)).toBe(false);
  });

  it.skipIf(!HAS_PAGES)("prices tonight for the best leads Google matched, puts the rates on hotels and leads, and logs the call", async () => {
    const { string, asked } = fakeString(true);
    const { dataset: next, run } = await runTonightOnly(string, dataset, { now: () => NOW, max: 5 });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ checkIn: "2026-12-12", checkOut: "2026-12-13" });
    expect(asked[0].items).toHaveLength(5);
    const step = run.steps[0];
    expect(step).toMatchObject({ status: "done", counts: { asked: 5, priced: 3, ownSite: 1 } });
    expect(step.calls).toHaveLength(1);
    expect(step.detail).toBe(
      "3 of 5 hotels priced for the night of Dec 12 (lowest nightly rate before taxes; 1 also list the hotel’s own website); 1 left out because Google’s property has another name; 1 not returned; 15 of the top 20 leads have no Google Hotels match and were not asked",
    );
    const moxy = next.snapshot.hotels.find((h) => h.name === "Moxy NYC Times Square")!;
    expect(moxy.overnight).toMatchObject({ date: "2026-12-12", lowest: 506, lowestSite: "Wego" });
    expect(next.leads.find((l) => l.id === moxy.id)!.hotel.overnight).toEqual(moxy.overnight);
    // The seed's day prices were read on Dec 12: Moxy's $148 11am-4pm Dayuse room against $506.
    const market = tonightMarket(next.snapshot.hotels);
    expect(market.read).toBe(3);
    expect(market.hotels.find((r) => r.hotelId === moxy.id)).toMatchObject({ day: { platform: "dayuse", price: 148 }, ratio: 0.292 });
    // The seed itself is untouched.
    expect(dataset.snapshot.hotels.some((h) => h.overnight)).toBe(false);
  });

  it("keeps an earlier rate for a night still close enough, and drops older ones", () => {
    const [first] = dataset.snapshot.hotels;
    const rate = { date: "2026-12-11", lowest: 300, lowestSite: "Vio.com", currency: "USD", sites: 3, url: "u", capturedAt: "x" };
    const withRate = { ...dataset, snapshot: { ...dataset.snapshot, hotels: dataset.snapshot.hotels.map((h) => (h.id === first.id ? { ...h, overnight: rate } : h)) } };
    const run = { id: "r" } as never;
    expect(datasetWithTonight(withRate, new Map(), "2026-12-12", run).snapshot.hotels.find((h) => h.id === first.id)!.overnight).toEqual(rate);
    expect(datasetWithTonight(withRate, new Map(), "2026-12-14", run).snapshot.hotels.find((h) => h.id === first.id)!.overnight).toBeUndefined();
  });
});
