/**
 * DEV ONLY. Lucy's state for UI tests and the dev gallery. Never imported by a shipped screen.
 * Covers every result kind, a working turn, a failed step, a skipped step and a stopped turn. New York leads come from
 * the sample rows; the Philadelphia hotels, market counts and contacts are illustrative and marked as samples.
 */
import type { LucyConversation, LucyCost, LucyPlanStep, LucyRoutine, LucyState, LucyStepRun, LucyTurn, ProspectRow } from "../../shared/lucy";
import { sampleFindings } from "./samples.clock";
import { sampleRows } from "./samples";

const READ = "2026-12-12";
const FREE: LucyCost = { stringCalls: 0, stringCredits: 0, claudeCalls: 0 };

function run(step: LucyPlanStep, rest: Partial<LucyStepRun> & Pick<LucyStepRun, "status">): LucyStepRun {
  return { step, cost: FREE, ...rest };
}

// Leads to write to: the ones with no draft yet.
const nyRows = sampleRows.filter((r) => r.outreachStatus === "none");

/** The rest of the 20 Philadelphia hotels: name, neighbourhood, rating, Dayuse price and hours, on Nappr, score. */
const MORE_PHILLY: [string, string, number, number, string, string, ProspectRow["onNappr"], number][] = [
  ["The Notary Hotel", "Center City", 4.4, 109, "10:00", "16:00", "no", 62],
  ["Canopy by Hilton Philadelphia Center City", "Midtown Village", 4.6, 115, "11:00", "17:00", "no", 61],
  ["Hotel Palomar Philadelphia", "Rittenhouse", 4.4, 99, "10:00", "15:00", "yes", 59],
  ["Le Méridien Philadelphia", "Center City", 4.3, 95, "09:00", "15:00", "no", 58],
  ["Hyatt Centric Center City", "Rittenhouse", 4.4, 105, "10:00", "16:00", "no", 57],
  ["The Warwick Hotel Rittenhouse Square", "Rittenhouse", 4.2, 89, "11:00", "17:00", "no", 55],
  ["Sofitel Philadelphia at Rittenhouse Square", "Rittenhouse", 4.5, 129, "10:00", "15:00", "unknown", 54],
  ["Loews Philadelphia Hotel", "Center City", 4.2, 99, "09:00", "16:00", "no", 53],
  ["Aloft Philadelphia Downtown", "Chinatown", 4.1, 79, "10:00", "16:00", "no", 51],
  ["Philadelphia Marriott Downtown", "Center City", 4.2, 105, "11:00", "16:00", "yes", 50],
  ["Courtyard Philadelphia Downtown", "Center City", 4.1, 85, "10:00", "15:00", "no", 48],
  ["Hilton Garden Inn Philadelphia Center City", "Center City", 4.0, 79, "09:00", "15:00", "no", 47],
  ["Embassy Suites Philadelphia Center City", "Logan Square", 4.1, 89, "10:00", "16:00", "unknown", 45],
  ["Cambria Hotel Philadelphia Downtown", "Center City", 4.2, 85, "11:00", "17:00", "no", 44],
  ["The Study at University City", "University City", 4.6, 119, "10:00", "15:00", "no", 43],
  ["Hampton Inn Philadelphia Center City", "Center City", 4.0, 69, "10:00", "15:00", "no", 41],
  ["Penn’s View Hotel", "Old City", 4.3, 79, "11:00", "16:00", "no", 40],
];
const morePhilly: ProspectRow[] = MORE_PHILLY.map(([name, neighborhood, rating, fromPrice, start, end, onNappr, score]) => ({
  id: `sample-${name.toLowerCase().replace(/[^a-z]+/g, "-")}`,
  name: `Sample: ${name}`,
  neighborhood,
  rating,
  listings: [{ platform: "dayuse", fromPrice, start, end }],
  onNappr,
  score,
  reasons: [],
}));

