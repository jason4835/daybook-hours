/**
 * Test helper: saved public pages under fixtures/. Those pages are third-party content and are not redistributed with
 * the public repository, so every test that reads one skips itself when the file is absent (capture your own with
 * `npx tsx scripts/markets.ts` and `npx tsx scripts/browser-check.ts`, or a crawl with STRING_API_KEY). Not a test file.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Absolute path of the fixtures directory (it may not exist). */
export const FIXTURES_DIR = fileURLToPath(new URL("../fixtures/", import.meta.url));

const path = (name: string) => `${FIXTURES_DIR}${name}`;

/** True when every named saved page (a path under fixtures/, a directory allowed) is present. */
export function hasFixture(...names: string[]): boolean {
  return names.every((name) => existsSync(path(name)));
}

/** A saved page's text. Throws when absent: call it only inside a test skipped with `hasFixture`. */
export function fixture(name: string): string {
  return readFileSync(path(name), "utf8");
}

/** A saved page's text, or "" when it is absent (for module-level reads in files whose tests skip without it). */
export function fixtureOrEmpty(name: string): string {
  return hasFixture(name) ? fixture(name) : "";
}
