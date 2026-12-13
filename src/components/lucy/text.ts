/**
 * The words on Lucy's screen, as pure functions so tests can read them without a DOM. Sentence case, plain words,
 * a non-breaking space between a number and what it counts.
 */
import type { LucyAuthor, LucyCost, LucyRoutine, LucySource, LucyStepRun, LucyStepStatus, LucyTurn, MarketRow, ProspectRow } from "@shared/lucy";
import type { PlatformId } from "@shared/types";
import { count, money } from "@/lib/format";
import { platformLabel } from "@/lib/platform";
import { formatLocalDate, formatMinutes, formatWhenNY, parseHHMM } from "@/lib/time";

const NB = " ";

/** "1 draft", "100 drafts", with a non-breaking space. */
export function n(value: number, one: string, many = `${one}s`): string {
  return `${count(value)}${NB}${value === 1 ? one : many}`;
}

export const STEP_STATUS_TEXT: Record<LucyStepStatus, string> = {
  pending: "Waiting",
  running: "Running",
  done: "Done",
  failed: "Failed",
  skipped: "Skipped",
};

/** "Running, 3 of 5" while a multi-part step is under way; otherwise the status word. */
export function stepStatusText(run: Pick<LucyStepRun, "status" | "progress">): string {
  const word = STEP_STATUS_TEXT[run.status];
  if (run.status === "running" && run.progress && run.progress.total > 1) return `${word}, ${count(run.progress.done)} of ${count(run.progress.total)}`;
  return word;
}

/** "2 String calls, 6 credits, 1 Claude call"; null when the step spent nothing. */
export function costText(cost: LucyCost | undefined): string | null {
  if (!cost) return null;
  const parts: string[] = [];
  if (cost.stringCalls > 0) {
    const calls = n(cost.stringCalls, "String call");
    parts.push(cost.stringCredits > 0 ? `${calls}, ${n(cost.stringCredits, "credit")}` : calls);
  } else if (cost.stringCredits > 0) {
    parts.push(n(cost.stringCredits, "String credit"));
  }
  if (cost.claudeCalls > 0) parts.push(n(cost.claudeCalls, "Claude call"));
  return parts.length ? parts.join(", ") : null;
}

/** "Powered by Claude" next to her name; nothing when her own rules planned it. */
export function plannedByText(planner: LucyAuthor): string {
  return planner === "claude" ? "Powered by Claude" : "";
}

export function writtenByText(author: LucyAuthor): string {
  return author === "claude" ? "Written by Claude" : "Written by rules";
}

/** "Dec 12" from "2026-12-12" or a full ISO time. */
export function readDate(iso: string | undefined): string {
  if (!iso) return "";
  return formatLocalDate(iso.slice(0, 10));
}

const SOURCE_WORDS: Record<LucySource, string> = {
  live: "read live through String",
  saved: "page saved",
  dataset: "from Daybook’s dataset",
};

/** One caption line per site: "Dayuse: 42 hotels, read live through String", "Nappr: page saved Dec 12". */
export function siteCaption(site: { platform: PlatformId; source: LucySource; hotels: number }, readOn: string): string {
  const label = platformLabel(site.platform);
  if (site.source === "saved") return `${label}: ${n(site.hotels, "hotel")}, page saved ${readDate(readOn)}`;
  return `${label}: ${n(site.hotels, "hotel")}, ${SOURCE_WORDS[site.source]}`;
}

export type MarketSite = Exclude<PlatformId, "nappr" | "direct">;

/** Competitor columns of the markets table, in the app's usual order. */
export const MARKET_SITES: MarketSite[] = ["dayuse", "hotelsbyday", "byhours", "daybreak", "resortpass"];

/** Competitor sites with a count in at least one row: only those get a column. */
export function marketSites(rows: Pick<MarketRow, "counts">[]): MarketSite[] {
  return MARKET_SITES.filter((p) => rows.some((r) => r.counts[p] != null));
}

/**
 * One cell of the markets table. A site's key absent from `counts` means it has no page for that city ("none"); a key
 * whose value is null means the page exists but could not be read ("unread").
 */
export function marketCell(counts: MarketRow["counts"], site: MarketSite): number | "none" | "unread" {
  if (!Object.prototype.hasOwnProperty.call(counts, site) || counts[site] === undefined) return "none";
  const v = counts[site];
  return v == null ? "unread" : v;
}

/**
 * The markets table's caption, from what the table holds: what the counts are and when they were read, what Gap is,
 * and what a dash or "not read" means only when one appears.
 */
export function marketsCaption(
  rows: (Pick<MarketRow, "counts" | "napprPublic" | "gap" | "source"> & Partial<Pick<MarketRow, "market" | "readOn">>)[],
  readOn: string,
  sites: MarketSite[] = marketSites(rows),
): string {
  // New York can come from the daily crawl (#25); it is named apart so its counts are not taken for a page read.
  const crawled = rows.filter((r) => r.source === "dataset");
  const paged = rows.filter((r) => r.source !== "dataset");
  const sources = [...new Set(paged.map((r) => r.source))];
  const how =
    sources.length === 1
      ? sources[0] === "live"
        ? "live through String"
        : sources[0] === "saved"
          ? "from a saved copy"
          : "from Daybook’s dataset"
      : "partly live through String, partly from saved copies";
  const cells = rows.flatMap((r) => sites.map((p) => marketCell(r.counts, p)));
  const dash = cells.includes("none");
  const unread = cells.includes("unread") || rows.some((r) => r.napprPublic == null || r.gap == null);
  // New York's crawl counts are named apart (#25); with none, the shorter wording says what the counts are.
  const crawlText = crawled.map((r) => `${r.market?.name ?? "This city"}’s counts come from Daybook’s full crawl of ${readDate(r.readOn ?? readOn)}, as on Today and Leads.`);
  const out =
    crawled.length === 0
      ? [`Hotels listed on each site’s city page, read ${readDate(readOn)}, ${how}.`, "Gap is the biggest competitor count minus Nappr’s."]
      : [
          ...crawlText,
          ...(paged.length > 0 ? [`The other cities’ counts are what each site’s public city page stated when read once on ${readDate(readOn)} (${how}).`] : []),
          "Gap is the largest count on any one competitor site minus Nappr’s.",
        ];
  if (dash) out.push("A dash: no page for that city.");
  if (unread) out.push("“Not read”: the page didn’t load.");
  return out.join(" ");
}

