/**
 * Weekly brief: counts and the week's top items, with a deterministic summary. `writeBriefSummary`
 * optionally asks Claude for a short prose summary and keeps the template on any failure.
 */
import { PRIORITY_ZONES, ZONES } from "../../shared/constants";
import type { Alert, Brief, Lead, Radar } from "../../shared/types";
import type { Llm } from "../types";
import { sortAlerts } from "./alerts";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function headline(radar: Radar, counts: Brief["counts"]): string {
  const priorityGaps = radar.gaps.filter((g) => PRIORITY_ZONES.includes(g.zone));
  const onDayuse = priorityGaps.filter((g) => g.platforms.includes("dayuse")).length;
  if (onDayuse > 0) return `${plural(onDayuse, "hotel")} on Dayuse that Nappr doesn’t have ${onDayuse === 1 ? "is" : "are"} in your priority zones`;
  if (priorityGaps.length > 0) return `${plural(priorityGaps.length, "competitor hotel")} in your priority zones ${priorityGaps.length === 1 ? "is" : "are"} not on Nappr`;
  if (counts.leadsA > 0) return `${plural(counts.leadsA, "A-tier lead")} ready for outreach`;
  return "No new gaps in your priority zones this week";
}

function templateSummary(counts: Brief["counts"], topLeads: Brief["topLeads"], topAlerts: Alert[]): string {
  const parts: string[] = [];
  const market: string[] = [];
  if (counts.newListings) market.push(plural(counts.newListings, "new competitor listing"));
  if (counts.newDirectSellers) market.push(plural(counts.newDirectSellers, "hotel", "hotels") + " newly selling day stays direct");
  if (counts.delisted) market.push(plural(counts.delisted, "listing") + " dropped");
  if (counts.priceChanges) market.push(plural(counts.priceChanges, "price change"));
  if (counts.slotChanges) market.push(plural(counts.slotChanges, "time-slot change"));
  parts.push(market.length ? `This week: ${market.join(", ")}.` : "No competitor changes this week.");
  if (counts.napprLessCompetitive) parts.push(`Nappr is now at least 5% dearer than a competitor at ${plural(counts.napprLessCompetitive, "hotel")}.`);
  parts.push(`${plural(counts.gaps, "hotel")} on competitors are not on Nappr; ${plural(counts.leadsA, "lead")} are tier A and ${counts.leadsB} tier B.`);
  if (topLeads[0]) parts.push(`Top lead: ${topLeads[0].name} (${topLeads[0].score}, ${ZONES[topLeads[0].zone].label}).`);
  if (topAlerts[0]) parts.push(`Most important change: ${topAlerts[0].title}.`);
  return parts.join(" ");
}

const tierCounts = (leads: Lead[]) => ({
  leadsA: leads.filter((l) => l.score.tier === "A").length,
  leadsB: leads.filter((l) => l.score.tier === "B").length,
});

const topLeadsOf = (leads: Lead[]): Brief["topLeads"] =>
  leads
    .filter((l) => !l.score.deprioritized)
    .slice(0, 5)
    .map((l) => ({
      hotelId: l.id,
      name: l.hotel.name,
      score: l.score.total,
      zone: l.hotel.zone.id,
      reason: l.score.explanation.split(/(?<=\.)\s/)[0] ?? "",
    }));

/**
 * A stored brief with its lead figures read from the leads as they stand now. Contacts found after the crawl change
 * scores, so the brief's own top leads and tier counts go stale and Runs would name a top lead Leads does not show.
 * A summary Claude wrote is kept as written: only the template's can be rebuilt without a model.
 */
export function withCurrentLeads(brief: Brief, leads: Lead[]): Brief {
  const counts = { ...brief.counts, ...tierCounts(leads) };
  const topLeads = topLeadsOf(leads);
  const summary = brief.generatedBy === "template" ? templateSummary(counts, topLeads, brief.topAlerts) : brief.summary;
  return { ...brief, counts, topLeads, summary };
}

/** Weekly brief with a deterministic template summary. */
export function buildBrief(args: { alerts: Alert[]; leads: Lead[]; radar: Radar; weekOf: string }): Brief {
  const { alerts, leads, radar, weekOf } = args;
  const count = (type: Alert["type"]) => alerts.filter((a) => a.type === type).length;
  const counts: Brief["counts"] = {
    newListings: count("new_listing"),
    delisted: count("delisted"),
    priceChanges: count("price_change"),
    slotChanges: count("slot_change"),
    newDirectSellers: count("new_direct_seller"),
    napprLessCompetitive: count("nappr_less_competitive"),
    ...tierCounts(leads),
    gaps: radar.gaps.length,
  };
  const topLeads = topLeadsOf(leads);
  const topAlerts = sortAlerts(alerts).slice(0, 5);
  return {
    weekOf,
    generatedAt: new Date().toISOString(),
    headline: headline(radar, counts),
    counts,
    topLeads,
    topAlerts,
    summary: templateSummary(counts, topLeads, topAlerts),
    generatedBy: "template",
  };
}

/**
 * Replace the template summary with a short Claude-written one built only from the brief's own facts. Returns the
 * brief unchanged when there is no LLM or anything goes wrong.
 */
export async function writeBriefSummary(brief: Brief, llm: Llm | null | undefined): Promise<Brief> {
  if (!llm) return brief;
  try {
    const facts = {
      headline: brief.headline,
      counts: brief.counts,
      topLeads: brief.topLeads.map((l) => ({ name: l.name, score: l.score, zone: ZONES[l.zone].label, reason: l.reason })),
      topAlerts: brief.topAlerts.map((a) => a.title),
    };
    const result = await llm.text({
      system:
        "You write the weekly competitor and partner-pipeline summary for Nappr's founder. Plain text, 2 to 4 sentences, " +
        "no more than 90 words, no lists, no hype. Use only the facts given; do not add numbers that are not in them.",
      prompt: `Facts for the week of ${brief.weekOf} (JSON):\n${JSON.stringify(facts)}`,
      effort: "low",
    });
    const text = result.text.trim();
    const words = text.split(/\s+/).length;
    if (!text || words > 110) return brief;
    return { ...brief, summary: text, generatedBy: "claude" };
  } catch {
    return brief;
  }
}
