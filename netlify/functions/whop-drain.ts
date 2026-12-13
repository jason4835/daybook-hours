import type { Config } from "@netlify/functions";
import { productionDeps } from "./lib/deps";
import { drainWhop } from "./lib/whop";

/**
 * Sends queued Whop conversion events (lib/whop.ts), hourly. Scheduled functions get 30 seconds; the drain stops
 * starting sends after 20 and leaves the rest queued for the next hour. Returns at once while Whop is not configured.
 */
export default async (): Promise<void> => {
  const result = await drainWhop(productionDeps(), { budgetMs: 20_000 });
  if (Object.values(result).some((n) => n > 0)) console.log(`[whop] drain ${JSON.stringify(result)}`);
};

export const config: Config = { schedule: "0 * * * *" };
