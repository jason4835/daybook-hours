/**
 * DEV ONLY. Typed sample objects for the /kit gallery, UI tests and the local mock API
 * (src/dev/vite.mock.config.ts). Never imported by a shipped screen.
 * Hotel names, slots and prices are modelled on the public fixtures; contacts are invented and
 * marked "sample" so they can never be mistaken for real people.
 */
import type {
  Freshness,
  InventoryStatus,
  Kpi,
  LeadDetail,
  LeadRow,
  LeadsResponse,
  MapHotel,
  RadarResponse,
  RunSummary,
  RunsResponse,
  SessionInfo,
  Summary,
} from "@shared/api";
import type {
  Alert,
  Brief,
  Contact,
  Hotel,
  Lead,
  NapprStatus,
  OutreachDraft,
  PlatformId,
  PriceComparison,
  Run,
  RunStep,
  ScoreReason,
  Segment,
  SlotComparison,
  StringCall,
  TimeSlot,
  ZoneId,
} from "@shared/types";
// Relative import: this file is also loaded by the mock Vite config, where aliases are not yet active.
import { PLATFORMS, ZONES } from "../../shared/constants";

const NOW = "2026-12-11T11:02:00.000Z";

export const sampleSession: SessionInfo = {
  workspace: "v-sample",
  signedIn: false,
  mode: "demo",
  privateAvailable: true,
  loginRequired: false,
  stringKey: true,
  llm: false,
  emailSends: false,
};

export const sampleFreshness: Freshness = { snapshotDate: "2026-12-11", capturedAt: NOW, source: "seed" };

function slot(start: string, end: string): TimeSlot {
  const [a, b] = [start, end].map((s) => Number(s.split(":")[0]) * 60 + Number(s.split(":")[1] ?? 0));
  return { start, end, durationMin: b - a };
}

interface Spec {
  name: string;
  zone: ZoneId;
  lat: number;
  lng: number;
  address: string;
  stars: number;
  rating: number;
  reviews: number;
  brand?: string;
  independent: boolean;
  nappr: NapprStatus;
  platforms: Partial<Record<PlatformId, { slots: [string, string][]; price?: number }>>;
  e: number;
  l: number;
  r: number;
  status: LeadRow["outreachStatus"];
  contact?: [string, string];
  q?: number;
}