// ---------------------------------------------------------------------------------------------
// Turn 1: prospects in Philadelphia (Claude planned it; String read Dayuse live, HotelsByDay from a saved page)
// ---------------------------------------------------------------------------------------------

const t1: LucyTurn = {
  id: "t1",
  at: "2026-12-12T14:02:00Z",
  user: "find the top 20 prospects in philadelphia",
  planner: "claude",
  understanding: "Rank the 20 Philadelphia hotels most worth a direct deal, from what the day-room sites list there.",
  steps: [
    run(
      { id: "s1", tool: "find_prospects", args: { market: "philadelphia", limit: 20 }, title: "Rank the top 20 hotels in Philadelphia" },
      {
        status: "done",
        note: "Read 3 of 4 city pages; 47 hotels found.",
        cost: { stringCalls: 2, stringCredits: 6, claudeCalls: 0 },
        startedAt: "2026-12-12T14:02:03Z",
        endedAt: "2026-12-12T14:02:21Z",
        result: {
          kind: "prospects",
          market: { id: "philadelphia", name: "Philadelphia", state: "PA", crawled: false },
          matched: 47,
          readOn: READ,
          sites: [
            { platform: "dayuse", source: "live", hotels: 42 },
            { platform: "hotelsbyday", source: "saved", hotels: 18 },
            { platform: "nappr", source: "saved", hotels: 9 },
          ],
          unread: [{ platform: "byhours", reason: "Its city page did not load within 20 seconds." }],
          rows: [
            {
              id: "sample-the-logan",
              name: "Sample: The Logan Philadelphia",
              neighborhood: "Logan Square",
              stars: 4,
              rating: 4.6,
              reviewCount: 2140,
              listings: [
                { platform: "dayuse", fromPrice: 119, start: "10:00", end: "17:00" },
                { platform: "hotelsbyday", fromPrice: 129, start: "09:00", end: "17:00" },
              ],
              onNappr: "no",
              score: 86,
              reasons: ["Sells day rooms on 2 sites and not on Nappr", "Rated 4.6 from 2,140 reviews"],
            },
            {
              id: "sample-kimpton-hotel-monaco",
              name: "Sample: Kimpton Hotel Monaco",
              neighborhood: "Old City",
              stars: 4,
              rating: 4.5,
              listings: [{ platform: "dayuse", fromPrice: 99, start: "11:00", end: "18:00" }],
              onNappr: "yes",
              score: 71,
              reasons: ["Sells 7 hours by the day on Dayuse", "Already bookable on Nappr"],
            },
            {
              id: "sample-sonesta-rittenhouse",
              name: "Sample: Sonesta Philadelphia Rittenhouse Square",
              neighborhood: "Rittenhouse",
              rating: 4.1,
              listings: [
                { platform: "dayuse", fromPrice: 89, start: "08:00", end: "14:00" },
                { platform: "resortpass", fromPrice: 75 },
              ],
              onNappr: "unknown",
              score: 64,
              reasons: ["Sells mornings from 8am on Dayuse"],
            },
            ...morePhilly,
          ],
        },
      },
    ),
  ],
  limits: [],
  reply: {
    text: "The Logan leads: it sells on two sites and not on Nappr.\nByHours’ page didn’t load, so a hotel listed only there is missing.",
    writtenBy: "claude",
  },
  followUps: ["find decision makers for the top 5", "what are the best markets to target in the us"],
  status: "done",
};

// ---------------------------------------------------------------------------------------------
// Turn 2: markets and hours (rules planned it: Claude not configured)
// ---------------------------------------------------------------------------------------------

