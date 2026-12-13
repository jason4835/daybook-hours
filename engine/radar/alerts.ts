/**
 * Alerts from the difference between two snapshots. Listings are compared per platform listing
 * (platform + platform id), so a hotel whose canonical id changes between crawls does not look delisted.
 * Severity follows Jared's data priority: which hotels are listed, then prices, then time slots.
 */
import { PLATFORMS, PRICE_ALERT_PCT } from "../../shared/constants";
import type { Alert, AlertType, Hotel, PlatformId, PlatformPresence, Severity, Snapshot } from "../../shared/types";
import { stableHash } from "../resolve/normalize";
import { describeOffer, formatPrice, formatSlot } from "../score/score";
import { COMPETITORS } from "./coverage";
import { priceComparisons } from "./prices";

const WATCHED: PlatformId[] = [...COMPETITORS, "direct"];

interface Entry {
  hotel: Hotel;
  presence: PlatformPresence;
}

function entries(snapshot: Snapshot): Map<string, Entry> {
  const map = new Map<string, Entry>();
  for (const hotel of snapshot.hotels) {
    for (const presence of hotel.presence) {
      if (!WATCHED.includes(presence.platform)) continue;
      map.set(`${presence.platform}:${presence.platformHotelId ?? presence.url}`, { hotel, presence });
    }
  }
  return map;
}

function crawledPlatforms(snapshot: Snapshot): Set<PlatformId> {
  const set = new Set<PlatformId>(snapshot.listings.map((l) => l.platform));
  for (const h of snapshot.hotels) for (const p of h.presence) set.add(p.platform);
  return set;
}

function slotsText(p: PlatformPresence): string {
  return p.slots.map(formatSlot).join(", ");
}

function alert(
  date: string,
  type: AlertType,
  severity: Severity,
  title: string,
  e: Entry,
  extra: Partial<Pick<Alert, "detail" | "before" | "after">> = {},
): Alert {
  const identity = [type, e.hotel.id, e.presence.platform, extra.before ?? "", extra.after ?? ""].join("|");
  return {
    id: `${type}-${e.hotel.id}-${e.presence.platform}-${stableHash(identity)}`,
    date,
    type,
    severity,
    title,
    hotelId: e.hotel.id,
    hotelName: e.hotel.name,
    platform: e.presence.platform,
    zone: e.hotel.zone.id,
    sourceUrl: e.presence.url,
    ...extra,
  };
}

function newListingAlert(date: string, e: Entry): Alert {
  const { hotel, presence } = e;
  if (presence.platform === "direct") {
    const evidence = presence.evidence ? `: “${presence.evidence}”` : "";
    return alert(date, "new_direct_seller", "high", `${hotel.name} now sells day stays on its own website`, e, {
      detail: `Found on ${presence.url}${evidence}`,
    });
  }
  const offer = describeOffer(presence);
  const notOnNappr = hotel.napprStatus === "not_on_nappr";
  const severity: Severity =
    notOnNappr && hotel.zone.priority && presence.platform === "dayuse" ? "high" : notOnNappr && (hotel.zone.priority || presence.platform === "dayuse") ? "medium" : "low";
  return alert(date, "new_listing", severity, `${PLATFORMS[presence.platform].label} added ${hotel.name} in ${hotel.zone.label}${offer ? ` (${offer})` : ""}`, e, {
    detail: notOnNappr ? "Not on Nappr." : hotel.napprVia ? `On Nappr via ${PLATFORMS[hotel.napprVia].label}.` : "Already on Nappr.",
    after: offer || undefined,
  });
}

function delistedAlert(date: string, e: Entry): Alert {
  const title = `${PLATFORMS[e.presence.platform].label} dropped ${e.hotel.name} (${e.hotel.zone.label})`;
  return alert(date, "delisted", e.presence.platform === "dayuse" ? "medium" : "low", title, e, { before: describeOffer(e.presence) || undefined });
}

