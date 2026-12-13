/** A blob listed and then deleted before it is read (another request, or a revoke) must read as absent, not crash. */
import { describe, expect, it } from "vitest";
import { KEYS, type Dataset } from "../../../engine";
import { loadOutreach, loadView } from "../lib/data";
import type { Session } from "../lib/session";
import { smallDataset } from "./builders";
import { testDeps } from "./fakes";

const member: Session = { workspace: "nappr", signedIn: true, setCookies: [] };

describe("blobs deleted between list and read", () => {
  it("treats a vanished contacts list as a search that found nobody", async () => {
    const deps = testDeps();
    // MapStore lists the key but `get` answers null for a stored null, like a blob deleted after the list.
    deps.store.data.set(KEYS.contacts("hilton-midtown"), null);
    const view = await loadView(deps, member);
    expect(view.contactsSearched.has("hilton-midtown")).toBe(true);
    expect(view.leads.find((l) => l.id === "hilton-midtown")?.contacts).toEqual([]);
  });

  it("leaves a radar gap for a hotel with no lead without a lead score", async () => {
    const data = smallDataset();
    const ghost = { hotelId: "ghost", leadScore: 7 } as unknown as Dataset["radar"]["gaps"][number];
    const deps = testDeps({ seed: async () => ({ ...data, radar: { ...data.radar, gaps: [ghost] } }) });
    expect((await loadView(deps, member)).radar.gaps).toEqual([ghost]);
  });

  it("skips a vanished outreach draft", async () => {
    const deps = testDeps();
    deps.store.data.set(KEYS.outreach("nappr", "aliz"), null);
    expect(await loadOutreach(deps, "nappr")).toEqual({});
  });
});
