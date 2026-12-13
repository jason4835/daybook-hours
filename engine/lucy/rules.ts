/**
 * The rule-based planner: deterministic, no model. Used when Claude is not configured (always in local development),
 * when its allowance is spent, and whenever Claude's plan cannot be used.
 */
import type { HourRange } from "../../shared/hours";
import { LUCY_LIMITS, type LucyPlan, type LucyPlanStep, type LucyToolArgs, type MarketRef } from "../../shared/lucy";
import { NEW_YORK, NEW_YORK_ONLY, type MarketsApi } from "./markets";
import { ZONES } from "../../shared/constants";
import {
  CAPABILITIES,
  clampHours,
  clampLimit,
  defaultTitle,
  hoursText,
  LIMIT_CALL,
  LIMIT_MEETINGS,
  LIMIT_NEW_YORK_ONLY,
  LIMIT_ROUTINE_DRAFTS_ONLY,
  LIMIT_SEND,
  type StepSpec,
} from "./text";
import type { PlanContext } from "./types";

// ---------------------------------------------------------------------------------------------
// Reading the request
// ---------------------------------------------------------------------------------------------

const UNITS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, dozen: 12,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** The first count in the text: "100", "top 20", "twenty", "twenty-five", "a hundred", "a dozen". Null when none. */
export function parseCount(text: string): number | null {
  const tokens = [...text.replace(/-/g, " ").matchAll(/[a-z]+|\d+/g)].map((m) => m[0]);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (/^\d+$/.test(t)) {
      if (t.length <= 5) return Number(t);
      continue;
    }
    let value: number | null = null;
    let next = i + 1;
    if (t in TENS) {
      value = TENS[t];
      const unit = tokens[next];
      if (unit && unit in UNITS && unit !== "dozen") {
        value += UNITS[unit];
        next++;
      }
    } else if (t in UNITS) {
      value = UNITS[t];
    } else if (t === "hundred" || (t === "a" && tokens[next] === "hundred")) {
      return 100;
    }
    if (value === null) continue;
    return tokens[next] === "hundred" ? value * 100 : value;
  }
  return null;
}

const MERIDIEM = "(am|pm|a\\.m\\.|p\\.m\\.)";

function to24(hour: number, meridiem: string | undefined, isEnd: boolean): number | null {
  if (!Number.isInteger(hour) || hour < 0 || hour > 24) return null;
  const m = meridiem?.replace(/\./g, "");
  if (m === "pm") return hour === 12 ? 12 : hour > 12 ? null : hour + 12;
  if (m === "am") return hour === 12 ? (isEnd ? 24 : 0) : hour > 12 ? null : hour;
  return hour;
}

/** The stretch of the day named in the text, and the text without it, so its numbers are not read as counts. */
export function parseHours(input: string): { hours: HourRange | null; rest: string } {
  let text = input.replace(/\bnoon\b/g, "12pm").replace(/\bmidnight\b/g, "12am");
  const found = (range: HourRange | null, match: string) => {
    text = text.replace(match, " ");
    return range;
  };

  const between = new RegExp(
    `\\b(?:from\\s+|between\\s+)?(\\d{1,2})(?::00)?\\s*${MERIDIEM}?\\s*(?:to|-|–|—|until|till|and)\\s*(\\d{1,2})(?::00)?\\s*${MERIDIEM}`,
  ).exec(text);
  if (between) {
    const [match, a, ma, b, mb] = between;
    const end = to24(Number(b), mb, true);
    let start = to24(Number(a), ma ?? mb, false);
    if (!ma && start !== null && end !== null && start >= end) start = to24(Number(a), "am", false);
    const range = start !== null && end !== null ? clampHours({ fromHour: start, toHour: end }) : null;
    return { hours: found(range, match), rest: text };
  }
  const clock24 = /\b(\d{1,2}):00\s*(?:to|-|–|—|until)\s*(\d{1,2}):00\b/.exec(text);
  if (clock24) {
    const range = clampHours({ fromHour: Number(clock24[1]), toHour: Number(clock24[2]) });
    return { hours: found(range, clock24[0]), rest: text };
  }
  const after = new RegExp(`\\b(?:after|from)\\s+(\\d{1,2})(?::00)?\\s*${MERIDIEM}`).exec(text);
  if (after) {
    const start = to24(Number(after[1]), after[2], false);
    return { hours: found(start === null ? null : clampHours({ fromHour: start, toHour: 24 }), after[0]), rest: text };
  }
  const before = new RegExp(`\\b(?:before|until|till)\\s+(\\d{1,2})(?::00)?\\s*${MERIDIEM}`).exec(text);
  if (before) {
    const end = to24(Number(before[1]), before[2], true);
    return { hours: found(end === null ? null : clampHours({ fromHour: 6, toHour: end }), before[0]), rest: text };
  }
  const named: [RegExp, HourRange][] = [
    [/\b(late night|late evening|overnight|nights?|nighttime)\b/, { fromHour: 20, toHour: 24 }],
    [/\b(evenings?|after work|after-work)\b/, { fromHour: 17, toHour: 22 }],
    [/\b(afternoons?)\b/, { fromHour: 12, toHour: 17 }],
    [/\b(lunch ?time|lunch|midday|middle of the day)\b/, { fromHour: 11, toHour: 14 }],
    [/\b(early mornings?|mornings?)\b/, { fromHour: 6, toHour: 12 }],
  ];
  for (const [pattern, range] of named) {
    const m = pattern.exec(text);
    if (m) return { hours: found(range, m[0]), rest: text };
  }
  return { hours: null, rest: text };
}