const SPECS: Spec[] = [
  { name: "Moxy NYC Times Square", zone: "midtown", lat: 40.7516, lng: -73.9873, address: "485 7th Ave, New York, NY 10018", stars: 3, rating: 4.3, reviews: 6120, brand: "Moxy", independent: false, nappr: "not_on_nappr", platforms: { dayuse: { slots: [["10:00", "16:00"], ["11:00", "17:00"]], price: 139 }, daybreak: { slots: [["11:00", "16:00"], ["09:00", "16:00"]], price: 148 } }, e: 35, l: 30, r: 17, status: "draft", contact: ["Maya Okafor", "General Manager"] },
  { name: "Hotel Hendricks", zone: "midtown", lat: 40.7505, lng: -73.9845, address: "25 W 38th St, New York, NY 10018", stars: 4, rating: 4.4, reviews: 1890, independent: true, nappr: "via_aggregator", platforms: { nappr: { slots: [["09:00", "17:00"]], price: 125 }, hotelsbyday: { slots: [["09:00", "17:00"]], price: 119 }, dayuse: { slots: [["10:00", "18:00"]], price: 99 }, daybreak: { slots: [["10:00", "18:00"]], price: 100 } }, e: 40, l: 30, r: 21, status: "approved", contact: ["Ben Castellano", "Director of Sales"] },
  { name: "Hilton Garden Inn Queens - JFK Airport", zone: "jfk", lat: 40.6681, lng: -73.7987, address: "148-18 134th St, Jamaica, NY 11430", stars: 3, rating: 4.1, reviews: 2210, brand: "Hilton Garden Inn", independent: false, nappr: "not_on_nappr", platforms: { dayuse: { slots: [["08:00", "14:00"], ["12:00", "18:00"]], price: 119 }, daybreak: { slots: [["10:00", "14:30"], ["12:00", "16:30"], ["09:00", "17:00"]], price: 127 } }, e: 35, l: 30, r: 10, status: "none" },
  { name: "The Essence Hotel at JFK", zone: "jfk", lat: 40.6702, lng: -73.7896, address: "144-26 153rd Ct, Jamaica, NY 11434", stars: 3, rating: 4.0, reviews: 640, independent: true, nappr: "not_on_nappr", platforms: { daybreak: { slots: [["14:00", "20:00"], ["13:00", "19:00"], ["11:00", "17:00"]], price: 81 }, direct: { slots: [["10:00", "16:00"]] } }, e: 35, l: 30, r: 12, status: "none" },
  { name: "Aloft Manhattan Downtown - Financial District", zone: "fidi", lat: 40.7086, lng: -74.0079, address: "49-53 Ann St, New York, NY 10038", stars: 3, rating: 3.9, reviews: 1198, brand: "Aloft", independent: false, nappr: "via_aggregator", platforms: { nappr: { slots: [["09:00", "17:00"]], price: 125 }, hotelsbyday: { slots: [["09:00", "17:00"]], price: 115 }, dayuse: { slots: [["08:00", "18:00"]], price: 109 } }, e: 40, l: 28, r: 8, status: "draft", contact: ["Priya Raman", "General Manager"] },
  { name: "Wyndham Garden Chinatown", zone: "manhattan_other", lat: 40.7142, lng: -73.9967, address: "93 Bowery, New York, NY 10002", stars: 3, rating: 3.9, reviews: 1352, brand: "Wyndham Garden", independent: false, nappr: "via_aggregator", platforms: { nappr: { slots: [["10:00", "16:00"]], price: 129 }, hotelsbyday: { slots: [["10:00", "16:00"]], price: 129 }, daybreak: { slots: [["10:00", "16:00"]], price: 116 } }, e: 30, l: 18, r: 12, status: "none" },
  { name: "Best Western Premier Herald Square", zone: "penn", lat: 40.7489, lng: -73.9897, address: "50 W 36th St, New York, NY 10018", stars: 3, rating: 4.2, reviews: 870, brand: "Best Western Premier", independent: false, nappr: "via_aggregator", platforms: { nappr: { slots: [["10:00", "17:00"]], price: 110 }, hotelsbyday: { slots: [["10:00", "17:00"]], price: 110 } }, e: 35, l: 30, r: 15, status: "skipped" },
  { name: "LaGuardia Plaza Hotel", zone: "lga", lat: 40.7687, lng: -73.8789, address: "104-04 Ditmars Blvd, East Elmhurst, NY 11369", stars: 3, rating: 3.7, reviews: 1430, independent: true, nappr: "not_on_nappr", platforms: { dayuse: { slots: [["07:00", "19:00"]], price: 89 } }, e: 25, l: 28, r: 18, status: "none", q: 0.85 },
  { name: "The Draper, Tapestry Collection by Hilton", zone: "midtown", lat: 40.7484, lng: -73.9877, address: "31 W 33rd St, New York, NY 10001", stars: 4, rating: 4.5, reviews: 410, brand: "Tapestry Collection", independent: false, nappr: "via_aggregator", platforms: { nappr: { slots: [["11:00", "17:00"]], price: 159 }, hotelsbyday: { slots: [["11:00", "17:00"]], price: 149 }, byhours: { slots: [["11:30", "14:30"], ["12:00", "18:00"]], price: 79 } }, e: 40, l: 30, r: 16, status: "sent", contact: ["Tom Lindqvist", "Director of Revenue Management"] },
  { name: "Arlo Midtown", zone: "midtown", lat: 40.7561, lng: -73.9952, address: "351 W 38th St, New York, NY 10018", stars: 4, rating: 4.4, reviews: 3020, brand: "Arlo", independent: true, nappr: "not_on_nappr", platforms: { direct: { slots: [["10:00", "18:00"]] } }, e: 15, l: 30, r: 21, status: "none" },
  { name: "Holiday Inn Express Brooklyn", zone: "brooklyn", lat: 40.6763, lng: -73.9853, address: "625 Union St, Brooklyn, NY 11215", stars: 2.5, rating: 3.4, reviews: 900, brand: "Holiday Inn Express", independent: false, nappr: "not_on_nappr", platforms: { dayuse: { slots: [["09:00", "15:00"]], price: 79 } }, e: 25, l: 10, r: 8, status: "none", q: 0.5 },
  { name: "Pod Times Square", zone: "midtown", lat: 40.7593, lng: -73.9934, address: "400 W 42nd St, New York, NY 10036", stars: 3, rating: 4.2, reviews: 5100, brand: "Pod", independent: true, nappr: "not_on_nappr", platforms: {}, e: 4, l: 30, r: 21, status: "none" },
];

