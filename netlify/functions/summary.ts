import type { Config } from "@netlify/functions";
import type { LeadRow, Summary } from "../../shared/api";
import { SCHEDULE } from "../../shared/constants";
import { netlify, type ApiHandler } from "./lib/app";
import { loadOutreach, loadStaffMask, loadView, sessionInfo } from "./lib/data";
import { allowMethods, json } from "./lib/http";
import { headline, kpis, runSummary, toRow } from "./lib/rows";
import { nextCronRun } from "./lib/time";
import { withFollowUpDrafts } from "./lib/followups";
import { withRepliedHours } from "./lib/replies";
import { recentRuns } from "./lib/runs";
import { shapeSuppliers, suppliersVisible } from "./lib/suppliers";

/** Hotels to act on: up to three to sign, then up to three to convert to direct. */
const TOP_PER_GROUP = 3;
const LATEST_ALERTS = 8;

export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET");
  const [view, outreach] = await Promise.all([loadView(deps, session), loadOutreach(deps, session.workspace)]);
  const rows = await withFollowUpDrafts(deps, session, await withRepliedHours(deps, session, view.leads.map((lead) => toRow(lead, outreach[lead.id]))));
  const [lastRun] = await recentRuns(deps, view.dataset);
  const body: Summary = {
    session: sessionInfo(deps, session, view.mode),
    freshness: view.freshness,
    headline: headline(rows, view.mode),
    kpis: kpis(rows, view.mode),
    alerts: view.dataset.alerts.slice(0, LATEST_ALERTS),
    topLeads: topLeads(rows),
    // Outreach drafts, and follow-up notes written after a shared day sheet went unanswered: both wait on a person.
    awaitingApproval: rows.filter((row) => row.outreachStatus === "draft" || row.followUpDraft),
    approvedCount: rows.filter((row) => row.outreachStatus === "approved").length,
    lastRun: lastRun ? runSummary(lastRun) : null,
    nextRunAt: nextCronRun(SCHEDULE.daily, deps.now()),
    dailyPaused: !!deps.config.dailyCrawlPaused,
  };
  // The view's leads are masked already; alerts are free text that can name a decision-maker.
  const masked = { ...body, alerts: (await loadStaffMask(deps, session))(body.alerts) };
  return json(shapeSuppliers(masked, suppliersVisible(deps, view.mode)));
};

/**
 * Two groups, each sorted by score: "Sign: not on Nappr", then "Convert to direct". Leads already decided (approved,
 * sent or skipped) and deprioritized ones drop out.
 */
function topLeads(rows: LeadRow[]): LeadRow[] {
  const open = rows
    .filter((row) => !row.deprioritized && (row.outreachStatus === "none" || row.outreachStatus === "draft"))
    .sort((a, b) => b.score - a.score || a.rank - b.rank);
  const sign = open.filter((row) => row.segment === "net_new").slice(0, TOP_PER_GROUP);
  const convert = open.filter((row) => row.segment === "convert_direct").slice(0, TOP_PER_GROUP);
  return [...sign, ...convert];
}

export default netlify(handle);

export const config: Config = {
  path: "/api/summary",
  // Read-only, but each call is a metered function run: a generous 120 per minute per visitor IP.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