const t2: LucyTurn = {
  id: "t2",
  at: "2026-12-12T14:05:00Z",
  user: "what are the best markets to target in the us for our outreach",
  planner: "rules",
  plannerNote: "Claude is not configured here.",
  understanding: "Rank US markets by how many hotels sell day rooms there against how many Nappr shows.",
  steps: [
    run(
      { id: "s1", tool: "rank_markets", args: { limit: 10 }, title: "Rank 10 US markets" },
      {
        status: "done",
        note: "Read 3 markets’ city pages.",
        cost: { stringCalls: 9, stringCredits: 18, claudeCalls: 0 },
        result: {
          kind: "markets",
          readOn: READ,
          rows: [
            {
              market: { id: "los-angeles", name: "Los Angeles", state: "CA", crawled: false },
              counts: { dayuse: 61, hotelsbyday: 24, byhours: null },
              competitorHotels: 61,
              napprPublic: 12,
              gap: 49,
              text: "Dayuse lists 61 hotels; Nappr’s public page shows 12.",
              source: "live",
              readOn: READ,
            },
            {
              market: { id: "philadelphia", name: "Philadelphia", state: "PA", crawled: false },
              counts: { dayuse: 42, hotelsbyday: 18, byhours: null },
              competitorHotels: 42,
              napprPublic: 9,
              gap: 33,
              text: "Dayuse lists 42 hotels; Nappr’s public page shows 9.",
              source: "live",
              readOn: READ,
            },
            {
              market: { id: "miami", name: "Miami", state: "FL", crawled: false },
              // HotelsByDay has no Miami page (no key); BYHOURS has one that could not be read (null).
              counts: { dayuse: 38, byhours: null },
              competitorHotels: 38,
              napprPublic: null,
              gap: null,
              text: "Dayuse lists 38 hotels; Nappr’s page could not be read.",
              source: "saved",
              readOn: READ,
            },
          ],
        },
      },
    ),
    run(
      { id: "s2", tool: "market_hours", args: {}, title: "Find the New York hours Nappr shows least" },
      { status: "done", note: "I found 3 hours to point out.", result: { kind: "hours", findings: sampleFindings, readOn: "2026-12-11" } },
    ),
  ],
  limits: ["I can only read the public city pages of each site, so counts are a floor, not a census."],
  reply: { text: "Los Angeles has the widest gap: 49 hotels sell day rooms there that Nappr does not show.", writtenBy: "rules" },
  followUps: [],
  status: "done",
};

// ---------------------------------------------------------------------------------------------
// Turn 3: 100 drafts every morning (a failed step, a guest's routine not saved, the pipeline)
// ---------------------------------------------------------------------------------------------

export const sampleRoutine: LucyRoutine = {
  id: "r1",
  action: "prepare_drafts",
  count: 100,
  request: "prepare 100 outreach emails every morning",
  createdAt: "2026-12-10T15:00:00Z",
  lastRun: { at: "2026-12-12T11:40:00Z", prepared: 100, remaining: 212 },
};

const t3: LucyTurn = {
  id: "t3",
  at: "2026-12-12T14:09:00Z",
  user: "prepare 100 outreach emails every morning",
  planner: "claude",
  understanding: "Set up a morning routine for 100 drafts, and prepare today’s 100 now for leads without one.",
  steps: [
    run(
      { id: "s1", tool: "schedule_routine", args: { action: "prepare_drafts", count: 100 }, title: "Set up a morning routine: 100 drafts after each crawl" },
      { status: "done", result: { kind: "routine", saved: true, routine: sampleRoutine } },
    ),
    run(
      { id: "s2", tool: "find_prospects", args: { market: "new-york", withoutDraft: true, limit: 100 }, title: "Pick the 100 best leads to write to" },
      {
        status: "done",
        // The server stores the first rows of the 100 kept; `total` says how many there are.
        result: { kind: "leads", rows: nyRows, matched: 312, total: 100, leadsQuery: "?status=none", source: "dataset", readOn: "2026-12-11" },
      },
    ),
    run(
      { id: "s3", tool: "prepare_drafts", args: { count: 100 }, title: "Prepare 100 drafts for your approval" },
      {
        status: "done",
        result: {
          kind: "drafts",
          prepared: 100,
          alreadyHad: 0,
          remaining: 212,
          writtenBy: "template",
          sample: nyRows.slice(0, 3).map((r) => ({ leadId: r.id, name: r.name, subject: `Day rooms at ${r.name} on Nappr` })),
        },
      },
    ),
  ],
  limits: ["I can’t send email: you approve and send each one from Leads."],
  reply: { text: "Your morning routine is set up: I’ll prepare 100 drafts after each crawl. Today’s 100 are waiting for your approval.", writtenBy: "claude" },
  followUps: ["how is the pipeline doing", "find decision makers for the top 5"],
  status: "done",
};