function rowsAndLeads() {
  const rows: LeadRow[] = [];
  const leads: Lead[] = [];
  // Ranked the way the server ranks (engine/score/score.ts buildLeads): score, then evidence, then location, then name.
  const scored = (s: (typeof SPECS)[number]) => Math.round((s.e + s.l + s.r) * (s.q ?? 1));
  const ranked = [...SPECS].sort((a, b) => scored(b) - scored(a) || b.e - a.e || b.l - a.l || a.name.localeCompare(b.name));
  ranked.forEach((s, i) => {
    const id = s.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const q = s.q ?? 1;
    const raw = s.e + s.l + s.r;
    const total = Math.round(raw * q);
    const tier = total >= 75 ? "A" : total >= 55 ? "B" : "C";
    const plats = (Object.keys(s.platforms) as PlatformId[]).filter((p) => p !== "nappr");
    const segment: Segment = s.nappr !== "not_on_nappr" ? "convert_direct" : plats.length ? "net_new" : "whitespace";
    const platformsAll = (["nappr", ...plats] as PlatformId[]).filter((p) => s.platforms[p]);
    // The signed-in view names an aggregator: samples rotate through the hotel's own listing sites, so none is singled out.
    const sites = plats.filter((p) => p !== "direct");
    const via: PlatformId | undefined = s.nappr === "via_aggregator" && sites.length ? sites[i % sites.length] : undefined;
    const fromPrices = plats.map((p) => s.platforms[p]?.price).filter((n): n is number => n != null);
    rows.push({
      id,
      rank: i + 1,
      name: s.name,
      zone: s.zone,
      zoneLabel: ZONES[s.zone].label,
      neighborhood: undefined,
      address: s.address,
      stars: s.stars,
      rating: s.rating,
      reviewCount: s.reviews,
      brandName: s.brand,
      independent: s.independent,
      napprStatus: s.nappr,
      napprVia: via,
      platforms: platformsAll,
      sellsDirect: !!s.platforms.direct,
      score: total,
      evidence: s.e,
      location: s.l,
      relationship: s.r,
      tier,
      segment,
      deprioritized: q <= 0.5,
      fromPrice: fromPrices.length ? Math.min(...fromPrices) : undefined,
      slots: (Object.entries(s.platforms) as [PlatformId, { slots: [string, string][] }][]).map(([platform, v]) => ({ platform, start: v.slots[0][0], end: v.slots[v.slots.length - 1][1] })),
      contactName: s.contact?.[0],
      contactTitle: s.contact?.[1],
      hasEmail: !!s.contact,
      hasLinkedin: !!s.contact,
      outreachStatus: s.status,
      lat: s.lat,
      lng: s.lng,
    });

    const reasons: ScoreReason[] = [];
    if (s.platforms.dayuse) reasons.push({ signal: "evidence", points: 25, reason: "Listed on Dayuse, the biggest day-use marketplace", sourceUrl: PLATFORMS.dayuse.url });
    const others = plats.filter((p) => p !== "dayuse" && p !== "direct");
    others.forEach((p, k) => reasons.push({ signal: "evidence", points: k === 0 ? 10 : 5, reason: `Also sells day rooms on ${PLATFORMS[p].label}`, sourceUrl: PLATFORMS[p].url }));
    if (s.platforms.direct) reasons.push({ signal: "evidence", points: 15, reason: "Sells day stays on its own website", sourceUrl: "https://example.com/day-use" });
    if (!plats.length) reasons.push({ signal: "evidence", points: s.e, reason: "No listing found; near a transit hub with a long checkout-to-check-in gap" });
    reasons.push({ signal: "location", points: s.l, reason: ZONES[s.zone].priority ? `In ${ZONES[s.zone].label}, one of the five priority zones` : `${ZONES[s.zone].label}, 600 m from the nearest demand anchor` });
    reasons.push({ signal: "relationship", points: s.independent ? 12 : 8, reason: s.independent ? "Independent hotel: the owner can sign" : `${s.brand}: franchise with local decision-making` });
    if (s.contact) {
      reasons.push({ signal: "relationship", points: 6, reason: `Decision-maker identified: ${s.contact[1]}` });
      reasons.push({ signal: "relationship", points: 3, reason: "LinkedIn profile found" });
    }
    if (q < 1) reasons.push({ signal: "quality", points: 0, reason: q === 0.5 ? `Rated ${s.rating} (below 3.5)` : `Rated ${s.rating} (3.5 to 3.79)` });

    const contacts: Contact[] = s.contact
      ? [
          {
            id: `${id}-c1`,
            name: s.contact[0],
            title: `${s.contact[1]}, ${s.name}`,
            role: s.contact[1].startsWith("General") ? "gm" : s.contact[1].includes("Sales") ? "dos" : "dorm",
            email: `${s.contact[0].toLowerCase().replace(" ", ".")}@example.com`,
            emailStatus: i % 2 ? "published" : "pattern",
            linkedinUrl: `https://www.linkedin.com/in/${s.contact[0].toLowerCase().replace(" ", "-")}`,
            confidence: 0.82,
            sources: [{ label: "LinkedIn search result", url: `https://www.linkedin.com/in/${s.contact[0].toLowerCase().replace(" ", "-")}`, kind: "linkedin" }],
            foundAt: NOW,
          },
        ]
      : [];

    const hotel: Hotel = {
      id,
      name: s.name,
      normalizedName: id,
      address: s.address,
      city: "New York",
      state: "NY",
      lat: s.lat,
      lng: s.lng,
      zone: { id: s.zone, label: ZONES[s.zone].label, priority: ZONES[s.zone].priority, basis: "coordinates", anchors: [{ kind: "transit", name: "Penn Station", distanceM: 450 }, { kind: "business", name: "Midtown", distanceM: 300 }] },
      stars: s.stars,
      rating: s.rating,
      reviewCount: s.reviews,
      ratingSource: "dayuse",
      brand: s.independent ? { kind: "independent" } : { name: s.brand, parent: "Marriott", kind: "franchise" },
      isMotel: false,
      website: "https://example.com",
      presence: (Object.entries(s.platforms) as [PlatformId, { slots: [string, string][]; price?: number }][]).map(([platform, v]) => ({
        platform,
        url: platform === "direct" ? "https://example.com/day-use" : PLATFORMS[platform].url,
        fromPrice: v.price,
        currency: "USD",
        slots: v.slots.map(([a, b]) => slot(a, b)),
        offers: [],
        capturedAt: NOW,
        evidence: platform === "direct" ? "Day rooms from 10am to 6pm, book by phone" : undefined,
      })),
      napprStatus: s.nappr,
      napprVia: via,
      matchConfidence: 0.94,
      sources: [{ label: "Dayuse listing", url: PLATFORMS.dayuse.url, kind: "listing", capturedAt: NOW }],
    };
    leads.push({
      id,
      rank: i + 1,
      hotel,
      contacts,
      primaryContactId: contacts[0]?.id,
      score: {
        total,
        raw,
        evidence: s.e,
        location: s.l,
        relationship: s.r,
        qualityMultiplier: q,
        tier,
        segment,
        deprioritized: q <= 0.5,
        deprioritizedReason: q <= 0.5 ? `Rated ${s.rating}, below Nappr's quality bar` : undefined,
        reasons,
        explanation: "Sample explanation assembled from the reasons below.",
      },
    });
  });
  return { rows, leads };
}

