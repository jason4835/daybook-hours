/**
 * Supplier privacy in Lucy's answers, against the REAL engine and the real seed, mirroring suppliers.test.ts: a guest's
 * Lucy responses carry none of the supplier fields the Leads API hides from guests, and state no supplier.
 */
import { describe, expect, it, vi } from "vitest";
import type { LucyResponse, LucyTurn } from "../../../shared/lucy";
import { handle as lucy } from "../lucy";
import { handle as step } from "../lucy-step";
import { jsonInit, testDeps, Visitor } from "./fakes";
import { seed, SUPPLIER_STATEMENT, SUPPLIERS, withSupplier } from "./supplied";

vi.mock("../../../engine/markets", async () => (await import("../../../engine/lucy/markets-fake.test-helper")).fakeMarkets);

async function runTurn(v: Visitor, message: string): Promise<{ texts: string[]; turn: LucyTurn }> {
  const texts: string[] = [];
  const first = await v.call(lucy, "/api/lucy", jsonInit("POST", { message }));
  let text = await first.text();
  texts.push(text);
  let turn = ((JSON.parse(text) as LucyResponse).conversation!.turns.at(-1))!;
  for (let i = 0; i < 20 && turn.status === "working"; i++) {
    text = await (await v.call(step, "/api/lucy/step", jsonInit("POST", { turnId: turn.id }))).text();
    texts.push(text);
    turn = (JSON.parse(text) as LucyResponse).conversation!.turns.find((t) => t.id === turn.id)!;
  }
  texts.push(await (await v.call(lucy, "/api/lucy")).text());
  return { texts, turn };
}

describe.each(SUPPLIERS)("Lucy and supplier privacy, %s as the supplier", (platform) => {
  const suppliedSeed = async () => withSupplier(await seed(), platform);

  it("a guest's prospects carry no napprVia, no Nappr platform id and no supplier statement", async () => {
    const dataset = await suppliedSeed();
    expect(dataset.snapshot.hotels.some((h) => h.napprVia), "sanity: the seed has supplied hotels").toBe(true);
    const deps = testDeps({ seed: async () => dataset });
    const { texts, turn } = await runTurn(new Visitor(deps), "Find the top 100 prospects in New York");
    expect(turn.steps[0]).toMatchObject({ status: "done", result: { kind: "leads" } });
    const rows = (turn.steps[0].result as { rows: { segment: string }[] }).rows;
    expect(rows.some((r) => r.segment === "convert_direct"), "sanity: supplied hotels are among the rows").toBe(true);
    for (const text of texts) {
      expect(text).not.toContain("napprVia");
      expect(text).not.toMatch(SUPPLIER_STATEMENT);
    }
  });

  it("a guest's drafts for supplied hotels state no supplier", async () => {
    const dataset = await suppliedSeed();
    const deps = testDeps({ seed: async () => dataset });
    const { texts } = await runTurn(new Visitor(deps), "Prepare 40 outreach emails for hotels already on Nappr");
    for (const text of texts) expect(text).not.toMatch(SUPPLIER_STATEMENT);
    const drafts = [...deps.store.data.entries()].filter(([k]) => k.startsWith("outreach/")).map(([, v]) => JSON.stringify(v));
    expect(drafts.length).toBe(40);
    for (const d of drafts) expect(d).not.toMatch(SUPPLIER_STATEMENT);
  });

  it("the same request with suppliers allowed does carry them (so the checks above can fail)", async () => {
    const dataset = await suppliedSeed();
    const deps = testDeps({ seed: async () => dataset });
    deps.config.publicSuppliers = true;
    const { texts } = await runTurn(new Visitor(deps), "Find the top 100 prospects in New York");
    expect(texts.join("\n")).toContain("napprVia");
  });
});
