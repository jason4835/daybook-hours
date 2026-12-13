import type { Config } from "@netlify/functions";
import type { AlertsResponse } from "../../shared/api";
import { netlify, type ApiHandler } from "./lib/app";
import { loadDataset, loadPrivateInventory, loadStaffMask } from "./lib/data";
import { shapeSuppliers, supplierMap, suppliersVisible } from "./lib/suppliers";
import { allowMethods, badRequest, json } from "./lib/http";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const handle: ApiHandler = async (req, { session, deps }) => {
  allowMethods(req, "GET");
  const since = new URL(req.url).searchParams.get("since");
  if (since !== null && !DATE.test(since)) throw badRequest("since must be a date, YYYY-MM-DD.", "invalid_since");
  // Alerts compare public snapshots, so they are the same for every session.
  const { dataset } = await loadDataset(deps);
  const alerts = since ? dataset.alerts.filter((alert) => alert.date >= since) : dataset.alerts;
  const mode = (await loadPrivateInventory(deps, session)) ? "private" : "demo";
  const shaped = shapeSuppliers({ alerts }, suppliersVisible(deps, mode), supplierMap(dataset.snapshot.hotels));
  // Alert text is free text: masked for a guest as the leads are.
  return json<AlertsResponse>((await loadStaffMask(deps, session))(shaped));
};

export default netlify(handle);

export const config: Config = {
  path: "/api/alerts",
  // Read-only, but each call is a metered function run: a generous 120 per minute per visitor IP.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