const built = rowsAndLeads();
export const sampleRows = built.rows;
export const sampleLeads = built.leads;

export function sampleOutreach(lead: Lead): OutreachDraft | null {
  const row = sampleRows.find((r) => r.id === lead.id)!;
  if (row.outreachStatus === "none") return null;
  const c = lead.contacts[0];
  return {
    hotelId: lead.id,
    contactId: c?.id,
    subject: `Daytime bookings for ${lead.hotel.name}`,
    body: `Hi ${c ? c.name.split(" ")[0] : "there"},\n\nI saw ${lead.hotel.name} already sells day rooms, 10am to 4pm. Nappr is a day-use marketplace with 6,100+ hotels in 41 countries and territories, and travellers book stays of 2 to 12 hours.\n\nWorking with us directly means you set the rooms, times and prices, and earn from rooms that would otherwise sit empty between checkout and check-in. No exclusivity, and you stay in control of inventory.\n\nWould a 15-minute call next week be useful? I can share how hotels near you use daytime stays.\n\nBest,\nJared Lerner\nFounder, Nappr`,
    linkedinNote: `Hi ${c ? c.name.split(" ")[0] : "there"}, I run Nappr (day-use stays, 6,100+ hotels). Saw ${lead.hotel.name} sells day rooms; would love 15 minutes on a direct partnership.`,
    status: row.outreachStatus as OutreachDraft["status"],
    generatedBy: "template",
    createdAt: NOW,
    approvedAt: row.outreachStatus === "approved" || row.outreachStatus === "sent" ? NOW : undefined,
    approvedBy: row.outreachStatus === "approved" || row.outreachStatus === "sent" ? "nappr" : undefined,
    sentAt: row.outreachStatus === "sent" ? NOW : undefined,
  };
}

