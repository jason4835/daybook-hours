import type { Config } from "@netlify/functions";
import { KEYS, withCurrentLeads } from "../../engine";
import type { BriefResponse } from "../../shared/api";
import type { Brief } from "../../shared/types";
import { netlify, type ApiHandler } from "./lib/app";
import { loadDataset, loadPrivateInventory, loadStaffMask, loadView } from "./lib/data";
import { hideBrief, supplierMap, suppliersVisible } from "./lib/suppliers";
import { allowMethods, json } from "./lib/http";

export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET");
  // The weekly cron writes briefs/<week>; the dataset carries the brief of its own crawl. Newest wins.
  const latestKey = (await deps.store.list(KEYS.briefsPrefix)).at(-1);
  const [stored, { dataset }] = await Promise.all([
    latestKey ? deps.store.get<Brief>(latestKey) : null,
    loadDataset(deps),
  ]);
  const [brief = null] = [stored, dataset.brief]
    .filter((candidate): candidate is Brief => candidate !== null)
    .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
  const mode = (await loadPrivateInventory(deps, session)) ? "private" : "demo";
  const shaped = suppliersVisible(deps, mode)
    ? brief
    : hideBrief(brief, dataset.alerts, supplierMap(dataset.snapshot.hotels));
  // Top leads and tier counts come from the leads this session sees now, as Leads and Today show them: a contact found
  // after the crawl changes a score, and the stored brief would go on naming the old top lead.
  const current = shaped && withCurrentLeads(shaped, (await loadView(deps, session)).leads);
  // Its lines quote lead reasons, which can name a decision-maker: masked for a guest as the leads are.
  return json<BriefResponse>({ brief: (await loadStaffMask(deps, session))(current) });
};

export default netlify(handle);

export const config: Config = {
  path: "/api/briefs/latest",
  // Read-only, but each call is a metered function run: a generous 120 per minute per visitor IP.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
