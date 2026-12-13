/**
 * Lead export for email and LinkedIn outreach: one row per lead with its primary contact.
 * RFC 4180, CRLF, UTF-8 BOM so Excel and Google Sheets open it cleanly, and formula-injection safe.
 */
import { PLATFORMS, SEGMENT_LABEL } from "../../shared/constants";
import type { Lead, OutreachDraft, OutreachStatus } from "../../shared/types";

export const LEAD_CSV_COLUMNS = [
  "hotel_name",
  "address",
  "city",
  "state",
  "zip",
  "zone",
  "brand",
  "chain_group",
  "independent",
  "stars",
  "rating",
  "review_count",
  "nappr_status",
  "platforms",
  "dayuse_url",
  "dayuse_from_price",
  "dayuse_slots",
  "sells_direct",
  "lead_score",
  "tier",
  "segment",
  "score_explanation",
  "contact_name",
  "contact_title",
  "contact_email",
  "email_status",
  "contact_linkedin",
  "email_subject",
  "email_body",
  "linkedin_note",
  "outreach_status",
  "approved_at",
  "source_links",
] as const;

export type LeadCsvColumn = (typeof LEAD_CSV_COLUMNS)[number];

/** Cells a spreadsheet would run as a formula start with one of these (OWASP CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: string | number | undefined): string {
  if (value === undefined) return "";
  let text = String(value);
  if (typeof value === "string" && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function napprStatusText(lead: Lead): string {
  const h = lead.hotel;
  if (h.napprStatus === "direct") return "On Nappr (direct)";
  if (h.napprStatus === "via_aggregator") return h.napprVia ? `On Nappr via ${PLATFORMS[h.napprVia].label}` : "On Nappr via aggregator";
  return "Not on Nappr";
}

function row(lead: Lead, draft: OutreachDraft | undefined): Record<LeadCsvColumn, string | number | undefined> {
  const h = lead.hotel;
  const contact = lead.contacts.find((c) => c.id === lead.primaryContactId);
  const dayuse = h.presence.find((p) => p.platform === "dayuse");
  const direct = h.presence.find((p) => p.platform === "direct");
  const sources = [...h.sources.map((s) => s.url), ...(contact?.sources.map((s) => s.url) ?? [])];
  return {
    hotel_name: h.name,
    address: h.address,
    city: h.city,
    state: h.state,
    zip: h.zip,
    zone: h.zone.label,
    brand: h.brand.name ?? (h.brand.kind === "independent" ? "Independent" : undefined),
    chain_group: h.brand.parent,
    independent: h.brand.kind === "independent" ? "yes" : "no",
    stars: h.stars,
    rating: h.rating,
    review_count: h.reviewCount,
    nappr_status: napprStatusText(lead),
    platforms: h.presence.map((p) => PLATFORMS[p.platform].label).join("; "),
    dayuse_url: dayuse?.url,
    dayuse_from_price: dayuse?.fromPrice,
    dayuse_slots: dayuse?.slots.map((s) => `${s.start}-${s.end}`).join("; "),
    sells_direct: direct ? direct.url : "no",
    lead_score: lead.score.total,
    tier: lead.score.tier,
    segment: SEGMENT_LABEL[lead.score.segment],
    score_explanation: lead.score.explanation,
    contact_name: contact?.name,
    contact_title: contact?.title,
    contact_email: contact?.email,
    email_status: contact ? contact.emailStatus : undefined,
    contact_linkedin: contact?.linkedinUrl,
    email_subject: draft?.subject,
    email_body: draft?.body,
    linkedin_note: draft?.linkedinNote,
    outreach_status: draft?.status ?? "not drafted",
    approved_at: draft?.approvedAt,
    source_links: [...new Set(sources)].join(" "),
  };
}

/**
 * CSV for email and LinkedIn outreach. `outreach` is keyed by hotel id. `statuses` keeps only leads whose
 * draft has one of those statuses (e.g. ["approved"]); omit it to export every lead.
 */
export function exportLeadsCsv(
  leads: Lead[],
  outreach: Record<string, OutreachDraft>,
  opts: { statuses?: OutreachStatus[] } = {},
): string {
  const keep = opts.statuses ? new Set(opts.statuses) : undefined;
  const lines = [LEAD_CSV_COLUMNS.join(",")];
  for (const lead of leads) {
    const draft = outreach[lead.id];
    if (keep && !(draft && keep.has(draft.status))) continue;
    const r = row(lead, draft);
    lines.push(LEAD_CSV_COLUMNS.map((c) => csvCell(r[c])).join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}