function changeAlerts(date: string, before: Entry, after: Entry): Alert[] {
  const out: Alert[] = [];
  const label = PLATFORMS[after.presence.platform].label;
  const was = before.presence.fromPrice;
  const now = after.presence.fromPrice;
  if (was !== undefined && now !== undefined && was > 0 && Math.abs(now - was) / was >= PRICE_ALERT_PCT / 100) {
    const pct = Math.round(((now - was) / was) * 100);
    const severity: Severity = after.presence.platform === "dayuse" || after.hotel.zone.priority ? "medium" : "low";
    out.push(
      alert(date, "price_change", severity, `${after.hotel.name} on ${label}: from ${formatPrice(was)} to ${formatPrice(now)} (${pct > 0 ? "+" : ""}${pct}%)`, after, {
        before: formatPrice(was),
        after: formatPrice(now),
      }),
    );
  }
  const slotsBefore = slotsText(before.presence);
  const slotsAfter = slotsText(after.presence);
  if (slotsBefore && slotsAfter && slotsBefore !== slotsAfter) {
    out.push(
      alert(date, "slot_change", "low", `${after.hotel.name} on ${label} now sells ${slotsAfter} (was ${slotsBefore})`, after, {
        before: slotsBefore,
        after: slotsAfter,
      }),
    );
  }
  return out;
}

function lessCompetitiveAlerts(prev: Snapshot, next: Snapshot): Alert[] {
  const wasHigher = new Set(priceComparisons(prev.hotels).filter((c) => c.flag === "nappr_higher").map((c) => `${c.hotelId}:${c.competitor.platform}`));
  const hotels = new Map(next.hotels.map((h) => [h.id, h]));
  return priceComparisons(next.hotels)
    .filter((c) => c.flag === "nappr_higher" && !wasHigher.has(`${c.hotelId}:${c.competitor.platform}`))
    .map((c) => {
      const hotel = hotels.get(c.hotelId)!;
      const presence = hotel.presence.find((p) => p.platform === c.competitor.platform)!;
      const label = PLATFORMS[c.competitor.platform].label;
      return alert(
        next.date,
        "nappr_less_competitive",
        hotel.zone.priority ? "high" : "medium",
        `${hotel.name} is ${c.deltaPct}% dearer on Nappr than on ${label} (${formatPrice(c.nappr.price)} vs ${formatPrice(c.competitor.price)})`,
        { hotel, presence },
        {
          detail: c.nappr.basis === "offer" ? `Exact offers for ${c.nappr.date ?? "the same date"}.` : "Lowest listed prices.",
          before: formatPrice(c.competitor.price),
          after: formatPrice(c.nappr.price),
        },
      );
    });
}

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
export const ALERT_TYPE_ORDER: AlertType[] = ["new_direct_seller", "new_listing", "nappr_less_competitive", "price_change", "delisted", "slot_change"];

export function sortAlerts(alerts: Alert[]): Alert[] {
  return [...alerts].sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      ALERT_TYPE_ORDER.indexOf(a.type) - ALERT_TYPE_ORDER.indexOf(b.type) ||
      a.title.localeCompare(b.title),
  );
}

/** Alerts from the difference between two snapshots. `prev` null (first crawl) yields no alerts. */
export function diffSnapshots(prev: Snapshot | null, next: Snapshot): Alert[] {
  if (!prev) return [];
  const before = entries(prev);
  const after = entries(next);
  const crawledBoth = new Set([...crawledPlatforms(prev)].filter((p) => crawledPlatforms(next).has(p)));
  const out: Alert[] = [];
  for (const [key, e] of after) {
    const old = before.get(key);
    if (old) out.push(...changeAlerts(next.date, old, e));
    else if (crawledBoth.has(e.presence.platform) || e.presence.platform === "direct") out.push(newListingAlert(next.date, e));
  }
  // Direct checks cover a different handful of hotels each run, so a missing direct finding is not a delisting.
  for (const [key, e] of before) {
    if (!after.has(key) && e.presence.platform !== "direct" && crawledBoth.has(e.presence.platform)) out.push(delistedAlert(next.date, e));
  }
  out.push(...lessCompetitiveAlerts(prev, next));
  return sortAlerts(out);
}