// ---------------------------------------------------------------------------------------------
// Turn 4: stopped part-way (contacts done, the rest skipped)
// ---------------------------------------------------------------------------------------------

const t4: LucyTurn = {
  id: "t4",
  at: "2026-12-12T14:20:00Z",
  user: "find decision makers for the top 5 and draft to them",
  planner: "claude",
  understanding: "Look up the general manager or sales director at the top 5 leads, then draft to each.",
  steps: [
    run(
      { id: "s1", tool: "find_decision_makers", args: { top: 5 }, title: "Look up decision-makers for the top 5" },
      {
        status: "done",
        cost: { stringCalls: 3, stringCredits: 9, claudeCalls: 1 },
        result: {
          kind: "contacts",
          looked: [
            { leadId: nyRows[0].id, name: nyRows[0].name, found: 3, top: { name: "Ben Castellano", title: "Director of sales" } },
            { leadId: nyRows[1].id, name: nyRows[1].name, found: 1, top: { name: "Maya Okafor", title: "General manager" } },
            { leadId: nyRows[2].id, name: nyRows[2].name, found: 0 },
            { leadId: nyRows[3].id, name: nyRows[3].name, found: 2, top: { name: "Priya Raman", title: "General manager" } },
            { leadId: nyRows[4].id, name: nyRows[4].name, found: 1, top: { name: "Luis Ortega", title: "Director of sales" } },
          ],
          skipped: 0,
        },
      },
    ),
    run({ id: "s2", tool: "prepare_drafts", args: { count: 5 }, title: "Prepare 5 drafts" }, { status: "skipped", note: "Stopped before this step." }),
  ],
  limits: [],
  reply: { text: "You stopped me after the lookups: I found decision-makers at 4 of the 5 hotels. No draft was written.", writtenBy: "rules" },
  followUps: ["prepare 5 drafts for those hotels"],
  status: "stopped",
};

export const sampleLucyConversation: LucyConversation = { id: "c1", turns: [t1, t2, t3, t4], updatedAt: "2026-12-12T14:21:00Z" };

export const sampleLucyState: LucyState = {
  conversation: sampleLucyConversation,
  suggestions: [],
  routines: [sampleRoutine],
  capabilities: { claude: true, canSchedule: true, stringBrowser: true },
  markets: [
    { id: "new-york", name: "New York", state: "NY", crawled: true },
    { id: "philadelphia", name: "Philadelphia", state: "PA", crawled: false },
  ],
};

/** Before the first request, as a guest on a deployment without Claude. */
export const sampleLucyFresh: LucyState = {
  conversation: null,
  suggestions: [
    { prompt: "prepare 100 outreach emails every morning", hint: "Drafts for leads without one, then a morning routine" },
    { prompt: "find the top 20 prospects in philadelphia", hint: "Reads the day-room sites’ Philadelphia pages" },
    { prompt: "what are the best markets to target in the us for our outreach", hint: "Ranks US markets by hotels Nappr doesn’t show" },
  ],
  routines: [],
  capabilities: { claude: false, canSchedule: false, stringBrowser: false },
  markets: sampleLucyState.markets,
};