/** "every morning", "each day", "daily", "every weekday": a standing instruction. Removed from the text. */
const SCHEDULE = /\b(?:every|each)\s+(?:single\s+)?(?:morning|day|weekday|work ?day|business day)s?\b|\bdaily\b|\bevery ?day\b|\bon a daily basis\b|\b(?:in )?the mornings\b/g;

const NEW_YORK_WORDS = /\b(new york|nyc|manhattan|brooklyn|queens|ny)\b/;

const has = (text: string, pattern: RegExp) => pattern.test(text);

/** Words after "in" that are not a place. */
const NOT_A_PLACE = /^(the|a|an|our|my|your|this|that|those|these|leads|daybook|nappr|new|us|usa|america|united|total|order|time|bulk|one|two|three)$/i;

/**
 * Words that make a request about what Lucy does (prospects, hotels, leads, markets, outreach, drafts, emails,
 * decision-makers, hours), so a place she doesn't know in it is a market she doesn't know yet.
 */
const ON_TOPIC =
  /\b(prospects?|hotels?|leads?|markets?|metros?|cities|outreach|drafts?|e-?mails?|decision[- ]?makers?|gms?|general managers?|sales directors?|contacts?|hours?|day ?rooms?|day[- ]use|properties|partners?|meetings?|pipeline|nappr)\b/;

/** For a request that names a place but nothing Lucy does. */
const OUTSIDE = "That’s outside what I do here.";

/** New York's own areas, which are not another market: "hotels in midtown". */
const NEW_YORK_AREAS = new Set(Object.values(ZONES).flatMap((z) => [z.id, z.label.toLowerCase()]).concat(["times square", "jersey city", "harlem", "soho"]));
/** Words after "in" that end a lowercase phrase but are not a place: "in advance", "in person". */
const NOT_A_PLACE_LOWER = /^(advance|person|it|them|full|detail|bulk|total|order|general|particular|mind|approval|leads?|hotels?|prospects?)$/;

/**
 * A place named after "in", "around" or "near" that no market matches: "prospects in Boise". Typed in lowercase
 * ("top 3 hotels in boise for us"), it counts only in a request about Lucy's work and only where the phrase ends
 * the request or a clause, so "in the morning" or "in midtown" is never read as a city.
 */
