import type { Config } from "@netlify/functions";
import type { LeadDetail, LeadRow, LeadsResponse } from "../../shared/api";
import { netlify, type ApiHandler } from "./lib/app";
import { leadDetail, loadOutreach, loadView, outreachFor } from "./lib/data";
import { fillsHours } from "../../engine/clock";
import { parseHoursParam, type HourRange } from "../../shared/hours";
import { allowMethods, badRequest, json } from "./lib/http";
import { pipelineViewOrNull } from "./lib/pipeline";
import { withFollowUpDrafts } from "./lib/followups";
import { withRepliedHours } from "./lib/replies";
import { toRow } from "./lib/rows";
import { shapeSuppliers, suppliersVisible } from "./lib/suppliers";

type FacetKey = keyof LeadsResponse["facets"];
const FACET_FIELDS: Record<FacetKey, (row: LeadRow) => string> = {
  zone: (row) => row.zone,
  segment: (row) => row.segment,
  tier: (row) => row.tier,
  status: (row) => row.outreachStatus,
};

function facets(rows: LeadRow[]): LeadsResponse["facets"] {
  const result: Record<FacetKey, Record<string, number>> = { zone: {}, segment: {}, tier: {}, status: {} };
  for (const row of rows) {
    for (const key of Object.keys(FACET_FIELDS) as FacetKey[]) {
      const value = FACET_FIELDS[key](row);
      result[key][value] = (result[key][value] ?? 0) + 1;
    }
  }
  return result as LeadsResponse["facets"];
}

/** `hours=FROM-TO`. Absent: no filter. Present but unparseable: 400. */
function hoursFilter(query: URLSearchParams): HourRange | null {
  if (!query.has("hours")) return null;
  const range = parseHoursParam(query.get("hours"));
  if (!range) throw badRequest('hours must be "FROM-TO" in whole hours, 0 <= FROM < TO <= 24, e.g. "18-22".', "bad_hours");
  return range;
}

/** Each filter takes one value or a comma-separated list (`zone=midtown,penn`). */
function matches(row: LeadRow, query: URLSearchParams, hours: HourRange | null): boolean {
  if (hours && !(row.hours && fillsHours(row.hours, hours))) return false;
  for (const key of Object.keys(FACET_FIELDS) as FacetKey[]) {
    const wanted = query.get(key)?.split(",").filter(Boolean);
    if (wanted?.length && !wanted.includes(FACET_FIELDS[key](row))) return false;
  }
  const q = query.get("q")?.trim().toLowerCase();
  if (!q) return true;
  return [row.name, row.address, row.neighborhood, row.brandName, row.zoneLabel, row.contactName]
    .some((field) => field?.toLowerCase().includes(q));
}

export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "GET");
  const query = new URL(req.url).searchParams;
  const hours = params.id ? null : hoursFilter(query);
  const [view, outreach] = await Promise.all([loadView(deps, session), loadOutreach(deps, session.workspace)]);
  const visible = suppliersVisible(deps, view.mode);
  if (params.id) {
    const detail = shapeSuppliers(leadDetail(view, params.id, await outreachFor(deps, session, outreach[params.id] ?? null)), visible);
    // Signed-in members only; null (left out) when there is none or it cannot be read: the detail never fails for it.
    const pipeline = session.signedIn ? await pipelineViewOrNull(deps, detail.lead.id) : null;
    return json<LeadDetail>(pipeline ? { ...detail, pipeline } : detail);
  }

  const rows = await withFollowUpDrafts(
    deps,
    session,
    await withRepliedHours(deps, session, shapeSuppliers(view.leads.map((lead) => toRow(lead, outreach[lead.id])), visible)),
  );
  const body: LeadsResponse = {
    leads: rows.filter((row) => matches(row, query, hours)),
    total: rows.length,
    facets: facets(rows),
    freshness: view.freshness,
  };
  return json(body);
};

export default netlify(handle);

export const config: Config = {
  path: ["/api/leads", "/api/leads/:id"],
  // Read-only. Hovering rows prefetches lead details, so the limit is high: 300 per minute per visitor IP.
  rateLimit: { windowLimit: 1500, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
