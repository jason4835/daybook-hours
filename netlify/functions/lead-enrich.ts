import type { Config } from "@netlify/functions";
import { KEYS } from "../../engine";
import type { LeadDetail } from "../../shared/api";
import type { OutreachDraft } from "../../shared/types";
import { netlify, type ApiHandler } from "./lib/app";
import { findLead, leadDetail, loadView, outreachFor } from "./lib/data";
import { enrichLead } from "./lib/enrich";
import { allowMethods, json } from "./lib/http";
import { shapeSuppliers, suppliersVisible } from "./lib/suppliers";

// The lookup itself (guest allowance, credit budget, deadline, merge) lives in lib/enrich.ts, shared with Lucy.
export { GUEST_ENRICH_PER_DAY, mergeContacts } from "./lib/enrich";

export const handle: ApiHandler = async (req, { params, session, deps }) => {
  allowMethods(req, "POST");
  const before = await loadView(deps, session);
  const lead = findLead(before, params.id);
  await enrichLead(deps, session, before, lead);

  // Contacts feed the relationship signal, so the lead is rebuilt rather than patched.
  const [view, outreach] = await Promise.all([
    loadView(deps, session),
    deps.store.get<OutreachDraft>(KEYS.outreach(session.workspace, lead.id)),
  ]);
  return json<LeadDetail>(shapeSuppliers(leadDetail(view, lead.id, await outreachFor(deps, session, outreach)), suppliersVisible(deps, view.mode)));
};

export default netlify(handle);

export const config: Config = {
  path: "/api/leads/:id/enrich",
  // Every call spends String credits: 5 per minute per visitor IP, counted per domain.
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
