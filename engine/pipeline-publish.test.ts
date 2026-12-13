/**
 * What a crawl publishes: a crawl whose scoring fails keeps the previous dataset in place, stored decision-makers
 * are reused (only for hotels still in the dataset), the email finder is asked about each person once, and a
 * progress callback that throws never stops a crawl. String is played from the saved public pages, keyless.
 */
import { describe, expect, it, vi } from "vitest";
import type { Contact } from "../shared/types";
import { EmailFinderStop, type EmailFinder } from "./contacts/finder";
import { runPipeline } from "./pipeline";
import { fakeStringApi, fixture, HAS_CRAWL_PAGES } from "./pipeline.test-helper";
import { MemoryStore } from "./store";
import { createStringClient } from "./string/client";
import { KEYS, type Dataset, type PipelineDeps, type PipelineOptions } from "./types";

const fallbackHtml: PipelineOptions["fallbackHtml"] = {
  capturedAt: "2026-12-11",
  hotelsbyday: fixture("hotelsbyday-all.html"),
  byhours: fixture("byhours-listing.html"),
  nappr: fixture("nappr-listing.html"),
};

async function crawl(store: MemoryStore, extra: Partial<PipelineDeps> = {}, date = "2026-12-11") {
  const api = fakeStringApi();
  const string = createStringClient({ store, fetchImpl: api.fetchImpl, budgetCredits: 500 }, { sleep: async () => {} });
  return runPipeline(
    { trigger: "cli", date, fallbackHtml, maxDetailFetches: 1, maxDirectChecks: 1, maxContactLookups: 3 },
    { store, string, llm: null, pause: async () => {}, ...extra },
  );
}

const person = (hotelId: string, name: string, over: Partial<Contact> = {}): Contact => ({
  id: `${hotelId}--${name.toLowerCase().replace(/\s+/g, "-")}`,
  name,
  title: "General Manager",
  role: "gm",
  emailStatus: "none",
  confidence: 0.8,
  sources: [{ label: "Public page", url: "https://example.test/team", kind: "search" }],
  foundAt: "2026-12-10T12:00:00.000Z",
  ...over,
});

describe("a crawl whose scoring fails", () => {
  it.skipIf(!HAS_CRAWL_PAGES)("keeps the previous dataset, snapshot and alerts, and says so on the run", async () => {
    const store = new MemoryStore();
    const first = await crawl(store);
    expect(first.runs[0].status).toBe("done");
    const storedBefore = await store.get<Dataset>(KEYS.dataset);

    const list = store.list.bind(store);
    store.list = async (prefix: string) => {
      if (prefix === "snapshots/") throw new Error("listing failed");
      return list(prefix);
    };
    const second = await crawl(store, {}, "2026-12-12");
    const run = second.runs[0];
    expect(run.status).toBe("error");
    expect(run.error).toBe("Matching or scoring failed; the previous dataset was kept.");
    expect(run.steps.find((s) => s.id === "score")).toMatchObject({ status: "error", error: "listing failed" });
    // Nothing of the failed crawl was published.
    expect(await store.get<Dataset>(KEYS.dataset)).toEqual(storedBefore);
    expect(await store.get(KEYS.snapshot("2026-12-12"))).toBeNull();
    expect(await store.get(KEYS.alerts("2026-12-12"))).toBeNull();
    expect(second.alerts).toEqual(storedBefore!.alerts);
    // The run itself is still recorded, newest first, so Runs can show what happened.
    expect(second.runs.map((r) => r.id)).toEqual([run.id, first.runs[0].id]);
  });
});

describe("decision-makers in a crawl", () => {
  it.skipIf(!HAS_CRAWL_PAGES)("reuses stored people (titles cleaned), ignores people of hotels no longer listed, asks the finder once per person and keeps no address off the hotel's domain", async () => {
    const store = new MemoryStore();
    const first = await crawl(store);
    const top = first.leads.slice(0, 3).map((l) => l.id);
    await store.set(KEYS.contacts(top[0]), [person(top[0], "Rowan Fictitious", { title: "General Manager | Some Hotel Brand" })]);
    await store.set(KEYS.contacts("hotel-that-left"), [person("hotel-that-left", "Gone Person")]);

    const asked: string[] = [];
    const finder: EmailFinder = {
      name: "FakeFinder",
      async find(p) {
        asked.push(`${p.firstName} ${p.lastName}`);
        // An address at some other company's domain: the finder answered about the wrong firm.
        return { email: `${p.firstName.toLowerCase()}@unrelated-firm.example`, verified: true, seenAt: [] };
      },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const second = await crawl(store, { emailFinder: finder }, "2026-12-12");
    warn.mockRestore();
    const step = second.runs[0].steps.find((s) => s.id === "contacts")!;
    expect(step.status).toBe("done");
    expect(step.detail).toMatch(/1 reused/);
    expect(step.detail).toMatch(/FakeFinder asked about 1 people: 0 verified emails, 0 unverified/);
    expect(asked).toEqual(["Rowan Fictitious"]);
    const reused = second.leads.find((l) => l.id === top[0])!.contacts[0];
    expect(reused.title).toBe("General Manager");
    expect(reused.email).toBeUndefined();
    expect(reused.emailCheckedBy).toBe("FakeFinder");
    expect(second.leads.some((l) => l.id === "hotel-that-left")).toBe(false);

    // A third crawl asks nobody again: the person was asked about once.
    asked.length = 0;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await crawl(store, { emailFinder: finder }, "2026-12-13");
    expect(asked).toEqual([]);
  });

  it.skipIf(!HAS_CRAWL_PAGES)("says so when the email finder stops answering", async () => {
    const store = new MemoryStore();
    const first = await crawl(store);
    const id = first.leads[0].id;
    await store.set(KEYS.contacts(id), [person(id, "Rowan Fictitious")]);
    const finder: EmailFinder = {
      name: "FakeFinder",
      async find() {
        throw new EmailFinderStop("allowance used up");
      },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const second = await crawl(store, { emailFinder: finder }, "2026-12-12");
    const step = second.runs[0].steps.find((s) => s.id === "contacts")!;
    expect(step.detail).toMatch(/it stopped answering before the end/);
    expect(warn).toHaveBeenCalledWith("FakeFinder stopped answering: allowance used up");
    warn.mockRestore();
  });
});

describe("progress reporting", () => {
  it.skipIf(!HAS_CRAWL_PAGES)("is best effort: a callback that throws does not stop the crawl", async () => {
    const store = new MemoryStore();
    const dataset = await crawl(store, {
      onProgress: () => {
        throw new Error("the Runs page is down");
      },
    });
    expect(dataset.runs[0].status).toBe("done");
    expect(await store.get(KEYS.dataset)).not.toBeNull();
  });
});
