/**
 * npx tsx scripts/deploy-check.ts
 *
 * Checks the dataset this build ships (seed/seed.json): hotels and leads present, sources read, no hotel staff
 * details reachable by a guest through the API, no commission field. Writes the result to
 * .netlify/blobs/deploy/deploy-status, which Netlify uploads into this deploy's own Blobs store (Runs reads it from
 * there). Exits 1 when a check fails; plugins/deploy-check then fails the build, so the deploy is never published.
 * Makes no network calls. Prints counts and check names only.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Dataset } from "../engine";
import { checkDeploy } from "../netlify/functions/lib/deploy-check";
import { DEPLOY_STATUS_DIR, DEPLOY_STATUS_KEY } from "../netlify/functions/lib/deploy-status";

async function main(): Promise<void> {
  const dataset = JSON.parse(await readFile(join("seed", "seed.json"), "utf8")) as Dataset;
  const status = await checkDeploy(dataset, process.env);
  await mkdir(join(...DEPLOY_STATUS_DIR), { recursive: true });
  await writeFile(join(...DEPLOY_STATUS_DIR, DEPLOY_STATUS_KEY), JSON.stringify(status));
  for (const c of status.checks) console.log(`${c.ok ? "pass" : "FAIL"}  ${c.id}: ${c.detail}`);
  console.log(status.ok ? "Deploy checks passed." : "Deploy checks failed.");
  if (!status.ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error("Deploy check could not run:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
