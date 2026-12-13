import type { Config, Context } from "@netlify/functions";
import { KEYS } from "../../engine";
import { dailyCrawlPaused, productionDeps, type Deps } from "./lib/deps";
import { loadDataset } from "./lib/data";
import { HttpError } from "./lib/http";
import { queueCrawl } from "./lib/runs";

/** Scheduled functions get 30 seconds, so this only queues the run; crawl-background does the work. */
export async function startDailyCrawl(deps: Deps, origin: string, env: Record<string, string | undefined> = process.env): Promise<void> {
  // DAYBOOK_DAILY_CRAWL=0 holds the data still (a demo or judging day); a member can still start a crawl by hand.
  if (dailyCrawlPaused(env)) {
    console.log("Daily crawl off (DAYBOOK_DAILY_CRAWL=0)");
    return;
  }
  try {
    const run = await queueCrawl(deps, (await loadDataset(deps)).dataset, "daily", origin);
    console.log(`Daily crawl ${run.id} queued`);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    console.log(`Daily crawl skipped: ${error.message}`);
  }
}

/** Days a guest workspace keeps its own decision-maker lookups after its last one. */
export const GUEST_CONTACTS_DAYS = 7;

/**
 * Deletes the lookups of guest workspaces idle longer than GUEST_CONTACTS_DAYS, and any guest contacts with no date
 * (stored before dates were kept). Returns how many contact lists went.
 */
export async function pruneGuestContacts(deps: Deps): Promise<number> {
  const cutoff = new Date(deps.now().getTime() - GUEST_CONTACTS_DAYS * 86_400_000).toISOString();
  const markers = await deps.store.list(KEYS.guestLookupsPrefix);
  const dates = await Promise.all(markers.map((key) => deps.store.get<string>(key)));
  const stale = markers.filter((_, i) => (dates[i] ?? "") < cutoff);
  const fresh = new Set(markers.filter((_, i) => (dates[i] ?? "") >= cutoff).map((key) => key.slice(KEYS.guestLookupsPrefix.length)));
  // guest-contacts/<workspace>/<hotel id>
  const lists = (await deps.store.list(KEYS.guestContactsPrefix)).filter((key) => !fresh.has(key.split("/")[1]));
  await Promise.all([...lists, ...stale].map((key) => deps.store.delete(key)));
  return lists.length;
}

export default async (req: Request, context: Context): Promise<void> => {
  const deps = productionDeps();
  // Its own step: a failed prune never stops the crawl, and a paused crawl never stops the prune.
  await pruneGuestContacts(deps).then(
    (n) => console.log(`Pruned ${n} guest contact lists`),
    (error: unknown) => console.error("Guest contact prune failed:", error instanceof Error ? error.message : String(error)),
  );
  await startDailyCrawl(deps, context.site?.url ?? new URL(req.url).origin);
};

// 11:00 UTC is 6am in New York (SCHEDULE.daily; config must be a literal for Netlify's static analysis).
export const config: Config = { schedule: "0 11 * * *" };
