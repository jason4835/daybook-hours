import { getDeployStore } from "@netlify/blobs";
import type { DeployStatus } from "../../../shared/api";

/**
 * The build writes its checks to `.netlify/blobs/deploy/<DEPLOY_STATUS_KEY>` (scripts/deploy-check.ts, run by
 * plugins/deploy-check). Netlify uploads that folder into the deploy's own Blobs store, so the record belongs to the
 * deploy: a deploy preview shows its own, and a rollback brings back the record of the deploy rolled back to.
 */
export const DEPLOY_STATUS_KEY = "deploy-status";
export const DEPLOY_STATUS_DIR = [".netlify", "blobs", "deploy"] as const;

let memo: Promise<DeployStatus | null> | null = null;

/**
 * This deploy's record, or null: local dev has no deploy store, and a deploy built without the plugin has no record.
 * A deploy's store never changes after the build, so one read per function instance is enough.
 */
export function readDeployStatus(): Promise<DeployStatus | null> {
  memo ??= (async () => {
    try {
      return ((await getDeployStore().get(DEPLOY_STATUS_KEY, { type: "json" })) as DeployStatus | null) ?? null;
    } catch {
      return null;
    }
  })();
  return memo;
}
