import type { Config } from "@netlify/functions";
import { buildBrief, KEYS } from "../../engine";
import type { Brief } from "../../shared/types";
import { loadDataset } from "./lib/data";
import { productionDeps, type Deps } from "./lib/deps";
import { weekWindow } from "./lib/time";

/** Rebuilds the weekly brief from the stored public dataset. Light work only: no crawl, no model call. */
export async function rebuildWeeklyBrief(deps: Deps): Promise<Brief> {
  const { dataset } = await loadDataset(deps);
  const { weekOf, since } = weekWindow(deps.now());
  const brief = buildBrief({
    alerts: dataset.alerts.filter((alert) => alert.date >= since),
    leads: dataset.leads,
    radar: dataset.radar,
    weekOf,
  });
  await deps.store.set(KEYS.brief(weekOf), brief);
  return brief;
}

export default async (): Promise<void> => {
  const brief = await rebuildWeeklyBrief(productionDeps());
  console.log(`Weekly brief for ${brief.weekOf} saved`);
};

// Mondays 12:00 UTC, 7am in New York (SCHEDULE.weekly; config must be a literal for Netlify's static analysis).
export const config: Config = { schedule: "0 12 * * 1" };
