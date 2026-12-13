/**
 * Lead scoring. 100 points in Jared's order of importance: day-use evidence (45), location and demand
 * (30), direct-relationship likelihood (25); then a quality gate multiplies the total. Every point carries a
 * plain-language reason, and the explanation is assembled from those reasons only.
 */
import { PLATFORMS, SIGNAL_MAX, TIER_MIN } from "../../shared/constants";
import type {
  Contact,
  ContactRole,
  Hotel,
  Lead,
  LeadScore,
  PlatformId,
  PlatformPresence,
  ScoreReason,
  Segment,
  SignalId,
  Tier,
  TimeSlot,
  ZoneId,
} from "../../shared/types";

const COMPETITORS: PlatformId[] = ["dayuse", "hotelsbyday", "byhours", "daybreak", "resortpass"];

const PRIORITY_ZONE_POINTS: Partial<Record<ZoneId, number>> = { midtown: 30, penn: 30, jfk: 30, fidi: 28, lga: 28 };

/** Decision-makers in the order Jared asked for. */
export const ROLE_ORDER: ContactRole[] = ["gm", "dos", "dorm", "owner", "hotel_manager", "other"];
const DECISION_ROLES = new Set<ContactRole>(["gm", "dos", "dorm", "owner", "hotel_manager"]);

const ROLE_LABEL: Record<ContactRole, string> = {
  gm: "General Manager",
  dos: "Director of Sales",
  dorm: "Director of Revenue",
  owner: "Owner",
  hotel_manager: "Hotel Manager",
  other: "Contact",
};

export function formatHour(time: string): string {
  const [h, m] = time.split(":").map(Number);
  if (h === 24 || h === 0) return m ? `12:${String(m).padStart(2, "0")}am` : "midnight";
  if (h === 12) return m ? `12:${String(m).padStart(2, "0")}pm` : "noon";
  const suffix = h < 12 ? "am" : "pm";
  const hour = h % 12;
  return m ? `${hour}:${String(m).padStart(2, "0")}${suffix}` : `${hour}${suffix}`;
}

export function formatSlot(slot: TimeSlot): string {
  return `${formatHour(slot.start)}–${formatHour(slot.end)}`;
}

export function formatPrice(price: number): string {
  return Number.isInteger(price) ? `$${price}` : `$${price.toFixed(2)}`;
}