/** A guest asked for a routine: not saved, with the reason. */
export const sampleRoutineNotSaved: LucyStepRun = run(
  { id: "s9", tool: "schedule_routine", args: { action: "prepare_drafts", count: 100 }, title: "Save it as a morning routine" },
  { status: "done", result: { kind: "routine", saved: false, reason: "Standing instructions need a signed-in session." } },
);

const GUEST_NO_ROUTINE = "Routines are kept for signed-in sessions only. Sign in under Settings and ask me again to save one.";

/** A guest asked for a routine: the step is skipped, its note says why, and the result repeats that reason. */
export const sampleRoutineRefused: LucyStepRun = run(
  { id: "s2", tool: "schedule_routine", args: { action: "prepare_drafts", count: 100 }, title: "Save it as a morning routine" },
  { status: "skipped", note: GUEST_NO_ROUTINE, result: { kind: "routine", saved: false, reason: GUEST_NO_ROUTINE } },
);

/** A request Lucy cannot place: no steps, and her reading and her reply are the same text. */
export const sampleUnplacedTurn: LucyTurn = {
  id: "t6",
  at: "2026-12-12T14:40:00Z",
  user: "what’s the weather in boston",
  planner: "rules",
  plannerNote: "Claude is not configured here.",
  understanding: "I can’t place that request. Ask me for prospects in a city, the markets worth a look, or drafts for leads without one.",
  steps: [],
  limits: [],
  reply: {
    text: "I can’t place that request. Ask me for prospects in a city, the markets worth a look, or drafts for leads without one.\n",
    writtenBy: "rules",
  },
  followUps: [],
  status: "done",
};

/** A turn mid-run: step 1 done, step 2 running (3 of 5), step 3 waiting. */
export const sampleWorkingTurn: LucyTurn = {
  id: "t5",
  at: "2026-12-12T14:30:00Z",
  user: "book me meetings",
  planner: "claude",
  understanding: "Find the best New York hotels to meet, look up who to write to, and prepare drafts for your approval.",
  steps: [
    run(
      { id: "s1", tool: "find_prospects", args: { market: "new-york", segment: "net_new", limit: 5 }, title: "Pick the 5 best hotels not on Nappr" },
      { status: "done", result: { kind: "leads", rows: nyRows.slice(0, 5), matched: 202, leadsQuery: "?segment=net_new", source: "dataset", readOn: "2026-12-11" } },
    ),
    run(
      { id: "s2", tool: "find_decision_makers", args: { top: 5 }, title: "Look up decision-makers for the 5" },
      { status: "running", progress: { done: 3, total: 5 }, cost: { stringCalls: 2, stringCredits: 6, claudeCalls: 0 } },
    ),
    run({ id: "s3", tool: "prepare_drafts", args: { count: 5 }, title: "Prepare 5 drafts" }, { status: "pending" }),
  ],
  limits: ["I can’t book meetings or send email: I prepare drafts, and you approve and send them."],
  followUps: [],
  status: "working",
};

export const sampleLucyWorking: LucyState = {
  ...sampleLucyState,
  conversation: { id: "c1", turns: [t1, sampleWorkingTurn], updatedAt: "2026-12-12T14:30:10Z" },
};

/** Live reading stopped (String's allowance), so saved pages were read: the server says why, and copies it into the note. */
const SAVED_BECAUSE = "String’s allowance for today was used up, so I read the pages saved on Dec 10, 2026.";
const t1Prospects = t1.steps[0].result as Extract<NonNullable<LucyStepRun["result"]>, { kind: "prospects" }>;
export const sampleProspectsSaved: LucyStepRun = run(t1.steps[0].step, {
  status: "done",
  note: `Read 3 of 4 city pages; 47 hotels found. ${SAVED_BECAUSE}`,
  result: { ...t1Prospects, sites: t1Prospects.sites.map((s) => ({ ...s, source: "saved" as const })), readOn: "2026-12-10", savedBecause: SAVED_BECAUSE },
});