function priceFor(lead: Lead): PriceComparison[] {
  const n = lead.hotel.presence.find((p) => p.platform === "nappr");
  if (!n || n.fromPrice == null) return [];
  return lead.hotel.presence
    .filter((p) => p.platform !== "nappr" && p.platform !== "direct" && p.fromPrice != null)
    .map((p) => {
      const delta = Math.round(((n.fromPrice! - p.fromPrice!) / p.fromPrice!) * 1000) / 10;
      const ns = n.slots[0];
      const cs = p.slots[0];
      return {
        hotelId: lead.id,
        name: lead.hotel.name,
        zone: lead.hotel.zone.id,
        nappr: { platform: "nappr", price: n.fromPrice!, perHour: Math.round((n.fromPrice! / (ns.durationMin / 60)) * 100) / 100, slot: ns, basis: "from_price", url: n.url },
        competitor: { platform: p.platform, price: p.fromPrice!, perHour: Math.round((p.fromPrice! / (cs.durationMin / 60)) * 100) / 100, slot: cs, basis: "from_price", url: p.url },
        deltaPct: delta,
        flag: delta >= 5 ? "nappr_higher" : delta <= -5 ? "nappr_lower" : "parity",
      } satisfies PriceComparison;
    });
}

function slotsFor(lead: Lead): SlotComparison | null {
  const n = lead.hotel.presence.find((p) => p.platform === "nappr");
  if (!n) return null;
  const competitors = lead.hotel.presence.filter((p) => p.platform !== "nappr").map((p) => ({ platform: p.platform, slots: p.slots }));
  const flags: SlotComparison["flags"] = [];
  const ns = Math.min(...n.slots.map((s) => Number(s.start.slice(0, 2))));
  const ne = Math.max(...n.slots.map((s) => Number(s.end.slice(0, 2))));
  if (competitors.some((c) => c.slots.some((s) => Number(s.start.slice(0, 2)) < ns))) flags.push("competitor_earlier");
  if (competitors.some((c) => c.slots.some((s) => Number(s.end.slice(0, 2)) > ne))) flags.push("competitor_later");
  return { hotelId: lead.id, name: lead.hotel.name, zone: lead.hotel.zone.id, nappr: n.slots, competitors, flags };
}

export function sampleDetail(id: string): LeadDetail | null {
  const lead = sampleLeads.find((l) => l.id === id);
  if (!lead) return null;
  return { lead, outreach: sampleOutreach(lead), prices: priceFor(lead), slots: slotsFor(lead), contactsSearched: lead.contacts.length > 0 || lead.rank % 3 === 0 };
}

export function sampleLeadsResponse(filter: (r: LeadRow) => boolean = () => true): LeadsResponse {
  const facets: LeadsResponse["facets"] = { zone: {}, segment: {}, tier: {}, status: {} };
  for (const r of sampleRows) {
    facets.zone[r.zone] = (facets.zone[r.zone] ?? 0) + 1;
    facets.segment[r.segment] = (facets.segment[r.segment] ?? 0) + 1;
    facets.tier[r.tier] = (facets.tier[r.tier] ?? 0) + 1;
    facets.status[r.outreachStatus] = (facets.status[r.outreachStatus] ?? 0) + 1;
  }
  const leads = sampleRows.filter(filter);
  return { leads, total: leads.length, facets, freshness: sampleFreshness };
}

