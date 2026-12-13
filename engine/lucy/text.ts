/** Small wording helpers shared by Lucy's planners and closing notes. */
import { DAY_END_HOUR, DAY_START_HOUR } from "../../shared/constants";
import { formatHourRange, type HourRange } from "../../shared/hours";
import { LUCY_LIMITS, type LucyToolArgs, type LucyToolName } from "../../shared/lucy";

/** A step's tool and arguments, discriminated by tool. */
export type StepSpec = { [T in LucyToolName]: { tool: T; args: LucyToolArgs[T] } }[LucyToolName];

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** A stretch inside the hours the product shows (6am to midnight), or null when nothing of it is left. */
export function clampHours(range: HourRange | null | undefined): HourRange | null {
  if (!range) return null;
  const fromHour = clamp(range.fromHour, DAY_START_HOUR, DAY_END_HOUR);
  const toHour = clamp(range.toHour, DAY_START_HOUR, DAY_END_HOUR);
  return fromHour < toHour ? { fromHour, toHour } : null;
}

export const clampLimit = (n: number, max: number) => clamp(n, 1, max);

/** { 17, 22 } -> "5pm to 10pm". */
export function hoursText(range: HourRange): string {
  return formatHourRange(range);
}

/** "the top 20 hotels" / "the top hotel": a count that reads well at 1 too. */
function topOf(n: number, one: string, many: string): string {
  return n === 1 ? `the top ${one}` : `the top ${n} ${many}`;
}

/**
 * Default work-log title of a step, from its arguments: one clause, sentence case, e.g. "Find the 20 best New York
 * hotels selling 5pm to 10pm where Nappr’s page doesn’t".
 */
export function defaultTitle(step: StepSpec, marketName: (id: string) => string): string {
  switch (step.tool) {
    case "find_prospects": {
      const a = step.args;
      if (a.market !== "new-york") return `Find ${topOf(a.limit, "hotel", "hotels")} in ${marketName(a.market)}`;
      // Picking hotels to write to: the request asked for drafts, so say that and not which list they came from.
      if (a.withoutDraft && !a.hours) return a.limit === 1 ? "Pick the best lead to write to" : `Pick the ${a.limit} best leads to write to`;
      let title = a.limit === 1 ? "Find the best New York hotel" : `Find the ${a.limit} best New York hotels`;
      if (a.segment === "net_new") title += " not on Nappr’s page";
      if (a.segment === "convert_direct") title += " already on Nappr";
      if (a.withoutDraft) title += " with no draft yet";
      if (a.hours) {
        // Hotels not on Nappr's page show no hours there at all, so the "where" would only repeat the segment.
        title += a.segment === "net_new" ? ` that sell ${hoursText(a.hours)}` : ` selling ${hoursText(a.hours)} where Nappr’s page doesn’t`;
      }
      return title;
    }
    case "rank_markets":
      return `Rank ${topOf(step.args.limit, "US market", "US markets")}`;
    case "market_hours":
      return step.args.hours
        ? `Count New York hotels that sell a day room from ${hoursText(step.args.hours)}`
        : "Find the hours of the New York day where Nappr’s page shows the smallest share";
    case "find_decision_makers":
      return `Look up decision-makers for ${topOf(step.args.top, "hotel", "hotels")}`;
    case "prepare_drafts":
      return `Prepare ${plural(step.args.count, "draft", "drafts")} for your approval`;
    case "schedule_routine":
      return `Set up a morning routine: ${plural(step.args.count, "draft", "drafts")} after each crawl`;
    case "pipeline_status":
      return "Count drafts, approvals and replies";
  }
}

/** What Lucy can do, for requests she cannot place. */
export const CAPABILITIES =
  "I can find prospects in New York or another US market, rank US markets, show the hours where hotels sell day rooms that Nappr’s page doesn’t show, look up decision-makers, prepare drafts for you to approve, save a morning routine, and report on the pipeline.";

export const LIMIT_SEND =
  "I can’t send email or messages: I prepare drafts, and approving and sending them stays with you.";
export const LIMIT_CALL = "I can’t make phone calls.";
export const LIMIT_MEETINGS =
  "I can’t send email or see a calendar, so I can’t book meetings myself: I prepare the drafts, and approving and sending them stays with you.";
export const LIMIT_NEW_YORK_ONLY =
  "Drafts and decision-maker lookups work for New York hotels only, because only New York is in the daily crawl.";
export const LIMIT_ROUTINE_DRAFTS_ONLY = "The only thing I can repeat each morning for now is preparing drafts.";

export const LIMITS = LUCY_LIMITS;
