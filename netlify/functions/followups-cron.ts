import type { Config } from "@netlify/functions";
import { productionDeps, type Deps } from "./lib/deps";
import { advanceAll } from "./lib/followups";

/**
 * Moves every follow-up sequence on: a note whose wait is over is written into the approval queue, a sequence whose
 * hotel replied is stopped. Reads and a few small writes, well inside a scheduled function's 30 seconds.
 */
export async function runFollowUps(deps: Deps): Promise<void> {
  const records = await advanceAll(deps);
  const drafts = records.filter((r) => r.status === "active" && r.steps.some((s) => s.state === "draft")).length;
  console.log(`Follow-ups: ${records.length} sequences, ${drafts} with a note waiting for approval`);
}

export default async (): Promise<void> => {
  await runFollowUps(productionDeps());
};

// Hourly: waits are days, so a note is written within the hour it falls due (and at once when its sheet is opened).
export const config: Config = { schedule: "@hourly" };