export const sampleAlerts: Alert[] = [
  { id: "a1", date: "2026-12-11", type: "new_listing", severity: "high", title: "Moxy NYC Times Square is new on Dayuse, from $139, 10am–4pm", hotelId: "moxy-nyc-times-square", hotelName: "Moxy NYC Times Square", platform: "dayuse", zone: "midtown", sourceUrl: PLATFORMS.dayuse.url },
  { id: "a2", date: "2026-12-11", type: "nappr_less_competitive", severity: "high", title: "Hotel Hendricks is $26 cheaper on Dayuse than on Nappr", hotelId: "hotel-hendricks", hotelName: "Hotel Hendricks", platform: "dayuse", zone: "midtown", before: "$125", after: "$99" },
  { id: "a3", date: "2026-12-11", type: "price_change", severity: "medium", title: "Aloft Manhattan Downtown dropped 12% on HotelsByDay", hotelId: "aloft-manhattan-downtown-financial-district", platform: "hotelsbyday", before: "$131", after: "$115" },
  { id: "a4", date: "2026-12-11", type: "slot_change", severity: "low", title: "The Draper added an 11:30am–2:30pm window on BYHOURS", hotelId: "the-draper-tapestry-collection-by-hilton", platform: "byhours" },
  { id: "a5", date: "2026-12-11", type: "new_direct_seller", severity: "medium", title: "The Essence Hotel at JFK now sells day rooms on its own site", hotelId: "the-essence-hotel-at-jfk", platform: "direct" },
];

const kpis: Kpi[] = [
  { key: "net_new", label: "hotels not on Nappr", value: 143, hint: "on a competitor or direct", href: "/leads?segment=net_new" },
  { key: "priority_gaps", label: "of those in priority zones", value: 38, hint: "in the five zones", href: "/leads?segment=net_new&zone=midtown%2Cpenn%2Cfidi%2Cjfk%2Clga" },
  { key: "convert_direct", label: "hotels on Nappr via an aggregator", value: 64, hint: "on Nappr via aggregator", href: "/leads?segment=convert_direct" },
  { key: "nappr_higher", label: "Nappr dearer", value: 9, hint: "≥5% above a competitor", href: "/radar?tab=prices&flag=nappr_higher" },
  { key: "awaiting_approval", label: "Drafts to review", value: 2, href: "/leads?status=draft" },
  { key: "approved", label: "Approved", value: 1, href: "/leads?status=approved" },
];

export const sampleRunSummary: RunSummary = {
  id: "run_20261211_1100",
  trigger: "daily",
  status: "done",
  startedAt: "2026-12-11T11:00:04.000Z",
  endedAt: "2026-12-11T11:06:41.000Z",
  keyless: false,
  totals: { calls: 64, cached: 12, credits: 141, listings: 498, hotels: 361, leads: 312, alerts: 5 },
  steps: [
    { id: "s1", label: "Dayuse listing", source: "dayuse", status: "done" },
    { id: "s2", label: "HotelsByDay (stealth browser)", source: "hotelsbyday", status: "done" },
    { id: "s3", label: "BYHOURS (stealth browser)", source: "byhours", status: "done" },
    { id: "s4", label: "Nappr public listing", source: "nappr", status: "done" },
    { id: "s5", label: "Resolve and score", source: "score", status: "done" },
  ],
};

export const sampleSummary: Summary = {
  session: sampleSession,
  freshness: sampleFreshness,
  headline: "38 hotels on Dayuse and DayBreak that Nappr doesn't have are in your priority zones.",
  kpis,
  alerts: sampleAlerts,
  topLeads: sampleRows.slice(0, 5),
  awaitingApproval: sampleRows.filter((r) => r.outreachStatus === "draft"),
  lastRun: sampleRunSummary,
  nextRunAt: "2026-12-12T11:00:00.000Z",
  dailyPaused: false,
};

