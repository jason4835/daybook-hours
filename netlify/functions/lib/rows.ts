import type { Kpi, LeadRow, RunSummary } from "../../../shared/api";
import { PLATFORM_ORDER, PRIORITY_ZONES } from "../../../shared/constants";
import { hotelHours } from "../../../engine/clock";
import type { Contact, DataMode, Hotel, Lead, OutreachDraft, PlatformId, Run } from "../../../shared/types";

export function platformsOf(hotel: Hotel): PlatformId[] {
  const listed = new Set(hotel.presence.map((p) => p.platform));
  return PLATFORM_ORDER.filter((platform) => listed.has(platform));
}

/** Lowest comparable price across the platforms the hotel is on. */
export function fromPriceOf(hotel: Hotel): number | undefined {
  const prices = hotel.presence.map((p) => p.fromPrice).filter((price): price is number => price !== undefined);
  return prices.length > 0 ? Math.min(...prices) : undefined;
}

export function primaryContact(lead: Lead): Contact | undefined {
  return lead.contacts.find((c) => c.id === lead.primaryContactId) ?? lead.contacts[0];
}

/**
 * Every window each platform lists, canonical platform order then start time, without repeats: a row's
 * strip must never contradict the hour brush, which counts every window.
 */
function stripSlots(hotel: Hotel): LeadRow["slots"] {
  const slots: LeadRow["slots"] = [];
  for (const platform of platformsOf(hotel)) {
    const seen = new Set<string>();
    const windows = hotel.presence
      .filter((p) => p.platform === platform)
      .flatMap((p) => p.slots)
      .filter((slot) => {
        const key = `${slot.start}-${slot.end}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    for (const slot of windows) slots.push({ platform, start: slot.start, end: slot.end });
  }
  return slots;
}

export function toRow(lead: Lead, outreach: OutreachDraft | undefined): LeadRow {
  const { hotel, score } = lead;
  const contact = primaryContact(lead);
  return {
    id: lead.id,
    rank: lead.rank,
    name: hotel.name,
    zone: hotel.zone.id,
    zoneLabel: hotel.zone.label,
    neighborhood: hotel.neighborhood,
    address: hotel.address,
    stars: hotel.stars,
    rating: hotel.rating,
    reviewCount: hotel.reviewCount,
    brandName: hotel.brand.name,
    independent: hotel.brand.kind === "independent",
    napprStatus: hotel.napprStatus,
    napprVia: hotel.napprVia,
    platforms: platformsOf(hotel),
    sellsDirect: hotel.presence.some((p) => p.platform === "direct"),
    score: score.total,
    evidence: score.evidence,
    location: score.location,
    relationship: score.relationship,
    tier: score.tier,
    segment: score.segment,
    deprioritized: score.deprioritized,
    fromPrice: fromPriceOf(hotel),
    slots: stripSlots(hotel),
    contactName: contact?.name,
    contactTitle: contact?.title,
    hasEmail: Boolean(contact?.email),
    hasLinkedin: Boolean(contact?.linkedinUrl),
    outreachStatus: outreach?.status ?? "none",
    lat: hotel.lat,
    lng: hotel.lng,
    hours: hotelHours(hotel),
  };
}

const PRIORITY = new Set(PRIORITY_ZONES);
const PRIORITY_QUERY = PRIORITY_ZONES.join(",");

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * What "not on Nappr" can honestly claim. In demo mode Nappr's side is only its public New York page, and the
 * client's real inventory is larger, so the claim is limited to that listing.
 */
function napprScope(mode: DataMode): { name: string; short: string } {
  return mode === "demo"
    ? { name: "Nappr’s public New York listing", short: "Nappr’s public listing" }
    : { name: "Nappr", short: "Nappr" };
}

/**
 * Today's three counts: hotels to sign, of those the ones in priority zones, and hotels to convert
 * to a direct relationship. Approvals are shown with the drafts, not as a headline number.
 */
export function kpis(rows: LeadRow[], mode: DataMode): Kpi[] {
  const netNew = rows.filter((r) => r.segment === "net_new");
  const scope = napprScope(mode);
  return [
    {
      key: "net_new",
      label: `hotels not on ${scope.short}`,
      value: netNew.length,
      hint: `Sell a day room on another site and are not on ${scope.name}`,
      href: "/leads?segment=net_new",
    },
    {
      key: "priority_gaps",
      label: "of those in priority zones",
      value: netNew.filter((r) => PRIORITY.has(r.zone)).length,
      hint: "Of those, in Midtown, Penn Station, the Financial District, near JFK or near LaGuardia",
      href: `/leads?segment=net_new&zone=${PRIORITY_QUERY}`,
    },
    {
      key: "convert_direct",
      label: "hotels on Nappr via an aggregator",
      value: rows.filter((r) => r.segment === "convert_direct").length,
      hint: "Candidates for a direct relationship",
      href: "/leads?segment=convert_direct",
    },
  ];
}

/**
 * One plain count sentence, e.g. "41 hotels sell a day room on another site and are not on Nappr's public New York
 * listing; 12 of them are in your priority zones." Counts only: it describes the dataset, never a change.
 */
export function headline(rows: LeadRow[], mode: DataMode): string {
  const nappr = napprScope(mode).name;
  if (rows.length === 0) return `No hotels in the dataset yet. Run a crawl to find hotels that sell a day room and are not on ${nappr}.`;
  const netNew = rows.filter((r) => r.segment === "net_new");
  if (netNew.length === 0) {
    const convert = rows.filter((r) => r.segment === "convert_direct").length;
    return convert > 0
      ? `Every hotel found that sells a day room is already on Nappr; ${count(convert, "is", "are")} on it via an aggregator.`
      : `${count(rows.length, "hotel fits", "hotels fit")} the partner profile; none sells a day room on another site without being on ${nappr}.`;
  }
  const priority = netNew.filter((r) => PRIORITY.has(r.zone)).length;
  const sells = netNew.length === 1 ? "sells a day room on another site and is not" : "sell a day room on another site and are not";
  return `${count(netNew.length, "hotel", "hotels")} ${sells} on ${nappr}; ${priority} of them ${priority === 1 ? "is" : "are"} in your priority zones.`;
}

export function runSummary(run: Run): RunSummary {
  return {
    id: run.id,
    trigger: run.trigger,
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    keyless: run.keyless,
    totals: run.totals,
    steps: run.steps.map((s) => ({ id: s.id, label: s.label, source: s.source, status: s.status })),
  };
}