function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10}\u00A0m` : `${(m / 1000).toFixed(1)}\u00A0km`;
}

/** "from $89, 10am–3pm" for a platform presence; empty when nothing is known. */
export function describeOffer(p: PlatformPresence): string {
  const parts: string[] = [];
  if (p.fromPrice !== undefined) parts.push(`from ${formatPrice(p.fromPrice)}`);
  if (p.slots.length) parts.push(p.slots.slice(0, 2).map(formatSlot).join(", "));
  return parts.join(", ");
}

function presence(hotel: Hotel, platform: PlatformId): PlatformPresence | undefined {
  return hotel.presence.find((p) => p.platform === platform);
}

function withDetail(text: string, p: PlatformPresence): string {
  const detail = describeOffer(p);
  return detail ? `${text} (${detail})` : text;
}

function evidenceReasons(hotel: Hotel): ScoreReason[] {
  const reasons: ScoreReason[] = [];
  const add = (points: number, reason: string, sourceUrl?: string) => reasons.push({ signal: "evidence", points, reason, sourceUrl });

  const dayuse = presence(hotel, "dayuse");
  if (dayuse) add(25, withDetail("Sells day rooms on Dayuse", dayuse), dayuse.url);

  // Every site the hotel is listed on earns the same per-site points with the same reason, whichever site it is
  // Nothing in the points singles out how a hotel reaches Nappr.
  const others = COMPETITORS.filter((p) => p !== "dayuse")
    .map((p) => presence(hotel, p))
    .filter((p): p is PlatformPresence => Boolean(p));
  let otherPoints = 0;
  for (const p of others) {
    const points = Math.min(otherPoints === 0 ? 10 : 5, 15 - otherPoints);
    otherPoints += points;
    add(points, withDetail(`Also listed on ${PLATFORMS[p.platform].label}`, p), p.url);
  }

  const direct = presence(hotel, "direct");
  if (direct) {
    const evidence = direct.evidence ? `: “${direct.evidence}”` : "";
    add(15, `Sells daytime stays on its own website${evidence}`, direct.url);
  }

  if (reasons.length === 0) {
    const airport = hotel.zone.anchors.find((a) => a.kind === "airport");
    const nearAirport = hotel.zone.id === "jfk" || hotel.zone.id === "lga" || (airport !== undefined && airport.distanceM <= 3000);
    if (nearAirport) add(5, `No day-use listing found, but it is an airport hotel${airport ? ` (${formatDistance(airport.distanceM)} from ${airport.name})` : ""}, where layover guests book by the hour`);
    const transit = hotel.zone.anchors.find((a) => a.kind === "transit");
    if (transit && transit.distanceM <= 400) add(3, `No day-use listing found, but it is ${formatDistance(transit.distanceM)} from ${transit.name}, where travelers wait between trains`);
    if (reasons.length === 0) add(0, "No day-use listing or daytime offer found yet");
  }
  const capped = capSignal(reasons, SIGNAL_MAX.evidence);
  // Already bookable on Nappr, a public fact: its own line, a small deduction (there is less to add), never below 0.
  const nappr = presence(hotel, "nappr");
  if (nappr || hotel.napprStatus !== "not_on_nappr") {
    const points = Math.max(NAPPR_LISTED_POINTS, -sumPoints(capped));
    capped.push({ signal: "evidence", points, reason: "Already on Nappr’s public page", sourceUrl: nappr?.url });
  }
  return capped;
}

/** The evidence line for a hotel already on Nappr's public page. */
export const NAPPR_LISTED_POINTS = -3;

/** Trim the last reasons so a signal never exceeds its maximum; a reason left with no points is dropped. */
function capSignal(reasons: ScoreReason[], max: number): ScoreReason[] {
  let left = max;
  const out: ScoreReason[] = [];
  for (const r of reasons) {
    const points = Math.min(r.points, left);
    left -= points;
    if (points > 0 || r.points === 0) out.push({ ...r, points });
  }
  return out;
}

function locationReasons(hotel: Hotel): ScoreReason[] {
  const zone = hotel.zone;
  const zonePoints = PRIORITY_ZONE_POINTS[zone.id];
  const nearest = zone.anchors.slice(0, 2).map((a) => `${formatDistance(a.distanceM)} from ${a.name}`);
  if (zonePoints !== undefined) {
    const near = nearest.length ? ` (${nearest.join(", ")})` : "";
    return [{ signal: "location", points: zonePoints, reason: `${zone.label}, one of Nappr’s NYC priority zones${near}` }];
  }

  const reasons: ScoreReason[] = [{ signal: "location", points: 6, reason: `In ${zone.label}, outside the priority zones` }];
  const add = (points: number, reason: string) => reasons.push({ signal: "location", points, reason });
  for (const a of zone.anchors) {
    const d = formatDistance(a.distanceM);
    if (a.kind === "airport" && a.distanceM <= 5000) add(8, `${d} from ${a.name}: layover and early-arrival demand`);
    else if (a.kind === "airport" && a.distanceM <= 10000) add(4, `${d} from ${a.name}`);
    else if (a.kind === "transit" && a.distanceM <= 800) add(6, `${d} from ${a.name}: travelers between trains`);
    else if (a.kind === "transit" && a.distanceM <= 1500) add(3, `${d} from ${a.name}`);
    else if (a.kind === "hospital" && a.distanceM <= 1000) add(4, `${d} from ${a.name}: patients’ families and shift workers`);
    else if (a.kind === "business" && a.distanceM <= 1500) add(4, `${d} from ${a.name}: business travelers between meetings`);
    else if (a.kind === "tourist" && a.distanceM <= 1000) add(4, `${d} from ${a.name}: visitors who need a base for the day`);
  }
  if (zone.anchors.length === 0) reasons[0] = { ...reasons[0], reason: `${reasons[0].reason}; exact location unknown` };
  return capSignal(reasons, 22);
}

/** An address an approval may send to: published by the hotel, or confirmed by an email finder. Never a guess. */
export function hasSendableEmail(c: Pick<Contact, "email" | "emailStatus">): boolean {
  return !!c.email && (c.emailStatus === "published" || c.emailStatus === "verified");
}

/**
 * Who a draft is addressed to: a decision-maker who can actually be written to comes first (a verified director of
 * sales before a general manager with no address), then seniority of role, then confidence.
 */
export function primaryContact(contacts: Contact[]): Contact | undefined {
  return [...contacts]
    .filter((c) => DECISION_ROLES.has(c.role))
    .sort(
      (a, b) =>
        Number(hasSendableEmail(b)) - Number(hasSendableEmail(a)) ||
        ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) ||
        b.confidence - a.confidence,
    )[0];
}

function relationshipReasons(hotel: Hotel, contacts: Contact[]): ScoreReason[] {
  const reasons: ScoreReason[] = [];
  const add = (points: number, reason: string, sourceUrl?: string) => reasons.push({ signal: "relationship", points, reason, sourceUrl });
  const b = hotel.brand;
  switch (b.kind) {
    case "independent":
      add(12, "Independent hotel: the owner or GM can sign");
      break;
    case "soft_brand":
      add(8, `${b.name} is a soft brand of ${b.parent}: independently run, so the hotel decides locally`);
      break;
    case "franchise":
      add(8, `${b.name} (${b.parent}) is usually franchised: the owner’s GM can decide distribution`);
      break;
    case "managed_chain":
      add(4, `${b.name} (${b.parent}) is a large managed chain: decisions often sit with a regional office`);
      break;
    case "unknown":
      add(6, `Brand affiliation unclear (${b.name ?? "unknown"})`);
      break;
  }

  const c = primaryContact(contacts);
  if (!c) {
    add(0, "No decision-maker found yet");
    return reasons;
  }
  const source = c.sources[0]?.url;
  add(6, `Decision-maker identified: ${c.name}, ${c.title || ROLE_LABEL[c.role]}`, source);
  if (c.email && (c.emailStatus === "published" || c.emailStatus === "verified")) {
    add(4, `Business email ${c.emailStatus === "published" ? "published on the hotel’s site" : "verified"}`, source);
  } else if (c.email && c.emailStatus === "pattern") {
    add(2, "Email is an unverified pattern from the hotel’s domain", source);
  }
  if (c.linkedinUrl) add(3, "LinkedIn profile found", c.linkedinUrl);
  return capSignal(reasons, SIGNAL_MAX.relationship);
}

interface Gate {
  multiplier: number;
  deprioritizedReason?: string;
  reason: string;
}

/**
 * A guest rating counts only with at least this many reviews behind it. Below that one stay moves the average by a
 * tenth of a point or more (a single 1-star review takes 19 five-star ones from 5.0 to 4.8), so a 4.8 from 5 reviews
 * is no more proof of quality than no rating at all, and a 3.3 from 4 reviews is no proof of a poor hotel.
 */
export const MIN_REVIEWS = 20;

function qualityGate(hotel: Hotel): Gate {
  const { rating, stars, reviewCount } = hotel;
  const ratingText = rating !== undefined ? `${rating.toFixed(1)}/5${reviewCount ? ` from ${reviewCount} reviews` : ""}` : "";
  if (hotel.isMotel) return { multiplier: 0.5, deprioritizedReason: "Motel: below Nappr’s quality bar", reason: "Motel: below Nappr’s quality bar (score halved)" };
  if (stars !== undefined && stars < 2.5) {
    return { multiplier: 0.5, deprioritizedReason: `${stars}-star property: below Nappr’s quality bar`, reason: `${stars} stars, below the 2.5-star minimum (score halved)` };
  }
  if (rating === undefined) return { multiplier: 0.9, reason: "Guest rating unknown (score x0.9 until we have one)" };
  if (reviewCount === undefined || reviewCount < MIN_REVIEWS) {
    const few = reviewCount ? `only ${reviewCount} review${reviewCount === 1 ? "" : "s"}` : "an unknown number of reviews";
    return {
      multiplier: 0.9,
      reason: `Rated ${rating.toFixed(1)}/5 from ${few}: too few to judge, so treated as unknown until there are ${MIN_REVIEWS} (score x0.9)`,
    };
  }
  if (rating < 3.5) {
    return { multiplier: 0.5, deprioritizedReason: `Rated ${ratingText}: poorly rated`, reason: `Rated ${ratingText}, below 3.5 (score halved)` };
  }
  if (rating < 3.8) return { multiplier: 0.85, reason: `Rated ${ratingText}, a little under the 3.8 bar (score x0.85)` };
  const starsText = stars !== undefined ? `${stars} stars, ` : "";
  return { multiplier: 1, reason: `Meets the quality bar: ${starsText}rated ${ratingText}` };
}

/** A hotel Nappr already has directly is not a lead (buildLeads drops it); it is reported as on Nappr. */
function segmentOf(hotel: Hotel): Segment {
  if (hotel.napprStatus !== "not_on_nappr") return "convert_direct";
  const sellsSomewhere = hotel.presence.some((p) => p.platform !== "nappr");
  return sellsSomewhere ? "net_new" : "whitespace";
}

function tierOf(total: number): Tier {
  if (total >= TIER_MIN.A) return "A";
  if (total >= TIER_MIN.B) return "B";
  return "C";
}

/**
 * The explanation shown to Jared: the strongest reason of each signal, in his order (evidence, location,
 * relationship), then the quality gate when it changed the score. Built only from `reasons`.
 */
function explain(reasons: ScoreReason[], gate: Gate): string {
  const order: SignalId[] = ["evidence", "location", "relationship"];
  const sentences = order.map((signal) => {
    const own = reasons.filter((r) => r.signal === signal);
    return own.reduce((best, r) => (r.points > best.points ? r : best), own[0])?.reason;
  });
  if (gate.multiplier < 1) sentences.push(gate.reason);
  return sentences
    .filter((s): s is string => Boolean(s))
    .map((s) => (s.endsWith(".") ? s : `${s}.`))
    .join(" ");
}

const sumPoints = (rs: ScoreReason[]) => rs.reduce((acc, r) => acc + r.points, 0);

/** Deterministic 100-point score with reasons. */
export function scoreLead(hotel: Hotel, contacts: Contact[]): LeadScore {
  const evidence = evidenceReasons(hotel);
  const location = locationReasons(hotel);
  const relationship = relationshipReasons(hotel, contacts);
  const gate = qualityGate(hotel);
  const reasons: ScoreReason[] = [...evidence, ...location, ...relationship, { signal: "quality", points: 0, reason: gate.reason }];
  const e = sumPoints(evidence);
  const l = sumPoints(location);
  const r = sumPoints(relationship);
  const raw = e + l + r;
  const total = Math.round(raw * gate.multiplier);
  return {
    total,
    raw,
    evidence: e,
    location: l,
    relationship: r,
    qualityMultiplier: gate.multiplier,
    tier: tierOf(total),
    segment: segmentOf(hotel),
    deprioritized: gate.deprioritizedReason !== undefined,
    deprioritizedReason: gate.deprioritizedReason,
    reasons,
    explanation: explain(reasons, gate),
  };
}

/**
 * Turn hotels into ranked leads. Excludes hotels Nappr already has directly. Deprioritized hotels stay in the list
 * and simply rank by their (halved) score. Sorted by score, rank starts at 1.
 */
export function buildLeads(hotels: Hotel[], contactsByHotel: Record<string, Contact[]>): Lead[] {
  const leads = hotels
    .filter((h) => h.napprStatus !== "direct")
    .map((hotel) => {
      const contacts = contactsByHotel[hotel.id] ?? [];
      return { hotel, contacts, score: scoreLead(hotel, contacts), primaryContactId: primaryContact(contacts)?.id };
    });
  leads.sort(
    (a, b) =>
      b.score.total - a.score.total ||
      b.score.evidence - a.score.evidence ||
      b.score.location - a.score.location ||
      a.hotel.name.localeCompare(b.hotel.name),
  );
  return leads.map((l, i) => ({ id: l.hotel.id, rank: i + 1, ...l }));
}