export const sampleBrief: Brief = {
  weekOf: "2026-12-07",
  generatedAt: NOW,
  headline: "Dayuse added 6 Midtown hotels this week; Nappr is dearer on 9 shared hotels.",
  counts: { newListings: 11, delisted: 2, priceChanges: 7, slotChanges: 4, newDirectSellers: 1, napprLessCompetitive: 9, leadsA: 41, leadsB: 88, gaps: 143 },
  topLeads: sampleRows.slice(0, 3).map((r) => ({ hotelId: r.id, name: r.name, score: r.score, zone: r.zone, reason: "On Dayuse and DayBreak, in Midtown" })),
  topAlerts: sampleAlerts.slice(0, 3),
  summary:
    "Competitor supply grew in Midtown and around JFK. The biggest gap is Dayuse-only hotels near Penn Station. On shared hotels Nappr is dearer by a median 8%, mostly against Dayuse's morning windows.",
  generatedBy: "template",
};

export const sampleMap: MapHotel[] = sampleRows.filter((r) => r.lat && r.lng).map((r) => ({ id: r.id, name: r.name, lat: r.lat!, lng: r.lng!, zone: r.zone, napprStatus: r.napprStatus, platforms: r.platforms, score: r.score, fromPrice: r.fromPrice }));

export const sampleRadar: RadarResponse = {
  freshness: sampleFreshness,
  map: sampleMap,
  radar: {
    generatedAt: NOW,
    inventoryMode: "demo",
    platforms: [
      { platform: "nappr", total: 69, notOnNappr: 0, onNapprViaAggregator: 69, medianFromPrice: 125 },
      { platform: "dayuse", total: 235, notOnNappr: 183, onNapprViaAggregator: 52, medianFromPrice: 119 },
      { platform: "hotelsbyday", total: 78, notOnNappr: 41, onNapprViaAggregator: 37, medianFromPrice: 129 },
      { platform: "byhours", total: 41, notOnNappr: 22, onNapprViaAggregator: 19, medianFromPrice: 89 },
      { platform: "daybreak", total: 39, notOnNappr: 24, onNapprViaAggregator: 15, medianFromPrice: 116 },
      { platform: "resortpass", total: 12, notOnNappr: 10, onNapprViaAggregator: 2, medianFromPrice: 95 },
      { platform: "direct", total: 17, notOnNappr: 13, onNapprViaAggregator: 4 },
    ],
    coverage: (["midtown", "penn", "fidi", "jfk", "lga", "manhattan_other", "brooklyn", "queens"] as ZoneId[]).flatMap((zone, zi) =>
      (["nappr", "dayuse", "hotelsbyday", "byhours", "daybreak", "resortpass", "direct"] as PlatformId[]).map((platform, pi) => {
        const listed = Math.max(0, Math.round(((8 - zi) * 7 + 3) / (pi + 1)) - (pi === 5 ? 3 : 0));
        return { platform, zone, listed, notOnNappr: platform === "nappr" ? 0 : Math.round(listed * 0.6) };
      }),
    ),
    gaps: sampleRows.filter((r) => r.napprStatus === "not_on_nappr" && r.platforms.length).map((r) => ({ hotelId: r.id, name: r.name, zone: r.zone, platforms: r.platforms, fromPrice: r.fromPrice, rating: r.rating, stars: r.stars, leadScore: r.score })),
    prices: sampleLeads.flatMap(priceFor),
    slots: sampleLeads.map(slotsFor).filter((s): s is SlotComparison => !!s),
  },
};

function call(i: number, surface: StringCall["surface"], target: string, ms: number, extra: Partial<StringCall> = {}): StringCall {
  return { id: `c${i}`, at: NOW, surface, target, ok: true, httpStatus: 200, ms, cached: false, keyless: false, credits: surface === "fetch" ? 1 : 5, ...extra };
}

