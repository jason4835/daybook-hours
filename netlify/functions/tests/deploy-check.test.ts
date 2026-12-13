/** The build's own checks (plugins/deploy-check): the shipped dataset, and what a guest can read of hotel staff. */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { Dataset } from "../../../engine";
import type { RunsResponse } from "../../../shared/api";
import { checkDeploy, staffMarkers } from "../lib/deploy-check";
import { handle as runs } from "../runs";
import { smallDataset } from "./builders";
import { testDeps, Visitor } from "./fakes";

/** Lets one test serve guests the unmasked view, as a regression in lib/data.ts would. */
const regress = vi.hoisted(() => ({ on: false }));
vi.mock("../lib/data", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data")>();
  return { ...real, loadView: (deps: never, session: { signedIn: boolean }) => real.loadView(deps, regress.on ? { ...session, signedIn: true } as never : session as never) };
});

const ENV = { CONTEXT: "deploy-preview", BRANCH: "sponsor-netlify", COMMIT_REF: "207e585aa", DEPLOY_ID: "abc123" };

function dataset(): Dataset {
  const d = smallDataset();
  d.snapshot.sources = { dayuse: { readOn: "2026-12-11", ok: true, via: "fetch" }, byhours: { readOn: "2026-12-10", ok: false } };
  return d;
}

describe("checkDeploy", () => {
  it("passes a dataset whose staff a guest cannot read, and records the build it ran in", async () => {
    const status = await checkDeploy(dataset(), ENV, new Date("2026-12-13T12:10:00Z"));
    expect(status.ok).toBe(true);
    expect(status.checks.map((c) => [c.id, c.ok])).toEqual([["dataset", true], ["sources", true], ["guest_privacy", true], ["no_commission", true]]);
    expect(status.deploy).toEqual({ context: "deploy-preview", branch: "sponsor-netlify", commit: "207e585aa", id: "abc123" });
    expect(status.dataset).toMatchObject({ hotels: 2, leads: 2, people: 1, peopleHotels: 1, snapshotDate: "2026-12-11" });
    expect(status.checks[1].detail).toBe("1 of 2 sources read; not read: byhours.");
    // The record itself names nobody.
    expect(JSON.stringify(status)).not.toMatch(/Jane|jane@|linkedin/);
  });

  it("fails the build when guests are served staff details", async () => {
    regress.on = true;
    try {
      const status = await checkDeploy(dataset(), {});
      const privacy = status.checks.find((c) => c.id === "guest_privacy")!;
      expect(status.ok).toBe(false);
      expect(privacy.ok).toBe(false);
      expect(privacy.detail).toContain("/api/leads");
    } finally {
      regress.on = false;
    }
  });

  it("fails an empty dataset, one with no source read, and one that mentions commission", async () => {
    const empty = dataset();
    empty.snapshot.hotels = [];
    empty.leads = [];
    expect((await checkDeploy(empty, {})).checks.find((c) => c.id === "dataset")!.ok).toBe(false);
    const unread = dataset();
    unread.snapshot.sources = { dayuse: { readOn: "2026-12-11", ok: false } };
    expect((await checkDeploy(unread, {})).checks.find((c) => c.id === "sources")!.ok).toBe(false);
    const commission = dataset();
    commission.alerts[0].title = "Commission changed";
    expect((await checkDeploy(commission, {})).checks.find((c) => c.id === "no_commission")!.ok).toBe(false);
  });

  it("takes a name already cut to an initial as safe (it is shown as it is)", () => {
    const d = dataset();
    d.leads[0].contacts = [{ ...d.leads[0].contacts[0], name: "Jennifer M", email: undefined, linkedinUrl: undefined }];
    expect(staffMarkers(d).markers).toEqual([]);
  });

  it("passes on the dataset this repository ships", async () => {
    const seed = JSON.parse(readFileSync("seed/seed.json", "utf8")) as Dataset;
    const status = await checkDeploy(seed, {});
    expect(status.checks.filter((c) => !c.ok).map((c) => c.detail)).toEqual([]);
  }, 120_000);
});

describe("GET /api/runs", () => {
  it("serves the deploy's record as it was written", async () => {
    const status = await checkDeploy(dataset(), ENV);
    const deps = testDeps({ deployStatus: async () => status });
    const body = (await (await new Visitor(deps).call(runs, "/api/runs")).json()) as RunsResponse;
    expect(body.deploy).toEqual(status);
  });
});
