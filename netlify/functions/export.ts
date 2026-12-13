import type { Config } from "@netlify/functions";
import { exportLeadsCsv } from "../../engine";
import { netlify, type ApiHandler } from "./lib/app";
import { loadOutreach, loadView, outreachAllFor } from "./lib/data";
import { allowMethods, badRequest } from "./lib/http";
import { shapeSuppliers, suppliersVisible } from "./lib/suppliers";
import { localDate } from "./lib/time";

const STATUSES = ["approved", "all"] as const;

export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET");
  const status = new URL(req.url).searchParams.get("status") ?? "approved";
  if (!STATUSES.includes(status as (typeof STATUSES)[number])) {
    throw badRequest('status must be "approved" or "all".', "invalid_status");
  }
  const [view, outreach] = await Promise.all([
    loadView(deps, session),
    loadOutreach(deps, session.workspace).then((drafts) => outreachAllFor(deps, session, drafts)),
  ]);
  const chosen = status === "all" ? view.leads : view.leads.filter((lead) => outreach[lead.id]?.status === "approved");
  // Without supplier visibility the leads lose napprVia (nappr_status reads "On Nappr via aggregator") and any
  // explanation naming the supplier is rewritten; drafts are shaped too since they are exported verbatim.
  const visible = suppliersVisible(deps, view.mode);
  const leads = shapeSuppliers(chosen, visible);
  const date = localDate(deps.now());
  return new Response(exportLeadsCsv(leads, shapeSuppliers(outreach, visible)), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="daybook-leads-${status}-${date}.csv"`,
      "cache-control": "no-store",
    },
  });
};

export default netlify(handle);

export const config: Config = {
  path: "/api/export.csv",
  // Builds the whole CSV on each call: 30 per minute per visitor IP.
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