/** A listing's hours in the app's style: "10am–5pm", "opens 8am", "until 5pm" or "hours not listed". */
export function listingHours(start: string | undefined, end: string | undefined): string {
  const s = parseHHMM(start);
  const e = parseHHMM(end);
  const hasS = Number.isFinite(s);
  const hasE = Number.isFinite(e);
  if (hasS && hasE) return `${formatMinutes(s)}–${formatMinutes(e)}`;
  if (hasS) return `opens ${formatMinutes(s)}`;
  if (hasE) return `until ${formatMinutes(e)}`;
  return "hours not listed";
}

/** "Dayuse from $79, 10am–4pm" for each site a prospect sells on. */
export function listingText(l: ProspectRow["listings"][number]): string {
  const parts = [platformLabel(l.platform)];
  if (l.fromPrice != null) parts.push(`from ${money(l.fromPrice)}`);
  return `${parts.join(" ")}, ${listingHours(l.start, l.end)}`;
}

/** A refused step's result reason that only repeats the step's own note (so it is printed once). */
export function repeatsNote(reason: string | undefined, note: string | undefined): boolean {
  if (!reason || !note) return false;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().replace(/\.$/, "").toLowerCase();
  const r = norm(reason);
  return r.length > 0 && norm(note).includes(r);
}

/**
 * The closing note without any sentence that only repeats a step note already shown above it. Line breaks are kept;
 * a note with nothing left returns "".
 */
export function dropRepeatedSentences(text: string, notes: readonly (string | undefined)[]): string {
  const shown = notes.filter((x): x is string => !!x);
  if (!shown.length) return text;
  let dropped = false;
  const out = text
    .split("\n")
    .map((line) =>
      line
        .split(/(?<=[.?])\s+/)
        .filter((sentence) => {
          const repeats = shown.some((note) => repeatsNote(sentence, note));
          dropped ||= repeats;
          return !repeats;
        })
        .join(" "),
    )
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return dropped ? out : text;
}

/** How the pages behind a result were read, as one line: "Read from pages saved Dec 12", "Read live through String". */
export function sitesReadLine(sites: readonly { source: LucySource }[], readOn: string): string {
  const has = (x: LucySource) => sites.some((s) => s.source === x);
  const parts: string[] = [];
  if (has("live")) parts.push("live through String");
  if (has("saved")) parts.push(`from pages saved ${readDate(readOn)}`);
  if (has("dataset")) parts.push("from Daybook’s dataset");
  if (!parts.length) return "";
  return `Read ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}`;
}

/** A prospect's first reason only restates where and when it sells (the "Where it sells" column). */
export function reasonRestatesListings(reason: string | undefined): boolean {
  return !!reason && /^sells\b/i.test(reason.trim());
}

/** The closing note only repeats Lucy's reading of the request (a request she could not place). */
export function replyRepeatsUnderstanding(turn: Pick<LucyTurn, "understanding" | "reply">): boolean {
  return !!turn.reply && turn.reply.text.trim() === turn.understanding.trim();
}

export function onNapprText(v: "yes" | "no" | "unknown"): string {
  return v === "yes" ? "Yes" : v === "no" ? "No" : "Not known";
}

/** "Prepare 100 drafts every morning after the crawl". */
export function routineText(r: Pick<LucyRoutine, "action" | "count">): string {
  return `Prepare ${n(r.count, "draft")} every morning after the crawl`;
}

/** "Last run today 6:40am: 100 drafts prepared, 212 leads still without one" or "Not run yet". */
export function routineLastRunText(r: Pick<LucyRoutine, "lastRun">, now?: Date): string {
  if (!r.lastRun) return "Not run yet. It runs after the next morning crawl.";
  return `Last run ${formatWhenNY(r.lastRun.at, now)}: ${n(r.lastRun.prepared, "draft")} prepared, ${n(r.lastRun.remaining, "lead")} still without one`;
}

/** The polite announcement when a step changes status: its title and its new status, nothing else. */
export function stepAnnouncement(index: number, run: Pick<LucyStepRun, "status" | "progress" | "step">): string {
  return `Step ${index + 1}, ${run.step.title}: ${stepStatusText(run).toLowerCase()}.`;
}

/** What changed between two versions of a turn, as announcements (at most the steps whose status moved). */
export function stepChanges(before: LucyTurn | undefined, after: LucyTurn | undefined): string[] {
  if (!after) return [];
  const prior = new Map(before && before.id === after.id ? before.steps.map((s) => [s.step.id, s.status]) : []);
  const out: string[] = [];
  after.steps.forEach((s, i) => {
    const was = prior.get(s.step.id);
    if (was !== undefined && was !== s.status) out.push(stepAnnouncement(i, s));
  });
  if (before && before.id === after.id && before.status === "working" && after.status !== "working") {
    out.push(after.status === "done" ? "Lucy finished." : after.status === "stopped" ? "Lucy stopped." : "Lucy could not finish.");
  }
  return out;
}

/** Show the character count only near the limit. */
export function showCharCount(length: number, max: number): boolean {
  return length >= max - 50;
}