function unknownPlace(message: string, markets: MarketsApi, onTopic: boolean): string | null {
  const capital = /\b(?:in|around|near)\s+([A-Z][\p{L}.'’-]+(?:\s+[A-Z][\p{L}.'’-]+){0,2})/u.exec(message);
  const lower = onTopic ? /\b(?:in|around|near)\s+([a-z][\p{L}'’-]+(?:\s+[a-z][\p{L}'’-]+)?)\s*(?=$|[,?.!;]|\s(?:for|to|that|which|with|and|so)\b)/u.exec(message) : null;
  const raw = (capital ?? lower)?.[1];
  if (!raw) return null;
  const place = raw.replace(/[.,'’]+$/, "");
  const first = place.split(/\s+/)[0];
  if (NOT_A_PLACE.test(first) || NOT_A_PLACE_LOWER.test(first.toLowerCase()) || NEW_YORK_WORDS.test(place.toLowerCase()) || NEW_YORK_AREAS.has(place.toLowerCase())) return null;
  if (markets.resolveMarket(place)) return null;
  return capital ? place : place.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

// ---------------------------------------------------------------------------------------------
// Building the plan
// ---------------------------------------------------------------------------------------------

type StepDraft = StepSpec;

/** Said when a plan asked to look up more hotels in all than one request may. */
export const LIMIT_LOOKUPS_PER_REQUEST = `I look up decision-makers for at most ${LUCY_LIMITS.lookupsMax} hotels per request.`;

/**
 * Caps the decision-maker lookups of a whole plan at `LUCY_LIMITS.lookupsMax` (each spends paid search credits and
 * guests share a small daily allowance): later `find_decision_makers` steps shrink, or are dropped once nothing is
 * left. Returns the kept drafts and whether any were cut.
 */
function capLookups(drafts: StepDraft[]): { drafts: StepDraft[]; cut: boolean } {
  let left: number = LUCY_LIMITS.lookupsMax;
  let cut = false;
  const kept: StepDraft[] = [];
  for (const d of drafts) {
    if (d.tool !== "find_decision_makers") {
      kept.push(d);
      continue;
    }
    const top = Math.min(d.args.top, left);
    if (top < d.args.top) cut = true;
    if (top <= 0) continue;
    left -= top;
    kept.push({ tool: "find_decision_makers", args: { top } });
  }
  return { drafts: kept, cut };
}

/** Steps numbered and titled, cut to `stepsMax`, with lookups capped for the whole plan. Used by both planners. */
export function finishPlan(understanding: string, drafts: StepDraft[], limits: string[], markets: MarketsApi = NEW_YORK_ONLY): LucyPlan {
  const marketName = (id: string) => markets.listMarkets().find((m) => m.id === id)?.name ?? id;
  const capped = capLookups(drafts.slice(0, LUCY_LIMITS.stepsMax));
  const steps = capped.drafts.map((d, i) => ({ id: `s${i + 1}`, ...d, title: defaultTitle(d, marketName) }) as LucyPlanStep);
  return { understanding, steps, limits: [...new Set(capped.cut ? [...limits, LIMIT_LOOKUPS_PER_REQUEST] : limits)] };
}

/**
 * Turns a request into a plan without a model. Numbers are clamped to `LUCY_LIMITS`; anything she cannot do becomes a
 * `limits` sentence; a request she cannot place gets no steps and an `understanding` that says what she can do.
 */
export function planByRules(message: string, context: PlanContext = {}): LucyPlan {
  const markets = context.markets ?? NEW_YORK_ONLY;
  const original = message.normalize("NFKC").replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').toLowerCase().trim();
  const schedule = SCHEDULE.test(original);
  SCHEDULE.lastIndex = 0;
  const withoutSchedule = original.replace(SCHEDULE, " ");
  const { hours, rest } = parseHours(withoutSchedule);
  const n = parseCount(rest.replace(/\b(\d{1,2})\s*(am|pm)\b/g, " "));

  const named: MarketRef | null =
    markets.resolveMarket(message) ?? (has(original, NEW_YORK_WORDS) ? NEW_YORK : null);
  const market = named ?? NEW_YORK;
  const outsideNewYork = market.id !== NEW_YORK.id;
  const unknown = named ? null : unknownPlace(message, markets, has(original, ON_TOPIC));
  if (unknown) {
    // "Prospects in Boise" is about a market she doesn't know yet; "the weather in Lisbon" isn't about her work at all.
    const text = has(original, ON_TOPIC) ? `I don’t know the market “${unknown}” yet.` : OUTSIDE;
    return finishPlan(`${text} ${CAPABILITIES}`, [], [], markets);
  }

  const ws = context.workingSet && context.workingSet.size > 0 ? context.workingSet : null;
  const refs = ws !== null && has(rest, /\b(those|them|these|they|that list|this list|the list|each of them|all of them)\b/);

  const wantsSend = has(rest, /\b(send|sends|sending|blast|mail merge)\b/);
  const wantsCall = has(rest, /\b(call|calls|calling|phone|ring|dial|cold call)\b/) && !has(rest, /\b15[- ]minute call\b/);
  const meetings = has(rest, /\b(book|meetings?|demos?|appointments?|calendar)\b/) && !has(rest, /\bbookable\b/);
  const pipeline = has(
    rest,
    /\b(pipeline|status|progress|replies|replied|approved|approvals?|waiting for approval|how many (drafts|emails|e-mails|approvals|replies)|how (are|is) (we|it) doing)\b/,
  );
  const marketsWord = has(rest, /\b(markets?|cities|metros?|metro areas?|expand|expansion|where (should|to|can|do) (we|i)|which states?)\b/);
  const rankWords = has(rest, /\b(best|top|which|rank|ranking|compare|where|biggest|largest|most|target)\b/);
  const prospectsWord = has(rest, /\b(prospects?|leads?|hotels?|targets?|opportunit(y|ies)|partners?|properties)\b/);
  const rank = marketsWord && (rankWords || !named) && !(named && prospectsWord);
  const decisionMakers = has(
    rest,
    /\b(decision[- ]?makers?|gms?|general managers?|contacts?|who (runs|manages|owns|to (contact|email|talk to))|directors? of sales|sales directors?|owners?|people|email addresses)\b/,
  );
  // "Reach out" and "outreach" in a question ("which hotels should we reach out to?") ask who, not for drafts.
  const question = /^(what|which|who|where|how)\b/.test(rest.trim());
  const draftWords =
    has(rest, /\b(e-?mails?|drafts?|messages?|pitch(es)?|intros?|introductions?|cold e-?mails?)\b/) ||
    (has(rest, /\b(reach out|outreach)\b/) && !rank && !question);
  // "How many drafts are waiting?" asks about drafts; it doesn't ask for new ones.
  const drafts = draftWords && !has(rest, /\bhow many\b|\bwaiting for approval\b/);
  const hoursWords = hours !== null || has(rest, /\b(hours?|when|time of day|stretch(es)?|clock|times)\b/);
  const segment: LucyToolArgs["find_prospects"]["segment"] = has(rest, /\b(not on nappr|aren't on nappr|net[- ]new|new to nappr)\b/)
    ? "net_new"
    : has(rest, /\b(convert|already on nappr|go direct|direct relationship)\b/)
      ? "convert_direct"
      : "any";
  const prospects = prospectsWord || (named !== null && !rank) || (hoursWords && has(rest, /\bwhich hotels\b/));

  const limits: string[] = [];
  const steps: StepDraft[] = [];
  let understanding = "";

  const limitNote = (requested: number | null, max: number, what: string) => {
    if (requested !== null && requested > max) limits.push(`I ${what} at most ${max} per request.`);
  };

  /** NY hotels to act on: the working set when it is the one meant, else a fresh find_prospects step. */
  const newYorkSelection = (limit: number, withoutDraft: boolean, needed: number): "working set" | "found" => {
    const wsUsable = ws !== null && ws.market === NEW_YORK.id;
    const own = hours !== null || segment !== "any" || (named !== null && prospectsWord);
    if (wsUsable && (refs || (!own && !prospectsWord && needed <= (ws?.size ?? 0)))) return "working set";
    steps.push({
      tool: "find_prospects",
      args: {
        market: NEW_YORK.id,
        ...(segment !== "any" ? { segment } : {}),
        ...(hours ? { hours } : {}),
        ...(withoutDraft ? { withoutDraft: true } : {}),
        limit: clampLimit(limit, LUCY_LIMITS.prospectsMax),
      },
    });
    return "found";
  };

  if (meetings) {
    // The full play: the best New York hotels without a draft, who runs the top 3, drafts for 20.
    // Fresh hotels unless the request points at the previous ones ("book meetings with those").
    const source = newYorkSelection(20, true, refs ? 0 : Number.POSITIVE_INFINITY);
    steps.push({ tool: "find_decision_makers", args: { top: 3 } });
    steps.push({ tool: "prepare_drafts", args: { count: 20 } });
    limits.push(LIMIT_MEETINGS);
    if (outsideNewYork) limits.push(LIMIT_NEW_YORK_ONLY);
    understanding =
      source === "working set"
        ? "You want meetings with these hotels; I’ll do the part I can: look up who runs the top 3 and prepare drafts for you to approve."
        : "You want meetings with hotel decision-makers; I’ll do the part I can: pick the best New York hotels without a draft, look up who runs the top 3 and prepare 20 drafts for you to approve.";
  } else {
    if (hoursWords && !rank && !drafts && !decisionMakers && !outsideNewYork) {
      steps.push({ tool: "market_hours", args: hours ? { hours } : {} });
      understanding = hours
        ? `You want to know which New York hotels sell day rooms from ${hoursText(hours)} that Nappr’s page doesn’t show.`
        : "You want to know which hours of the New York day hotels sell by the day that Nappr’s page doesn’t show.";
    }

    if (rank) {
      const limit = clampLimit(n ?? 10, LUCY_LIMITS.marketsMax);
      limitNote(n, LUCY_LIMITS.marketsMax, "rank");
      steps.push({ tool: "rank_markets", args: { limit } });
      understanding ||=
        "You want to know which US markets to target, ranked by how many hotels sell day rooms there against how many Nappr’s page shows.";
    }

    const ny = !outsideNewYork;
    if ((drafts || decisionMakers) && outsideNewYork) limits.push(LIMIT_NEW_YORK_ONLY);

    if (prospects && outsideNewYork && !rank) {
      const limit = clampLimit(n ?? 20, LUCY_LIMITS.prospectsMax);
      limitNote(n, LUCY_LIMITS.prospectsMax, "rank hotels");
      steps.push({ tool: "find_prospects", args: { market: market.id, limit } });
      understanding ||= `You want the top ${limit} hotels that sell day rooms in ${market.name}.`;
    }

    if (ny && (drafts || decisionMakers)) {
      const count = clampLimit(n ?? (refs && ws ? ws.size : 20), LUCY_LIMITS.draftsMax);
      const top = clampLimit(n ?? 3, LUCY_LIMITS.lookupsMax);
      const needed = drafts ? count : top;
      const source = newYorkSelection(drafts ? count : Math.max(top, n ?? 20), drafts, needed);
      if (decisionMakers) {
        limitNote(n, LUCY_LIMITS.lookupsMax, "look up decision-makers for");
        steps.push({ tool: "find_decision_makers", args: { top } });
      }
      if (drafts) {
        limitNote(n, LUCY_LIMITS.draftsMax, "prepare drafts for");
        steps.push({ tool: "prepare_drafts", args: { count } });
        // A standing instruction is set up first, so the work log opens with it.
        if (schedule) steps.unshift({ tool: "schedule_routine", args: { action: "prepare_drafts", count } });
      }
      const who = source === "working set" ? "the hotels from your last request" : "the best New York hotels that don’t have one yet";
      understanding ||= drafts
        ? `You want ${count} outreach ${count === 1 ? "draft" : "drafts"} for ${who}${schedule ? ", now and again after each morning’s crawl" : ""}.`
        : `You want the decision-makers for the top ${top} ${source === "working set" ? "hotels from your last request" : "New York hotels"}.`;
    } else if (prospects && ny && !rank) {
      const limit = clampLimit(n ?? 20, LUCY_LIMITS.prospectsMax);
      limitNote(n, LUCY_LIMITS.prospectsMax, "rank hotels");
      steps.push({
        tool: "find_prospects",
        args: {
          market: NEW_YORK.id,
          ...(segment !== "any" ? { segment } : {}),
          ...(hours ? { hours } : {}),
          ...(has(rest, /\b(without|no|don't have|haven't got)( an?)? (draft|outreach|email)/) ? { withoutDraft: true } : {}),
          limit,
        },
      });
      understanding ||= hours
        ? `You want the top ${limit} New York hotels that sell day rooms from ${hoursText(hours)} that Nappr’s page doesn’t show.`
        : `You want the top ${limit} New York hotels${segment === "net_new" ? " that aren’t on Nappr’s page" : segment === "convert_direct" ? " already on Nappr" : ""}.`;
    }

    if (schedule && !steps.some((s) => s.tool === "schedule_routine") && steps.length > 0) {
      limits.push(LIMIT_ROUTINE_DRAFTS_ONLY);
    }

    if (pipeline) {
      steps.push({ tool: "pipeline_status", args: {} });
      understanding ||= "You want a count of drafts, approvals and replies in this workspace.";
    }
  }

  if (wantsSend && !meetings) limits.push(LIMIT_SEND);
  if (wantsCall) limits.push(LIMIT_CALL);

  if (steps.length === 0) {
    const asked = wantsSend || wantsCall ? "" : "I’m not sure what you’d like me to do. ";
    return finishPlan(`${asked}${CAPABILITIES}`, [], limits, markets);
  }
  return finishPlan(understanding, steps, limits, markets);
}
