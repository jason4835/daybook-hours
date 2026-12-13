/** A guest's own decision-maker lookups: what is stored, how it merges with the shared list, the prune, the read cost. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEYS, lookupContacts } from "../../../engine";
import type { LeadDetail } from "../../../shared/api";
import type { Contact } from "../../../shared/types";
import { GUEST_CONTACTS_DAYS, pruneGuestContacts } from "../cron-daily";
import { handle as enrich } from "../lead-enrich";
import { handle as leads } from "../leads";
import { contact, contactIdFor, NOW } from "./builders";
import { testDeps, Visitor } from "./fakes";

vi.mock("../../../engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../engine")>()),
  ...(await import("./engine-fake")).fakeEngine,
}));

beforeEach(() => vi.clearAllMocks());

const HOTEL = "hilton-midtown";
const person = (name: string, extra: Partial<Contact> = {}): Contact => ({
  ...contact,
  id: contactIdFor(HOTEL, name),
  name,
  role: "owner",
  sources: [],
  ...extra,
});
const lookup = (v: Visitor) => v.call(enrich, `/api/leads/${HOTEL}/enrich`, { method: "POST" }, { id: HOTEL });
const names = async (v: Visitor) =>
  ((await (await v.call(leads, `/api/leads/${HOTEL}`, {}, { id: HOTEL })).json()) as LeadDetail).lead.contacts.map((c) => c.name).sort();

describe("a guest's lookup (#36)", () => {
  it("stores only what the guest found, never the shared list", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.contacts(HOTEL), [person("Alex Shared")]);
    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [person("Blair Found")], answered: 3, asked: 3 });
    const guest = new Visitor(deps);
    expect((await lookup(guest)).status).toBe(200);

    const own = [...deps.store.data].filter(([key]) => key.startsWith(KEYS.guestContactsPrefix));
    expect(own).toHaveLength(1);
    expect((own[0][1] as Contact[]).map((c) => c.name)).toEqual(["Blair Found"]);
    expect(await names(guest)).toEqual(["Alex S.", "Blair F."]);
  });

  it("merges per person on read, so a later signed-in update still shows", async () => {
    const deps = testDeps();
    await deps.store.set(KEYS.contacts(HOTEL), [person("Alex Shared", { title: "Owner" })]);
    vi.mocked(lookupContacts).mockResolvedValueOnce({
      contacts: [person("Alex Shared", { title: "Owner" }), person("Blair Found")],
      answered: 3,
      asked: 3,
    });
    const guest = new Visitor(deps);
    await lookup(guest);

    // A signed-in lookup later: a new person, and a newer copy of one the guest found.
    const later = new Date(NOW.getTime() + 3_600_000).toISOString();
    await deps.store.set(KEYS.contacts(HOTEL), [person("Alex Shared", { title: "Managing Owner", foundAt: later }), person("Casey New")]);
    expect(await names(guest)).toEqual(["Alex S.", "Blair F.", "Casey N."]);
    const detail = (await (await guest.call(leads, `/api/leads/${HOTEL}`, {}, { id: HOTEL })).json()) as LeadDetail;
    expect(detail.lead.contacts.find((c) => c.name === "Alex S.")?.title).toBe("Managing Owner");
  });
});

describe("the daily prune of guest lookups (#36)", () => {
  it(`deletes lookups of guests idle over ${GUEST_CONTACTS_DAYS} days and undated ones, keeps the rest`, async () => {
    const deps = testDeps();
    const day = 86_400_000;
    const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * day).toISOString();
    await deps.store.set(KEYS.guestLookup("g-fresh"), at(1));
    await deps.store.set(KEYS.guestContacts("g-fresh", HOTEL), [person("Fresh One")]);
    await deps.store.set(KEYS.guestLookup("g-old"), at(GUEST_CONTACTS_DAYS + 1));
    await deps.store.set(KEYS.guestContacts("g-old", HOTEL), [person("Old One")]);
    await deps.store.set(KEYS.guestContacts("g-old", "aliz"), []);
    await deps.store.set(KEYS.guestContacts("g-undated", HOTEL), [person("Undated One")]);
    await deps.store.set(KEYS.contacts(HOTEL), [person("Shared One")]);

    expect(await pruneGuestContacts(deps)).toBe(3);
    expect([...deps.store.data.keys()].filter((key) => key.startsWith("guest-")).sort()).toEqual([
      KEYS.guestContacts("g-fresh", HOTEL),
      KEYS.guestLookup("g-fresh"),
    ]);
    expect(deps.store.data.has(KEYS.contacts(HOTEL))).toBe(true);
  });
});

describe("guest reads (#37)", () => {
  it("list a guest's lookups only once the guest has run one", async () => {
    const deps = testDeps();
    const guest = new Visitor(deps);
    await names(guest);
    expect(deps.store.reads.filter((read) => read.startsWith(`list:${KEYS.guestContactsPrefix}`))).toEqual([]);

    vi.mocked(lookupContacts).mockResolvedValueOnce({ contacts: [person("Blair Found")], answered: 3, asked: 3 });
    await lookup(guest);
    deps.store.reads.length = 0;
    expect(await names(guest)).toEqual(["Blair F."]);
    expect(deps.store.reads.some((read) => read.startsWith(`list:${KEYS.guestContactsPrefix}`))).toBe(true);
  });
});