export function sampleRun(status: Run["status"] = "done", id?: string): Run {
  const running = status === "running";
  // Each run in History opens its own record: the same steps, with that run's trigger, times, totals and keyless tier.
  const past = running ? undefined : sampleRuns.runs.find((r) => r.id === id) ?? sampleRunSummary;
  const base: RunStep[] = [
    { id: "s1", label: "Dayuse listing", source: "dayuse", status: "done", startedAt: "2026-12-11T11:00:04Z", endedAt: "2026-12-11T11:00:19Z", detail: "235 hotels across 5 pages", counts: { hotels: 235, pages: 5 }, calls: [1, 2, 3, 4, 5].map((n) => call(n, "fetch", `https://www.dayuse.com/s/united-states/new-york?page=${n}`, 900 + n * 110, { cached: n === 1 })) },
    { id: "s2", label: "DayBreakHotels listing", source: "daybreak", status: "done", startedAt: "2026-12-11T11:00:19Z", endedAt: "2026-12-11T11:00:22Z", detail: "39 properties", counts: { hotels: 39 }, calls: [call(6, "fetch", PLATFORMS.daybreak.url, 2140)] },
    { id: "s3", label: "HotelsByDay (stealth browser)", source: "hotelsbyday", status: running ? "running" : "done", startedAt: "2026-12-11T11:00:22Z", endedAt: running ? undefined : "2026-12-11T11:02:48Z", detail: running ? "Page 3 of 6, dismissed the cookie wall" : "80 hotels across 6 pages; cookie wall dismissed", counts: { hotels: 80, pages: 6 }, watchUrl: running ? "about:blank" : undefined, replayUrl: running ? undefined : "https://example.com/replay", calls: [call(7, "browser", PLATFORMS.hotelsbyday.url, 146000, { sessionId: "sess_sample", credits: undefined })] },
    { id: "s4", label: "BYHOURS (stealth browser)", source: "byhours", status: running ? "pending" : "done", detail: running ? undefined : "41 hotels; search API response captured", calls: running ? [] : [call(8, "browser", PLATFORMS.byhours.url, 38000, { sessionId: "sess_sample2" })], replayUrl: running ? undefined : "https://example.com/replay2" },
    { id: "s5", label: "Google Hotels attributes", source: "google", status: running ? "pending" : "done", detail: running ? undefined : "Stars and ratings for 120 hotels", calls: running ? [] : [call(9, "integration", "googlehotels/search", 1800), call(10, "integration", "googlehotels/hotel", 950, { cached: true })] },
    { id: "s6", label: "Direct sellers", source: "direct", status: running ? "pending" : "skipped", skippedReason: "Search budget for this run used up", calls: running ? [] : [call(11, "search", '"Arlo Midtown" "day use"', 1210, { keyless: true })] },
    { id: "s7", label: "Resolve, score and radar", source: "score", status: running ? "pending" : "done", detail: running ? undefined : "498 listings → 361 hotels → 312 leads", calls: [] },
  ];
  const keyless = !!past?.keyless;
  // Keyless runs use Fetch and Search only, so browser and integration steps are skipped.
  const steps = keyless
    ? base.map((s) => (s.calls.some((c) => c.surface === "browser" || c.surface === "integration") ? { ...s, status: "skipped" as const, detail: undefined, counts: undefined, calls: [], watchUrl: undefined, replayUrl: undefined, skippedReason: "Keyless runs skip the browser and integrations" } : s))
    : base;
  return past
    ? { id: past.id, trigger: past.trigger, status, startedAt: past.startedAt, endedAt: past.endedAt, keyless, steps, totals: past.totals }
    : { id: "run_live", trigger: "manual", status, startedAt: "2026-12-11T11:00:04Z", endedAt: undefined, keyless: false, steps, totals: sampleRunSummary.totals };
}

export const sampleRuns: RunsResponse = {
  runs: [
    sampleRunSummary,
    { ...sampleRunSummary, id: "run_20261210_1100", startedAt: "2026-12-10T11:00:03Z", endedAt: "2026-12-10T11:07:12Z", totals: { calls: 64, cached: 31, credits: 98, listings: 491, hotels: 356, leads: 309, alerts: 3 } },
    { ...sampleRunSummary, id: "run_seed", trigger: "seed", keyless: true, startedAt: "2026-12-09T20:15:00Z", endedAt: "2026-12-09T20:18:00Z", totals: { calls: 64, cached: 0, credits: 0, listings: 480, hotels: 345, leads: 301, alerts: 0 } },
  ],
  schedule: { daily: "0 11 * * *", weekly: "0 12 * * 1", nextDailyAt: "2026-12-12T11:00:00Z", nextWeeklyAt: "2026-12-14T12:00:00Z", dailyPaused: false },
  deploy: null,
  canRun: false,
};

export const sampleInventory: InventoryStatus = { mode: "demo", hotels: 69, offers: 0, capturedAt: NOW, sourceLabel: "Nappr public listing (String Browser)" };
