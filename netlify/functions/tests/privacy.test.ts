import { describe, expect, it, vi } from "vitest";
import { KEYS } from "../../../engine";
import type { ApiHandler } from "../lib/app";
import { DEFAULT_AI_LIMITS } from "../lib/deps";
import { handle as alerts } from "../alerts";
import { handle as briefs } from "../briefs";
import { handle as exportCsv } from "../export";
import { handle as inventory } from "../inventory";
import { handle as leads } from "../leads";
import { handle as radar } from "../radar";
import { handle as runs } from "../runs";
import { handle as session } from "../session";
import { handle as settings } from "../settings";
import { handle as summary } from "../summary";
import { PRIVATE_NAME, PRIVATE_PRICE, privateInventory } from "./builders";
import { PASSCODE, jsonInit, testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

const READS: [ApiHandler, string, Record<string, string>?][] = [
  [session, "/api/session"],
  [summary, "/api/summary"],
  [leads, "/api/leads"],
  [leads, "/api/leads?q=zeta"],
  [leads, "/api/leads/inv-999001", { id: "inv-999001" }],
  [leads, "/api/leads/aliz", { id: "aliz" }],
  [radar, "/api/radar"],
  [alerts, "/api/alerts"],
  [briefs, "/api/briefs/latest"],
  [runs, "/api/runs"],
  [inventory, "/api/inventory"],
  [settings, "/api/settings"],
  [exportCsv, "/api/export.csv?status=all"],
];

function leaks(text: string): boolean {
  return text.includes(PRIVATE_NAME) || text.includes(String(PRIVATE_PRICE));
}

describe("private inventory", () => {
  it("never reaches a visitor who is not signed in, and is never even read for them", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.inventoryPrivate, privateInventory);
    const visitor = new Visitor(deps);
    for (const [handler, path, params] of READS) {
      const res = await visitor.call(handler, path, {}, params);
      expect([200, 404], path).toContain(res.status);
      expect(leaks(await res.text()), path).toBe(false);
    }
    expect(deps.store.reads).not.toContain(KEYS.inventoryPrivate);
  });

  it("is not unlocked by a forged session cookie", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.inventoryPrivate, privateInventory);
    const res = await new Visitor(deps).call(leads, "/api/leads", {
      headers: { cookie: "daybook_session=9999999999.forged" },
    });
    expect(leaks(await res.text())).toBe(false);
  });

  it("is what a signed-in session sees (so the checks above would catch a leak)", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.inventoryPrivate, privateInventory);
    const visitor = new Visitor(deps, "192.0.2.10");
    await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
    const res = await visitor.call(leads, "/api/leads");
    expect(leaks(await res.text())).toBe(true);
    const info = await (await visitor.call(inventory, "/api/inventory")).json();
    expect(info).toMatchObject({ mode: "private", hotels: 1, offers: 1, sourceLabel: "Your uploaded Nappr CSVs" });
  });

  it("stays private after signing out", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.inventoryPrivate, privateInventory);
    const visitor = new Visitor(deps, "192.0.2.11");
    await visitor.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: PASSCODE }));
    await visitor.call(session, "/api/session", { method: "DELETE" });
    expect(leaks(await (await visitor.call(radar, "/api/radar")).text())).toBe(false);
  });

  it("uses the CSVs on disk only for a signed-in local dev session", async () => {
    const devPrivateInventory = vi.fn(async () => privateInventory);
    const deps = testDeps({ config: { sessionSecret: "s", localDev: true, ...DEFAULT_AI_LIMITS }, devPrivateInventory });
    const guest = new Visitor(deps, "192.0.2.12");
    expect(leaks(await (await guest.call(summary, "/api/summary")).text())).toBe(false);
    expect(devPrivateInventory).not.toHaveBeenCalled();

    await guest.call(session, "/api/session", jsonInit("POST", { email: "demo@nappr.test", password: "daybook-dev" }));
    expect(await (await guest.call(inventory, "/api/inventory")).json()).toMatchObject({
      mode: "private",
      sourceLabel: "Nappr CSVs from private-data/ (local dev)",
    });
  });
});
