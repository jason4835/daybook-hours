/**
 * Interface rules this project has had to correct more than once, kept as a check instead of a note. Each rule says
 * what to do instead. A file that already broke a rule when the check was added is listed with how many times it does:
 * that number may go down, never up, and any other file may not break the rule at all. After cleaning a file, lower
 * or delete its number here so the clean state is the one that holds.
 *
 * Rule                  Corrected before in
 * middle-dot strings    f761854, f68fb34 (metadata joined with " · ")
 * sparkle icon          555aaaf (Claude's drafts marked with a sparkle)
 * left accent stripe    d78ee48, f68fb34 (a 3 px bar down the left edge of the current item)
 * pulsing decoration    the "Dropped the pulsing dot" merge on fix-ui-audit
 * private data path     never; a guard for the rule that Jared's CSVs never reach the browser bundle
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));

interface Rule {
  pattern: RegExp;
  instead: string;
  /** Files (relative to src/) that broke the rule when the check was added, and how many times. */
  known: Record<string, number>;
  /** A line from a commit that later had to be corrected, which this rule must catch. */
  pastMistake: string;
}

/** A thin bar pinned to the left edge: `left-0` with a width of 4 px or less, in either order. */
const THIN = String.raw`w-(?:\[[1-4]px\]|px|0\.5|1)`;

const RULES: Record<string, Rule> = {
  "middle-dot strings": {
    pattern: /\u00b7/g,
    instead: "Join the parts with commas or words, or set them apart with spacing.",
    known: {
      "components/AlertItem.tsx": 2,
      "components/AppShell.tsx": 2,
      "components/clock/MarketClock.tsx": 4,
      "components/clock/sentence.ts": 4,
      "components/CommandPalette.tsx": 1,
      "components/Contacts.tsx": 1,
      "components/LeadDetailPane.tsx": 7,
      "components/LeadRowItem.tsx": 3,
      "components/lucy/Composer.tsx": 1,
      "components/lucy/Results.tsx": 3,
      "components/lucy/text.ts": 2,
      "components/lucy/Turn.tsx": 3,
      "components/OutreachEditor.tsx": 2,
      "components/radar/Coverage.tsx": 1,
      "components/radar/MapTab.tsx": 3,
      "components/radar/Prices.tsx": 2,
      "components/RepliesCard.tsx": 1,
      "components/sheet/DaySheetView.tsx": 2,
      "components/ui.tsx": 1,
      "lib/filters.ts": 2,
      "lib/nav.ts": 3,
      "lib/prices.ts": 3,
      "router.tsx": 1,
      "routes/Lucy.tsx": 1,
      "routes/Runs.tsx": 12,
      "routes/Settings.tsx": 2,
      "routes/SheetPreview.tsx": 1,
      "routes/Today.tsx": 3,
    },
    pastMistake: '{alert.platform ? ` \u00b7 ${platformLabel(alert.platform)}` : ""}',
  },
  "sparkle icon": {
    pattern: /\bSparkles\b/g,
    instead: 'Say "Claude" in words; for writing, use the PenLine icon.',
    known: {
      "components/OutreachEditor.tsx": 3,
    },
    pastMistake: '<Sparkles className="size-4" aria-hidden /> Write draft',
  },
  "left accent stripe": {
    pattern: new RegExp(String.raw`\bborder-l(?:-\d+|-\[[^\]]*\])?(?![\w-])|\bleft-0\b[^"'\x60]*\b${THIN}(?![\w.-])|\b${THIN}(?![\w.-])[^"'\x60]*\bleft-0\b`, "g"),
    instead: "Mark the current or quoted item with a background wash, not a bar down its left edge.",
    known: {
      "components/AppShell.tsx": 1,
      "components/LeadRowItem.tsx": 1,
      "components/sheet/DaySheetCard.tsx": 1,
      "components/sheet/DaySheetView.tsx": 1,
      "routes/About.tsx": 1,
      "routes/Runs.tsx": 1,
    },
    pastMistake: '<span aria-hidden className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-sky" />',
  },
  "pulsing decoration": {
    pattern: /\banimate-(?:pulse|ping)\b|\bpulse-dot\b/g,
    instead: 'Say what is happening in words ("Running") next to a still mark.',
    known: {
      "components/RunBits.tsx": 1,
      "routes/Runs.tsx": 2,
      "styles.css": 3,
    },
    pastMistake: '<span aria-hidden className="pulse-dot size-1.5 rounded-full bg-sky" /> Running',
  },
  "private data path": {
    pattern: /private-data/g,
    instead: "Nothing under src/ reads Jared's CSVs. Inventory reaches the app only through the inventory function.",
    known: {},
    pastMistake: 'import rates from "../../private-data/nyc_hotel_rates.csv?raw";',
  },
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const count = (pattern: RegExp, text: string) => text.match(pattern)?.length ?? 0;

const files = sourceFiles(SRC).map((full) => ({ path: relative(SRC, full).split("\\").join("/"), text: readFileSync(full, "utf8") }));

describe("interface rules", () => {
  it("finds the source files", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  describe.each(Object.entries(RULES))("%s", (name, rule) => {
    it("catches the mistake it was written for", () => {
      expect(count(rule.pattern, rule.pastMistake)).toBeGreaterThan(0);
    });

    it("is not broken more often than when the check was added", () => {
      const over = files.flatMap(({ path, text }) => {
        const n = count(rule.pattern, text);
        const allowed = rule.known[path] ?? 0;
        return n > allowed ? [`src/${path}: ${n} (allowed ${allowed})`] : [];
      });
      expect(over, `${name}: ${rule.instead}`).toEqual([]);
    });
  });
});
