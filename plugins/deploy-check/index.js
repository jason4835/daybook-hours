// Netlify build plugin (declared in netlify.toml). After `npm run build`, before Netlify publishes anything, it runs
// scripts/deploy-check.ts: the dataset being shipped is checked, and a guest's view of it through the real API handlers
// is searched for hotel staff details. A failure fails the build, so the deploy never goes live. The result is written
// to .netlify/blobs/deploy/, which Netlify uploads to this deploy's own Blobs store for the Runs screen to show.
import { readFile } from "node:fs/promises";

const RECORD = ".netlify/blobs/deploy/deploy-status";

export const onPostBuild = async ({ utils }) => {
  try {
    await utils.run.command("npx tsx scripts/deploy-check.ts");
  } catch (error) {
    utils.build.failBuild("Daybook's deploy checks failed (see the lines marked FAIL above). Nothing was published.", { error });
    return;
  }
  const status = JSON.parse(await readFile(RECORD, "utf8"));
  const passed = status.checks.filter((c) => c.ok).length;
  utils.status.show({
    title: `Deploy checks: ${passed} of ${status.checks.length} passed`,
    summary: status.checks.map((c) => `${c.ok ? "Passed" : "Failed"}: ${c.detail}`).join("\n"),
  });
};
