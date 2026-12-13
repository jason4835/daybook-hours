/**
 * Constants shared by engine, functions and UI. Plain data only (safe to import in the browser).
 */
import type { CompetitorId, DayWindow, PlatformId, Segment, SignalId, Tier, UnnamedAggregator, ZoneId } from "./types";

export const APP_NAME = "Daybook";
export const TIMEZONE = "America/New_York";

/** Canonical platform order everywhere (chips, tables, day strips, CSV). */
export const PLATFORM_ORDER: PlatformId[] = [
  "nappr",
  "dayuse",
  "hotelsbyday",
  "byhours",
  "daybreak",
  "resortpass",
  "direct",
];

export interface PlatformMeta {
  id: PlatformId;
  label: string;
  /** Two or three letters for tight spaces. */
  short: string;
  /** Public NYC listing page (the page we read). */
  url: string;
  /** How we read it. */
  via: "fetch" | "browser" | "search";
  note: string;
}

export const PLATFORMS: Record<PlatformId, PlatformMeta> = {
  nappr: {
    id: "nappr",
    label: "Nappr",
    short: "NP",
    url: "https://www.nappr.io/hotels/us/new-york-ny-usa",
    via: "browser",
    note: "Nappr’s own public listing",
  },
  dayuse: {
    id: "dayuse",
    label: "Dayuse",
    short: "DU",
    url: "https://www.dayuse.com/s/united-states/new-york",
    via: "fetch",
    note: "Most important competitor",
  },
  hotelsbyday: {
    id: "hotelsbyday",
    label: "HotelsByDay",
    short: "HBD",
    url: "https://www.hotelsbyday.com/en/hotels/united-states/new-york",
    via: "browser",
    note: "Competitor",
  },
  byhours: {
    id: "byhours",
    label: "BYHOURS",
    short: "BYH",
    url: "https://www.byhours.com/en/new-york-city-527826d.html",
    via: "browser",
    note: "Competitor",
  },
  daybreak: {
    id: "daybreak",
    label: "DayBreakHotels",
    short: "DBH",
    url: "https://www.daybreakhotels.com/US/en-US/29/day-use-hotel-room/new-york-city",
    via: "fetch",
    note: "Competitor",
  },
  resortpass: {
    id: "resortpass",
    label: "ResortPass",
    short: "RP",
    url: "https://www.resortpass.com/s/us/ny/new-york/day-room",
    via: "fetch",
    note: "Day rooms; its listing page shows no hours",
  },
  direct: {
    id: "direct",
    label: "Hotel direct",
    short: "DIR",
    url: "",
    via: "search",
    note: "Sells daytime stays on its own website",
  },
};

export interface ZoneMeta {
  id: ZoneId;
  label: string;
  priority: boolean;
  /** Rough centre for map labels: [lng, lat]. */
  center: [number, number];
}

export const ZONE_ORDER: ZoneId[] = [
  "midtown",
  "penn",
  "fidi",
  "jfk",
  "lga",
  "manhattan_other",
  "brooklyn",
  "queens",
  "bronx",
  "staten_island",
  "nj",
  "other",
];

export const ZONES: Record<ZoneId, ZoneMeta> = {
  midtown: { id: "midtown", label: "Midtown", priority: true, center: [-73.9819, 40.7575] },
  penn: { id: "penn", label: "Penn Station", priority: true, center: [-73.9935, 40.7506] },
  fidi: { id: "fidi", label: "Financial District", priority: true, center: [-74.0095, 40.7075] },
  jfk: { id: "jfk", label: "JFK", priority: true, center: [-73.7781, 40.6413] },
  lga: { id: "lga", label: "LaGuardia", priority: true, center: [-73.874, 40.7769] },
  manhattan_other: { id: "manhattan_other", label: "Manhattan (other)", priority: false, center: [-73.9712, 40.7831] },
  brooklyn: { id: "brooklyn", label: "Brooklyn", priority: false, center: [-73.9442, 40.6782] },
  queens: { id: "queens", label: "Queens", priority: false, center: [-73.7949, 40.7282] },
  bronx: { id: "bronx", label: "Bronx", priority: false, center: [-73.8648, 40.8448] },
  staten_island: { id: "staten_island", label: "Staten Island", priority: false, center: [-74.1502, 40.5795] },
  nj: { id: "nj", label: "New Jersey", priority: false, center: [-74.0776, 40.7282] },
  other: { id: "other", label: "Other", priority: false, center: [-73.9857, 40.7484] },
};

export const PRIORITY_ZONES: ZoneId[] = ["midtown", "penn", "fidi", "jfk", "lga"];

/** Zone geometry used by engine/resolve/zones.ts. */
export const ZONE_GEO = {
  penn: { lat: 40.7506, lng: -73.9935, radiusM: 650 },
  midtown: { latMin: 40.7445, latMax: 40.7685 },
  fidi: { latMax: 40.715, lngMin: -74.02, lngMax: -73.998 },
  jfk: { lat: 40.6413, lng: -73.7781, radiusM: 6000 },
  lga: { lat: 40.7769, lng: -73.874, radiusM: 4500 },
} as const;

