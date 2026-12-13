/**
 * npx tsx scripts/scrub-commission.ts [dir ...]
 *
 * One-off clean-up for files saved before the String client scrubbed responses: removes every commission field (and
 * any mention of the word) from the saved pages in fixtures/ and the cached String responses in .local-store/raw/,
 * in place, the same way engine/string/scrub.ts does for new responses. Prints only file names and counts.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scrubCommission, scrubCommissionDeep } from "../engine/string/scrub";

async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(path)));
    else out.push(path);
  }
  return out;
}

async function main(): Promise<void> {
  const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ["fixtures", ".local-store/raw"];
  let changed = 0;
  for (const dir of dirs) {
    for (const path of await files(dir)) {
      const text = await readFile(path, "utf8");
      if (!/commission/i.test(text)) continue;
      const scrubbed = path.endsWith(".json") && dir.includes(".local-store")
        ? JSON.stringify(scrubCommissionDeep(JSON.parse(text)))
        : scrubCommission(text);
      await writeFile(path, scrubbed, "utf8");
      changed++;
      console.log(`scrubbed ${path}`);
    }
  }
  console.log(`${changed} files scrubbed`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
