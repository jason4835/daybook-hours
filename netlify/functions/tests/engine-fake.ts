/**
 * Stand-ins for the engine functions the API calls. Replacing the engine pins these tests to the API's own behaviour
 * (sessions, privacy, workspaces, HTTP) so they do not move when scoring or matching changes. Private inventory flows
 * into the results the way it does in the real engine, which is what lets the privacy tests detect a leak.
 */
import { vi } from "vitest";
import type { Brief, Contact, Hotel, Lead, NapprInventory, OutreachDraft, Radar, Run, SenderProfile } from "../../../shared/types";
import { contact, contactIdFor, emptyRadar, hotel, lead, NOW, privateInventory, smallDataset } from "./builders";

function draftFor(l: Lead, c: Contact | null, sender: SenderProfile): OutreachDraft {
  return {
    hotelId: l.id,
    contactId: c?.id,
    subject: `Daytime stays at ${l.hotel.name}`,
    body: `Hello ${c?.name ?? "there"}, ${sender.name} here.`,
    linkedinNote: "Short note.",
    status: "draft",
    generatedBy: "template",
    createdAt: NOW.toISOString(),
  };
}

/** Stand-ins for the engine functions the API calls. Private inventory flows into results, as the real engine's does. */
export const fakeEngine = {
  resolveHotels: vi.fn((_listings: unknown, inventory: NapprInventory | null): Hotel[] => {
    const base = smallDataset().snapshot.hotels;
    const extra = (inventory?.hotels ?? []).map((inv) =>
      hotel(`inv-${inv.hotelId}`, inv.name, inv.source === "aggregator" || inv.source === "nappr" ? "dayuse" : inv.source, {
        napprStatus: "via_aggregator",
        napprVia: inv.source === "aggregator" || inv.source === "nappr" ? undefined : inv.source,
        presence: [
          {
            platform: "nappr",
            url: "https://example.test/nappr",
            fromPrice: inv.fromPrice,
            slots: inv.slots,
            offers: inv.offers,
            capturedAt: NOW.toISOString(),
          },
        ],
      }),
    );
    return [...base, ...extra];
  }),
  buildLeads: vi.fn((hotels: Hotel[], contactsByHotel: Record<string, Contact[]>): Lead[] =>
    hotels.filter((h) => h.napprStatus !== "direct").map((h, i) => lead(h, i + 1, contactsByHotel[h.id] ?? [])),
  ),
  buildRadar: vi.fn((_hotels: Hotel[], inventory: NapprInventory | null): Radar => ({
    ...emptyRadar(),
    inventoryMode: inventory?.mode ?? "demo",
    gaps: (inventory?.hotels ?? []).map((h) => ({
      hotelId: `inv-${h.hotelId}`,
      name: h.name,
      zone: "midtown",
      platforms: ["dayuse"],
      fromPrice: h.fromPrice,
    })),
  })),
  exportLeadsCsv: vi.fn(
    (leads: Lead[], outreach: Record<string, OutreachDraft>) =>
      `﻿hotel_name,outreach_status\r\n${leads.map((l) => `${l.hotel.name},${outreach[l.id]?.status ?? ""}`).join("\r\n")}`,
  ),
  draftOutreach: vi.fn(
    async (
      l: Lead,
      c: Contact | null,
      sender: SenderProfile,
      deps: { onDelta?: (text: string) => void },
    ): Promise<OutreachDraft> => {
      deps.onDelta?.("Hello ");
      deps.onDelta?.("there");
      return draftFor(l, c, sender);
    },
  ),
  findContacts: vi.fn(async (h: Hotel): Promise<Contact[]> => [{ ...contact, id: contactIdFor(h.id, "Sam Rivera"), name: "Sam Rivera" }]),
  lookupContacts: vi.fn(async (h: Hotel): Promise<{ contacts: Contact[]; answered: number; asked: number }> => ({
    contacts: [{ ...contact, id: contactIdFor(h.id, "Sam Rivera"), name: "Sam Rivera" }],
    answered: 3,
    asked: 3,
  })),
  parseInventoryCsv: vi.fn((hotelsCsv: string): NapprInventory => {
    if (!hotelsCsv.startsWith("hotel_id")) throw new Error("bad csv");
    return privateInventory;
  }),
  buildBrief: vi.fn(
    (args: { weekOf: string }): Brief => ({
      weekOf: args.weekOf,
      generatedAt: NOW.toISOString(),
      headline: "Quiet week",
      counts: {
        newListings: 0,
        delisted: 0,
        priceChanges: 0,
        slotChanges: 0,
        newDirectSellers: 0,
        napprLessCompetitive: 0,
        leadsA: 0,
        leadsB: 0,
        gaps: 0,
      },
      topLeads: [],
      topAlerts: [],
      summary: "Nothing moved.",
      generatedBy: "template",
    }),
  ),
  runPipeline: vi.fn(async (opts: { runId?: string }, deps: { onProgress?: (run: Run, step: Run["steps"][number]) => unknown }) => {
    const step = { id: "dayuse", label: "Dayuse", source: "dayuse" as const, status: "done" as const, calls: [] };
    const run: Run = {
      id: opts.runId ?? "run",
      trigger: "manual",
      status: "done",
      startedAt: NOW.toISOString(),
      endedAt: NOW.toISOString(),
      keyless: true,
      steps: [step],
      totals: { calls: 1, cached: 0, credits: 1, listings: 1, hotels: 1, leads: 1, alerts: 0 },
    };
    await deps.onProgress?.(run, step);
    return smallDataset();
  }),
};