/** Scoring. */
export const SIGNAL_ORDER: SignalId[] = ["evidence", "location", "relationship"];
export const SIGNAL_MAX: Record<SignalId, number> = { evidence: 45, location: 30, relationship: 25 };
export const SIGNAL_LABEL: Record<SignalId, string> = {
  evidence: "Day-use evidence",
  location: "Location and demand",
  relationship: "Direct relationship",
};
export const SIGNAL_QUESTION: Record<SignalId, string> = {
  evidence: "Does the hotel already sell, or look receptive to, daytime stays?",
  location: "Is it where daytime demand is?",
  relationship: "How likely is a direct deal with the decision-maker?",
};
export const TIER_MIN: Record<Tier, number> = { A: 75, B: 55, C: 0 };
export const SEGMENT_LABEL: Record<Segment, string> = {
  net_new: "Not on Nappr",
  convert_direct: "On Nappr via aggregator",
  whitespace: "No day-use presence yet",
};
export const SEGMENT_HINT: Record<Segment, string> = {
  net_new: "Sells daytime stays elsewhere. Already bought into the concept.",
  convert_direct: "Nappr has it through an aggregator. A direct deal means better margin and control.",
  whitespace: "Fits the ideal partner profile but sells no daytime stays that we could find.",
};

/** Radar thresholds. */
export const PRICE_FLAG_PCT = 5;
/** Nappr sells stays of 2 to 12 hours. A longer band on a listing is an availability window, not a stay. */
export const MAX_STAY_HOURS = 12;
/** Two stays are like-for-like for a price comparison when their lengths differ by at most this many minutes. */
export const STAY_MATCH_MIN = 60;
/** A "from" price under this is not a room (parking pass, add-on) and is left out of comparisons and medians. */
export const MIN_ROOM_PRICE = 25;
export const PRICE_ALERT_PCT = 10;

/** Day strip axis: 6am to midnight. */
export const DAY_START_HOUR = 6;
export const DAY_END_HOUR = 24;

/**
 * Platforms whose listings give the hours a day room is sold, and so can be placed on the clock and compared hour by
 * hour and price by stay length. ResortPass is left out for one reason only: its New York day-room page lists a day
 * room and a "from" price per hotel but no hours. A hotel on ResortPass does sell a day room (it counts as presence
 * and as evidence for a lead); it just has no hours to draw. Never describe it as selling passes: the crawl keeps
 * day-room products only.
 */
export const ROOM_PLATFORMS: CompetitorId[] = ["dayuse", "hotelsbyday", "byhours", "daybreak", "direct"];

/**
 * Tonight's rate: day prices against the same hotel's overnight rate on Google Hotels. One `googlehotels/hotel` call
 * reads up to 300 hotels, billed per hotel, so the crawl asks for the best leads Google already matched, up to this many.
 */
export const TONIGHT_MAX_LEADS = 40;
/** A day price and an overnight rate further apart than this many days are not put side by side. */
export const TONIGHT_MAX_DAYS_APART = 1;

/** Day-room windows by start time, minutes after midnight (from inclusive, to exclusive). */
export const DAY_WINDOWS: { id: DayWindow; label: string; from: number; to: number }[] = [
  { id: "morning", label: "Starts before 11am", from: 0, to: 11 * 60 },
  { id: "midday", label: "Starts 11am to 2pm", from: 11 * 60, to: 14 * 60 },
  { id: "afternoon", label: "Starts 2pm to 5pm", from: 14 * 60, to: 17 * 60 },
  { id: "evening", label: "Starts 5pm or later", from: 17 * 60, to: 24 * 60 },
];

/** Industry rules quoted beside the ratio. Each says exactly what its source says; checked on Dec 12, 2026. */
export const TONIGHT_SOURCES = {
  dayuse: {
    text: "Dayuse requires hotels to price a day room at least 30% below their standard overnight rate.",
    label: "Dayuse partner blog",
    url: "https://partners-blog.dayuse.com/en-us/dayuse-integrate-your-hotel",
  },
  usali: {
    text: "Under USALI (11th revised edition), day-use rooms are reported in Other Rooms Revenue and are not counted in occupancy.",
    label: "AHLA Financial Management Committee",
    url: "https://www.ahla.com/sites/default/files/Day%20Use%20Rooms-%20The%20Whats%20The%20Hows%20and%20An%20Example.pdf",
  },
} as const;

/** Day sheet: how far away a hotel still counts as a neighbour, and how many are shown. */
export const SHEET_NEIGHBOUR_RADIUS_M = 800;
export const SHEET_MAX_NEIGHBOURS = 3;

/** Public Nappr facts that may appear in outreach. Nothing private goes here. */
export const NAPPR_PUBLIC = {
  name: "Nappr",
  site: "https://www.nappr.io",
  hotels: "6,100+",
  countries: "41",
  airports: "60",
  stayHours: "2 to 12 hours",
} as const;

export const DEFAULT_SENDER = {
  name: "Jared Lerner",
  title: "Founder and ZzZEO",
  company: "Nappr",
} as const;

/** Client and submission attribution (approved by Jared for public use). */
export const CLIENT = {
  business: "Nappr",
  person: "Jared Lerner",
  role: "Founder & ZzZEO",
} as const;

/** A Nappr hotel's source when it is reached through an aggregator the deployment has not named. */
export const UNNAMED_AGGREGATOR: UnnamedAggregator = "aggregator";

/** Schedules (UTC cron). */
export const SCHEDULE = {
  daily: "0 11 * * *",
  weekly: "0 12 * * 1",
  dailyLabel: "Every day at 6:00am New York time",
  weeklyLabel: "Mondays at 7:00am New York time",
} as const;

/** Partnership pipeline stages, in funnel order. closed_lost is an exit, not a step. */
export const PIPELINE_STAGES = [
  "qualified",
  "contacted",
  "responded",
  "meeting_scheduled",
  "partnership_secured",
  "closed_lost",
] as const;

export const PIPELINE_STAGE_LABEL: Record<(typeof PIPELINE_STAGES)[number], string> = {
  qualified: "Qualified",
  contacted: "Contacted",
  responded: "Responded",
  meeting_scheduled: "Meeting scheduled",
  partnership_secured: "Partnership secured",
  closed_lost: "Closed, lost",
};
