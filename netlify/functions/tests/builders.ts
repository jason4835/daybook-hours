/**
 * Hand-built hotels, leads and inventory for the API tests. Pure data: no runtime imports from the engine or the API,
 * so the engine mock can load it.
 */
import type { Dataset } from "../../../engine";
import type { CompetitorId, Contact, Hotel, Lead, NapprInventory, PlatformId, Radar } from "../../../shared/types";

export const NOW = new Date("2026-12-11T15:00:00.000Z");

export function hotel(id: string, name: string, platform: PlatformId, extra: Partial<Hotel> = {}): Hotel {
  return {
    id,
    name,
    normalizedName: name.toLowerCase(),
    address: "1 Test St, New York, NY",
    lat: 40.7549,
    lng: -73.984,
    zone: { id: "midtown", label: "Midtown", priority: true, basis: "coordinates", anchors: [] },
    stars: 4,
    rating: 4.4,
    brand: { kind: "independent" },
    isMotel: false,
    presence: [
      {
        platform,
        url: `https://example.test/${platform}/${id}`,
        fromPrice: 120,
        currency: "USD",
        slots: [{ start: "10:00", end: "16:00", durationMin: 360 }],
        offers: [],
        capturedAt: NOW.toISOString(),
      },
    ],
    napprStatus: "not_on_nappr",
    matchConfidence: 1,
    sources: [],
    ...extra,
  };
}

export function lead(h: Hotel, rank: number, contacts: Contact[] = []): Lead {
  const segment = h.napprStatus === "via_aggregator" ? "convert_direct" : "net_new";
  return {
    id: h.id,
    rank,
    hotel: h,
    contacts,
    primaryContactId: contacts[0]?.id,
    score: {
      total: 80 - rank,
      raw: 80 - rank,
      evidence: 35,
      location: 30,
      relationship: 15 - rank,
      qualityMultiplier: 1,
      tier: "A",
      segment,
      deprioritized: false,
      reasons: [{ signal: "evidence", points: 25, reason: `Listed on ${h.presence[0]?.platform}` }],
      explanation: "Test lead.",
    },
  };
}

/**
 * A contact id in the shape engine/contacts/find.ts builds (`${hotel.id}--${slugify(name)}`), so tests see ids that spell
 * the person's name, as production does. The slug is the engine's (foldText then hyphens), restated to keep this pure.
 */
export function contactIdFor(hotelId: string, name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return `${hotelId}--${slug}`;
}

export const contact: Contact = {
  id: contactIdFor("aliz", "Jane Doe"),
  name: "Jane Doe",
  title: "General Manager",
  role: "gm",
  email: "jane@aliz.example",
  emailStatus: "published",
  linkedinUrl: "https://www.linkedin.com/in/jane-doe-test",
  confidence: 0.9,
  sources: [],
  foundAt: NOW.toISOString(),
};

export function emptyRadar(): Radar {
  return { generatedAt: NOW.toISOString(), inventoryMode: "demo", platforms: [], coverage: [], gaps: [], prices: [], slots: [] };
}

/**
 * Two public leads: one on Dayuse only, and one on Nappr through an aggregator. With `supplier`, the dataset says which
 * (as a deployment with a provider mapping would) and the hotel is listed there; without it, no aggregator is named.
 */
export function smallDataset(supplier?: CompetitorId): Dataset {
  const aliz = hotel("aliz", "Aliz Hotel Times Square", "dayuse");
  const hilton = hotel("hilton-midtown", "New York Hilton Midtown", supplier ?? "dayuse", {
    napprStatus: "via_aggregator",
    napprVia: supplier,
  });
  return {
    snapshot: {
      date: "2026-12-11",
      capturedAt: NOW.toISOString(),
      inventoryMode: "demo",
      hotels: [aliz, hilton],
      listings: [
        {
          platform: "dayuse",
          platformHotelId: "aliz",
          name: aliz.name,
          url: "https://example.test/dayuse/aliz",
          slots: [],
          offers: [],
          capturedAt: NOW.toISOString(),
          via: "fetch",
        },
      ],
    },
    inventory: { mode: "demo", capturedAt: NOW.toISOString(), hotels: [] },
    leads: [lead(aliz, 1, [contact]), lead(hilton, 2)],
    radar: emptyRadar(),
    alerts: [
      { id: "a1", date: "2026-12-11", type: "new_listing", severity: "high", title: "Aliz Hotel appeared on Dayuse" },
      { id: "a0", date: "2026-12-01", type: "delisted", severity: "low", title: "Old alert" },
    ],
    brief: null,
    runs: [],
  };
}

/** Inventory shaped like the client's export, with values that must never reach an anonymous response. */
export const PRIVATE_NAME = "PRIVATE-ONLY Hotel Zeta";
export const PRIVATE_PRICE = 4321.99;
export const privateInventory: NapprInventory = {
  mode: "private",
  capturedAt: "2026-12-11T12:00:00.000Z",
  hotels: [
    {
      hotelId: "999001",
      name: PRIVATE_NAME,
      source: "aggregator",
      slots: [{ start: "11:00", end: "15:00", durationMin: 240 }],
      offers: [
        { slot: { start: "11:00", end: "15:00", durationMin: 240 }, price: PRIVATE_PRICE, currency: "USD", date: "2026-12-12" },
      ],
      fromPrice: PRIVATE_PRICE,
    },
  ],
  dateRange: { from: "2026-12-12", to: "2026-12-14" },
};

