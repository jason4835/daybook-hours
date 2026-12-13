import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { dropSessionData, keys, noteRunEnds } from "./hooks";

const filled = () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.session, { signedIn: false });
  qc.setQueryData(keys.leads({}), { leads: [{ id: "h1" }] });
  qc.setQueryData(keys.leads({ hours: "18-22" }), { leads: [{ id: "h1" }] });
  qc.setQueryData(keys.lead("h1"), { id: "h1" });
  qc.setQueryData(keys.sheet("h1"), { share: { url: "/d/secret" } });
  qc.setQueryData(keys.radar, { rows: [] });
  qc.setQueryData(keys.clock, { hours: [] });
  qc.setQueryData([...keys.clock, "18-22"], { hours: [] });
  qc.setQueryData(keys.summary, { total: 1 });
  return qc;
};

describe("signing out", () => {
  it("leaves no leads, lead, sheet, radar or clock data, and keeps the session query", () => {
    const qc = filled();
    dropSessionData(qc);
    for (const k of [keys.leads({}), keys.leads({ hours: "18-22" }), keys.lead("h1"), keys.sheet("h1"), keys.radar, keys.clock, [...keys.clock, "18-22"], keys.summary]) {
      expect(qc.getQueryData(k)).toBeUndefined();
    }
    expect(qc.getQueryCache().getAll().map((q) => q.queryKey)).toEqual([keys.session]);
    expect(qc.getQueryData(keys.session)).toEqual({ signedIn: false });
  });
});

describe("a crawl ending", () => {
  const crawlKeys = [keys.leads({}), keys.lead("h1"), keys.sheet("h1"), keys.radar, keys.clock, [...keys.clock, "18-22"], keys.summary];
  const invalidated = (qc: QueryClient) => crawlKeys.map((k) => qc.getQueryState(k)?.isInvalidated);

  it("invalidates leads, lead, sheet, radar, clock and summary when a run goes from running to done", () => {
    const qc = filled();
    noteRunEnds(qc, [{ id: "r1", before: "running", after: "done" }]);
    expect(invalidated(qc)).toEqual(crawlKeys.map(() => true));
    expect(qc.getQueryState(keys.session)?.isInvalidated).toBe(false);
  });

  it("treats a run that ends in error like done", () => {
    const qc = filled();
    noteRunEnds(qc, [{ id: "r1", before: "queued", after: "error" }]);
    expect(invalidated(qc)).toEqual(crawlKeys.map(() => true));
  });

  it("does nothing while a run is still going, or for a run first seen already done", () => {
    const qc = filled();
    noteRunEnds(qc, [
      { id: "r1", before: "queued", after: "running" },
      { id: "r2", before: undefined, after: "done" },
      { id: "r3", before: "done", after: "done" },
    ]);
    expect(invalidated(qc)).toEqual(crawlKeys.map(() => false));
  });

  it("acts on one run's end once, whichever hook reports it first", () => {
    const qc = filled();
    noteRunEnds(qc, [{ id: "r1", before: "running", after: "done" }]);
    // Fresh data arrives, then the other hook reports the same end.
    for (const k of crawlKeys) qc.setQueryData(k, {});
    noteRunEnds(qc, [{ id: "r1", before: "running", after: "done" }]);
    expect(invalidated(qc)).toEqual(crawlKeys.map(() => false));
  });
});
