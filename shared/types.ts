/**
 * Daybook domain types. Source of truth for every shape that crosses a module boundary.
 * Imported by engine/, netlify/functions/ and src/. Types only: no runtime code here.
 *
 * Conventions
 * - Times of day are "HH:MM" 24h strings in America/New_York. "24:00" is allowed as an end time.
 * - Dates are "YYYY-MM-DD" in America/New_York unless a field name ends in `At` (then ISO 8601 UTC).
 * - Money is a plain number in major units (dollars), with a separate ISO currency code.
 * - Ratings are normalized to a 0..5 scale.
 */

// ---------------------------------------------------------------------------------------------
// Platforms and places
// ---------------------------------------------------------------------------------------------

/** Where a hotel can be found selling day-use rooms. `direct` = the hotel's own website. */
export type PlatformId = "nappr" | "dayuse" | "hotelsbyday" | "byhours" | "daybreak" | "resortpass" | "direct";

export type CompetitorId = Exclude<PlatformId, "nappr">;

export type ZoneId =
  | "midtown"
  | "penn"
  | "fidi"
  | "jfk"
  | "lga"
  | "manhattan_other"
  | "brooklyn"
  | "queens"
  | "bronx"
  | "staten_island"
  | "nj"
  | "other";

export type AnchorKind = "airport" | "transit" | "hospital" | "business" | "tourist";

export interface DemandAnchor {
  kind: AnchorKind;
  name: string;
  /** Straight-line distance in metres. */
  distanceM: number;
}

export interface ZoneInfo {
  id: ZoneId;
  label: string;
  /** One of Jared's five NYC priority zones. */
  priority: boolean;
  /** How the zone was decided. */
  basis: "coordinates" | "address" | "neighborhood" | "zip" | "unknown";
  /** Nearest demand anchors, closest first (at most one per kind is enough; may be empty). */
  anchors: DemandAnchor[];
}

export type SourceKind = "listing" | "search" | "hotel_site" | "linkedin" | "google" | "csv" | "other";

/** A link Jared can click to check where a fact came from. */
export interface SourceLink {
  label: string;
  url: string;
  kind: SourceKind;
  capturedAt?: string;
}

// ---------------------------------------------------------------------------------------------
// Listings (one hotel as seen on one platform) and offers
// ---------------------------------------------------------------------------------------------

export interface TimeSlot {
  /** "HH:MM" local */
  start: string;
  /** "HH:MM" local, may be "24:00" */
  end: string;
  durationMin: number;
}

export interface Offer {
  slot: TimeSlot;
  /** Price the guest pays for this slot, including the platform's booking fees when the page shows them. */
  price: number;
  /** Price before platform booking fees, when the platform shows both. */
  priceBeforeFees?: number;
  /** Struck-through reference price (usually the overnight rate), when shown. */
  comparePrice?: number;
  currency: string;
  roomName?: string;
  /** Local date the offer applies to, when the source is date specific. */
  date?: string;
}

/**
 * How a record was read. "saved" is a public page (or the page's own data response) saved earlier and parsed offline:
 * what the three browser sources use when no String key is set. It must never be reported as "browser".
 */
export type CaptureMethod = "fetch" | "browser" | "integration" | "search" | "csv" | "saved";

export interface Listing {
  platform: PlatformId;
  /** The platform's own id or slug for the hotel. Stable across crawls. */
  platformHotelId: string;
  name: string;
  /** Public page for this hotel on that platform (or the platform's city page when there is no hotel page). */
  url: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  neighborhood?: string;
  lat?: number;
  lng?: number;
  stars?: number;
  /** 0..5 */
  rating?: number;
  reviewCount?: number;
  /** Raw brand / chain / group strings exactly as the platform gives them. */
  brand?: string;
  chain?: string;
  group?: string;
  /**
   * Every bookable time window the page shows, priced or not (de-duplicated, earliest first).
   * Listing pages usually show windows plus a single "from" price, so `slots` is the reliable field for hours.
   */
  slots: TimeSlot[];
  /** Windows for which we know the exact price (hotel detail pages, APIs, CSV). Often empty. */
  offers: Offer[];
  /** Lowest comparable day-room price shown for the hotel on this platform. Undefined when not comparable. */
  fromPrice?: number;
  currency?: string;
  /** Platform tags as shown, e.g. HotelsByDay "Day use room", "Parking Pass", "Room selection". */
  labels?: string[];
  capturedAt: string;
  via: CaptureMethod;
}

// ---------------------------------------------------------------------------------------------
// Canonical hotels
// ---------------------------------------------------------------------------------------------

export type BrandKind = "independent" | "soft_brand" | "franchise" | "managed_chain" | "unknown";

export interface BrandInfo {
  /** e.g. "Courtyard", "Tapestry Collection", "Moxy". Undefined for independents. */
  name?: string;
  /** e.g. "Marriott", "Hilton", "IHG", "Hyatt", "Wyndham", "Choice", "Accor", "Best Western". */
  parent?: string;
  kind: BrandKind;
}

export interface PlatformPresence {
  platform: PlatformId;
  url: string;
  platformHotelId?: string;
  fromPrice?: number;
  currency?: string;
  /** All windows shown on that platform (see Listing.slots). */
  slots: TimeSlot[];
  /** Windows with an exact price. */
  offers: Offer[];
  rating?: number;
  reviewCount?: number;
  capturedAt: string;
  /** For `direct`: the phrase on the hotel's own site that shows it sells daytime stays. */
  evidence?: string;
}

/** Tells a hotel already on Nappr through an aggregator apart from one not on Nappr at all (a client requirement). */
export type NapprStatus = "direct" | "via_aggregator" | "not_on_nappr";

/** Inventory source for a hotel Nappr gets through an aggregator the deployment has not named. */
export type UnnamedAggregator = "aggregator";
export type NapprInventorySource = PlatformId | UnnamedAggregator;

/**
 * A Nappr hotel URL carries a provider code (`/hotel/{id}/{provider}/…`); a deployment may map codes to platforms
 * (DAYBOOK_NAPPR_PROVIDERS). Empty: no mapping.
 */
export type NapprProviders = Readonly<Record<string, PlatformId>>;

export interface Hotel {
  /** Stable, URL-safe id derived from the normalized name plus a location hint. Same hotel => same id every crawl. */
  id: string;
  name: string;
  normalizedName: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  neighborhood?: string;
  lat?: number;
  lng?: number;
  zone: ZoneInfo;
  stars?: number;
  rating?: number;
  reviewCount?: number;
  /** Which source the headline rating came from. */
  ratingSource?: PlatformId | "google";
  brand: BrandInfo;
  /** True when the name or category marks it as a motel. */
  isMotel: boolean;
  website?: string;
  phone?: string;
  /** One entry per platform the hotel is listed on (including `nappr` and `direct` when applicable). */
  presence: PlatformPresence[];
  napprStatus: NapprStatus;
  /**
   * The aggregator Nappr gets this hotel through, when `napprStatus === "via_aggregator"` and the deployment maps the
   * provider code in Nappr's hotel URLs to a platform (DAYBOOK_NAPPR_PROVIDERS). Undefined otherwise.
   */
  napprVia?: PlatformId;
  /** 0..1, the weakest pairwise match among the listings merged into this hotel (1 when only one listing). */
  matchConfidence: number;
  sources: SourceLink[];
  /** The night's lowest public rate on Google Hotels, when the overnight step read it (engine/adapters/google.ts). */
  overnight?: OvernightRate;
}

/**
 * One night at the hotel as Google Hotels lists it: every booking site's nightly price, read through String's
 * `googlehotels/hotel`. Public prices only. Revenue managers think in this rate, so day prices are put against it.
 */
export interface OvernightRate {
  /** The night (check-in date, New York), YYYY-MM-DD. */
  date: string;
  /** Lowest nightly price before taxes over every booking site Google lists, the hotel's own included. */
  lowest: number;
  /** The booking site with that price, as Google names it. */
  lowestSite: string;
  currency: string;
  /** The hotel's own website's nightly price before taxes, when Google lists one. */
  ownSite?: { site: string; price: number };
  /** How many booking sites Google listed with a price. */
  sites: number;
  /** Google Hotels page for the property. */
  url: string;
  capturedAt: string;
}

// ---------------------------------------------------------------------------------------------
// Nappr's own inventory (public listing in demo mode, Jared's CSVs in private mode)
// ---------------------------------------------------------------------------------------------

export type DataMode = "demo" | "private";

export interface NapprInventoryHotel {
  /** Nappr / aggregator hotel id. In an inventory export it is the supplying platform's own id for the hotel. */
  hotelId: string;
  name: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  lat?: number;
  lng?: number;
  rating?: number;
  reviewCount?: number;
  /**
   * Where Nappr gets it: a platform id, "nappr" for a direct contract, or `UNNAMED_AGGREGATOR` when it comes through an
   * aggregator the deployment has not named.
   */
  source: NapprInventorySource;
  listingUrl?: string;
  /** Windows shown (public listing) or derived from offers (CSV). */
  slots: TimeSlot[];
  /** Comparable ("leisure") day-stay offers, each with its local date when known. Empty in demo mode. */
  offers: Offer[];
  /** Lowest comparable price. In demo mode this is the public "from" price. */
  fromPrice?: number;
}

export interface NapprInventory {
  mode: DataMode;
  capturedAt: string;
  hotels: NapprInventoryHotel[];
  /** Local date range covered by the offers, when known. */
  dateRange?: { from: string; to: string };
}

// ---------------------------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------------------------

/** gm = General Manager, dos = Director of Sales (and Marketing), dorm = Director of Revenue (Management). */
export type ContactRole = "gm" | "dos" | "dorm" | "owner" | "hotel_manager" | "other";

/**
 * published = found on the hotel's own site; verified = confirmed by an enrichment provider;
 * pattern = inferred (from the hotel's domain, or by an email finder that could not confirm the mailbox) and
 * clearly unverified; verified = an email finder confirmed the mailbox; none = no email.
 */
export type EmailStatus = "published" | "verified" | "pattern" | "none";

export interface Contact {
  id: string;
  name: string;
  title: string;
  role: ContactRole;
  email?: string;
  emailStatus: EmailStatus;
  linkedinUrl?: string;
  /** 0..1 */
  confidence: number;
  sources: SourceLink[];
  foundAt: string;
  /** The email finder that was asked about this person ("String Enrich"), whatever it answered. Asked once per finder. */
  emailCheckedBy?: string;
  /** That finder's confidence in the address, 0 to 100. */
  emailScore?: number;
}

// ---------------------------------------------------------------------------------------------
// Scoring and leads
// ---------------------------------------------------------------------------------------------

export type SignalId = "evidence" | "location" | "relationship";

export interface ScoreReason {
  signal: SignalId | "quality";
  /** Points this reason added (0 for quality-gate notes). */
  points: number;
  /** Plain language, shown to Jared as-is. */
  reason: string;
  sourceUrl?: string;
}

export type Tier = "A" | "B" | "C";

/**
 * net_new        on a competitor or selling direct, not on Nappr
 * convert_direct on Nappr through an aggregator: convert to a direct relationship
 * whitespace     fits the profile, no day-use presence found anywhere
 */
export type Segment = "net_new" | "convert_direct" | "whitespace";

export interface LeadScore {
  /** Final 0..100 score after the quality gate, rounded. */
  total: number;
  /** Sum of the three signals before the quality gate. */
  raw: number;
  /** 0..45 */
  evidence: number;
  /** 0..30 */
  location: number;
  /** 0..25 */
  relationship: number;
  qualityMultiplier: number;
  tier: Tier;
  segment: Segment;
  deprioritized: boolean;
  deprioritizedReason?: string;
  reasons: ScoreReason[];
  /** Two or three sentences assembled from `reasons`. */
  explanation: string;
}

export interface Lead {
  /** Same as hotel.id */
  id: string;
  /** 1 = best. */
  rank: number;
  hotel: Hotel;
  score: LeadScore;
  contacts: Contact[];
  primaryContactId?: string;
}

// ---------------------------------------------------------------------------------------------
// Outreach
// ---------------------------------------------------------------------------------------------

export type OutreachStatus = "draft" | "approved" | "skipped" | "sent";

export interface OutreachDraft {
  hotelId: string;
  contactId?: string;
  subject: string;
  body: string;
  linkedinNote: string;
  status: OutreachStatus;
  generatedBy: "claude" | "template";
  model?: string;
  createdAt: string;
  editedAt?: string;
  approvedAt?: string;
  approvedBy?: string;
  /**
   * When the email went out: stamped when a live send on approval succeeds, or when a human clicks "Mark as sent"
   * after sending it from their own mail.
   */
  sentAt?: string;
  /** What approving last did with this email: the exact message built from the approved text, and its fate. */
  delivery?: EmailDelivery;
  /** Body word range the server checked this draft against (60 to 110 with a day sheet, else 90 to 130). Absent on older drafts. */
  wordLimits?: { min: number; max: number };
}

/**
 * The email one approval produced. In "preview" mode (the default) nothing leaves Daybook: the message is built and
 * shown exactly as it would be sent. "live" mode hands it to Resend, and only for a signed-in session.
 */
export interface EmailDelivery {
  mode: "preview" | "live";
  /**
   * previewed: built, not sent. sent: accepted by Resend. blocked: not sent by rule (see reason). failed: Resend refused,
   * nothing was sent. unknown: the request went out but Resend did not confirm it (a timeout, an unreadable answer), so
   * it may have been sent; no email goes to this hotel again until a person checks Resend and records the outcome.
   */
  status: "previewed" | "sent" | "blocked" | "failed" | "unknown";
  /** When this was decided (the approval time). */
  at: string;
  /** The recipient: only an address published on the hotel's own site, or verified. Absent when there is none. */
  to?: string;
  /** DAYBOOK_MAIL_FROM with the sender's name, when configured. */
  from?: string;
  replyTo?: string;
  /** The text approved, as it was (or would be) sent: edits made before approving are included. */
  subject: string;
  body: string;
  /** Why it was not sent (blocked, failed, or a preview where live sending is on but not allowed for this session). */
  reason?: string;
  /** Resend's id for a live send. */
  providerId?: string;
}

export interface SenderProfile {
  name: string;
  title: string;
  company: string;
  email?: string;
  phone?: string;
  /** Optional extra line under the name in the signature. */
  signatureNote?: string;
}

// ---------------------------------------------------------------------------------------------
// Radar
// ---------------------------------------------------------------------------------------------

export interface PlatformSummary {
  platform: PlatformId;
  /** Hotels listed on the platform in the NYC area. */
  total: number;
  /** Of those, how many are not on Nappr at all. */
  notOnNappr: number;
  /** Of those, how many Nappr has through an aggregator. */
  onNapprViaAggregator: number;
  medianFromPrice?: number;
  capturedAt?: string;
}

export interface CoverageCell {
  platform: PlatformId;
  zone: ZoneId;
  listed: number;
  notOnNappr: number;
}

export interface CoverageGap {
  hotelId: string;
  name: string;
  zone: ZoneId;
  platforms: PlatformId[];
  fromPrice?: number;
  rating?: number;
  stars?: number;
  leadScore?: number;
}

export interface PricePoint {
  platform: PlatformId;
  price: number;
  /**
   * price / (durationMin / 60), rounded to cents. Absent when `slot` is longer than MAX_STAY_HOURS: that is the window
   * the platform sells day stays in (Nappr's public card shows "6 AM - 9 PM"), not one bookable stay, so a per-hour
   * figure would be meaningless.
   */
  perHour?: number;
  slot: TimeSlot;
  date?: string;
  url?: string;
  /** "offer" = exact price for that slot; "from_price" = the platform's lowest shown price, slot is its first window. */
  basis: "offer" | "from_price";
}

export interface PriceComparison {
  hotelId: string;
  name: string;
  zone: ZoneId;
  nappr: PricePoint;
  competitor: PricePoint;
  /** (nappr.price - competitor.price) / competitor.price * 100, one decimal. Positive = Nappr is dearer. */
  deltaPct: number;
  /**
   * "nappr_higher" / "nappr_lower" / "parity" are claimed only for like-for-like stays: both sides are one bookable
   * stay and their lengths are within STAY_MATCH_MIN of each other. Anything else is "not_comparable": the two prices
   * are still shown side by side, but never counted or flagged as dearer or cheaper.
   */
  flag: "nappr_higher" | "nappr_lower" | "parity" | "not_comparable";
}

export type SlotFlag = "competitor_earlier" | "competitor_later" | "competitor_longer";

export interface SlotComparison {
  hotelId: string;
  name: string;
  zone: ZoneId;
  nappr: TimeSlot[];
  competitors: { platform: PlatformId; slots: TimeSlot[] }[];
  flags: SlotFlag[];
}

/** When a day room starts. A revenue manager prices a morning room differently from an evening one. */
export type DayWindow = "morning" | "midday" | "afternoon" | "evening";

/** One public day-room price on a day-use site (never Nappr's), with the window it buys when that is known. */
export interface DayPrice {
  platform: CompetitorId;
  price: number;
  /** The window this price buys. Absent for a "from" price shown over several windows of different lengths. */
  slot?: TimeSlot;
  basis: "offer" | "from_price";
  /** New York date the price is for (the offer's date, else the day the listing was read). */
  date: string;
  url: string;
}

/** A hotel's day price as a share of the night's lowest rate at the same hotel. */
export interface DayRatio {
  hotelId: string;
  name: string;
  zone: ZoneId;
  /** The lowest public day price: an exact offer when there is one. */
  day: DayPrice;
  overnight: OvernightRate;
  /** day.price / overnight.lowest, three decimals. */
  ratio: number;
  /** The lowest day price in each window that has one, with its ratio. */
  windows: { window: DayWindow; day: DayPrice; ratio: number }[];
}

/** The ratio across hotels: one zone (or all) and one window (or any). */
export interface TonightCell {
  zone: ZoneId | "all";
  window: DayWindow | "any";
  /** Hotels counted: each hotel once, at its lowest day price in that window. */
  hotels: number;
  median: number;
  low: number;
  high: number;
}

/** Day prices against the same hotels' overnight rates, for the Radar and the lead pane. */
export interface TonightMarket {
  /** Hotels with an overnight rate on file. 0 until the overnight step has run. */
  read: number;
  /** Nights the rates are for, earliest first. */
  nights: string[];
  /** Of those hotels, how many Google lists with an offer from the hotel's own website. */
  ownSite: number;
  /** Hotels with both a day price and an overnight rate, lowest ratio first. */
  hotels: DayRatio[];
  cells: TonightCell[];
}

export interface Radar {
  generatedAt: string;
  inventoryMode: DataMode;
  platforms: PlatformSummary[];
  coverage: CoverageCell[];
  /** Hotels a competitor offers that Nappr does not, best first. */
  gaps: CoverageGap[];
  prices: PriceComparison[];
  slots: SlotComparison[];
}

// ---------------------------------------------------------------------------------------------
// The market clock and the day sheet. In day-use the hour is the product, so the hour is the unit here.
// ---------------------------------------------------------------------------------------------

/**
 * Hours of the day as a bitmask: bit h is set when the whole local hour h:00 to (h+1):00 is covered (0 <= h <= 23).
 * A window 9:30am to 3pm covers hours 10..14. Only hours DAY_START_HOUR..DAY_END_HOUR-1 are ever shown.
 */
export type HourMask = number;

export interface HotelHours {
  /**
   * Hours a day room is for sale on any site that lists hours: every ROOM_PLATFORMS site and Nappr itself. Nappr's
   * hours are always a subset, so `market & ~nappr` is exactly what the hotel would add to Nappr, and no count of
   * Nappr hotels can exceed the market's.
   */
  market: HourMask;
  /** Hours a room is for sale on Nappr (its public listing in demo mode, the full inventory in private mode). */
  nappr: HourMask;
}

export interface ClockCell {
  /** Local hour the cell starts at: 18 means 6pm to 7pm. */
  hour: number;
  /** Hotels with a room for sale this hour on at least one competitor room platform. */
  market: number;
  /** Hotels with a room for sale this hour on Nappr. */
  nappr: number;
  /** Hotels the market sells this hour that Nappr does not sell this hour: the hour's shortfall. */
  open: number;
}

export interface ClockRow {
  zone: ZoneId | "all";
  label: string;
  priority: boolean;
  /** Hotels in the zone with at least one window on any room platform or on Nappr. */
  hotels: number;
  /** One cell per hour from DAY_START_HOUR to DAY_END_HOUR - 1. */
  cells: ClockCell[];
}

export interface ClockFinding {
  zone: ZoneId | "all";
  zoneLabel: string;
  /** The one hour the finding is about (local, 6 to 23): `market`, `nappr` and `text` are that hour's. */
  hour: number;
  /**
   * Inclusive start hour and exclusive end hour of the stretch around `hour` that the finding links to (Leads, the
   * brush): the best-ranked stretch of 2 to 4 hours holding it, or the hour alone. Its counts are not the finding's.
   */
  fromHour: number;
  toHour: number;
  /** Hotels the market sells at `hour`, and of those, hotels Nappr sells at `hour`. */
  market: number;
  nappr: number;
  /** One plain sentence about `hour`, built from the numbers above. Counts only: no adjectives, no demand or revenue claims. */
  text: string;
  /**
   * The same count at Nappr's best hour, for scale: "At 1pm it shows 69 of 255." Present when the finding is ranked
   * against that hour. Counts only.
   */
  context?: string;
}

export interface MarketClock {
  generatedAt: string;
  inventoryMode: DataMode;
  /** Platforms counted as "the market". */
  platforms: CompetitorId[];
  all: ClockRow;
  zones: ClockRow[];
  /** The largest shortfalls against Nappr's own best hour, largest first, at most 6. */
  findings: ClockFinding[];
  /** Every hotel in the dataset, on the clock or not. */
  hotelsTotal?: number;
  /**
   * Hotels that sell a day room only on sites whose listings show no hours (ResortPass), so they cannot be placed
   * on the clock. `all.hotels + hotelsWithoutHours` should equal `hotelsTotal`; the clock states this number.
   */
  hotelsWithoutHours?: number;
}

/** One platform's line on a hotel's day sheet. */
export interface DaySheetRow {
  platform: PlatformId;
  url: string;
  slots: TimeSlot[];
  fromPrice?: number;
  capturedAt: string;
  via?: CaptureMethod;
}

export interface DaySheetNeighbour {
  id: string;
  name: string;
  distanceM: number;
  stars?: number;
  rows: { platform: PlatformId; slots: TimeSlot[] }[];
  /** Hours this neighbour sells that the hotel sells nowhere. Never empty: a neighbour with nothing to show is left out. */
  extraHours: HourMask;
  /** e.g. "Sells 7am to noon on Dayuse." Facts only. */
  text: string;
}

/**
 * A hotel's own daytime hours as guests see them, on one page. Built only from public listings. This is what a lead
 * produces instead of a generic email: something the general manager can check and has not seen before.
 */
export interface DaySheet {
  hotelId: string;
  name: string;
  address?: string;
  neighborhood?: string;
  zoneLabel: string;
  stars?: number;
  /** Local date the listings were read. */
  capturedOn: string;
  rows: DaySheetRow[];
  /** Hours for sale on at least one platform, Nappr included. */
  soldHours: HourMask;
  /** Hours between DAY_START_HOUR and DAY_END_HOUR that no platform sells. */
  unsoldHours: HourMask;
  unsoldRanges: { start: string; end: string }[];
  /** Up to SHEET_MAX_NEIGHBOURS hotels within SHEET_NEIGHBOUR_RADIUS_M that sell hours this hotel does not. */
  neighbours: DaySheetNeighbour[];
  /** Two to four checkable sentences about this hotel's own listings. No adjectives, no revenue or demand claims. */
  facts: string[];
  /** Every site that was checked, so "nothing for sale after 5pm" has a stated scope. */
  checked: DaySheetChecked[];
  /** The hotel's day price against the night's lowest rate, only when both are known (engine/radar/prices.ts). */
  tonight?: DayRatio;
}

/**
 * One site the sheet's claims rest on. "not_listed" may be said only of a site that was read successfully and did not
 * show this hotel; a site that failed or was skipped in that crawl is "not_read" and the sheet says so.
 */
export interface DaySheetChecked {
  platform: PlatformId;
  label: string;
  /** Kept for older shares: true exactly when `status` is "listed". */
  listed: boolean;
  status?: "listed" | "listed_no_hours" | "not_listed" | "not_read";
  /** YYYY-MM-DD (New York) this site's listing was read. May be older than the sheet's date. */
  readOn?: string;
}

/** A day sheet a signed-in person chose to share. Frozen: the page a hotel was sent never changes under them. */
export interface DaySheetShare {
  token: string;
  hotelId: string;
  createdAt: string;
  sheet: DaySheet;
  sender: SenderProfile;
  note?: string;
}

/**
 * What a hotel sent back from its day sheet: the hours it would consider opening. Created only when the reader presses
 * Send on the public page; opening or reading the page records nothing. Visible to signed-in sessions only.
 */
export interface DaySheetReply {
  id: string;
  hotelId: string;
  hotelName: string;
  /** Hours the reader marked on the blank strip. Never empty. */
  hours: HourMask;
  /** Who is replying, if they chose to say. */
  name?: string;
  message?: string;
  createdAt: string;
}

/**
 * Where Nappr's own supply comes from and how its public price compares with the supplier's own, hotel by hotel.
 * Partner information: served only in private mode, or when the deployment explicitly allows it publicly.
 */
export interface SupplierTraceRow {
  hotelId: string;
  name: string;
  zone: ZoneId;
  supplier: CompetitorId;
  nappr: PricePoint;
  supplierPrice: PricePoint;
  deltaPct: number;
  flag: PriceComparison["flag"];
  /** Other platforms that sell this hotel: it already deals with more than one seller. */
  alsoOn: CompetitorId[];
}

export interface SupplierTrace {
  /** Share of Nappr's New York hotels that arrive through each supplier. */
  share: { supplier: CompetitorId; hotels: number; pct: number }[];
  rows: SupplierTraceRow[];
  /** Hotels with a like-for-like comparison, and those of them where Nappr is above the supplier's own price. */
  comparable: number;
  dearer: number;
}

// ---------------------------------------------------------------------------------------------
// Snapshots, alerts, briefs
// ---------------------------------------------------------------------------------------------

export interface Snapshot {
  /** Local date of the crawl. */
  date: string;
  capturedAt: string;
  runId?: string;
  inventoryMode: DataMode;
  hotels: Hotel[];
  listings: Listing[];
  /**
   * How each source was read in this crawl: the New York date its listings were read (older when reused), whether a
   * read succeeded (`ok`; reused or saved listings count), and how. A day sheet says "not listed" only where `ok`.
   */
  sources?: Partial<Record<PlatformId, { readOn: string; ok: boolean; via?: CaptureMethod }>>;
}

export type AlertType =
  | "new_listing"
  | "delisted"
  | "price_change"
  | "slot_change"
  | "new_direct_seller"
  | "nappr_less_competitive";

export type Severity = "high" | "medium" | "low";

export interface Alert {
  id: string;
  date: string;
  type: AlertType;
  severity: Severity;
  /** One line a person can read on its own. */
  title: string;
  detail?: string;
  hotelId?: string;
  hotelName?: string;
  platform?: PlatformId;
  zone?: ZoneId;
  before?: string;
  after?: string;
  sourceUrl?: string;
}

export interface Brief {
  /** Monday of the week, local date. */
  weekOf: string;
  generatedAt: string;
  headline: string;
  counts: {
    newListings: number;
    delisted: number;
    priceChanges: number;
    slotChanges: number;
    newDirectSellers: number;
    napprLessCompetitive: number;
    leadsA: number;
    leadsB: number;
    gaps: number;
  };
  topLeads: { hotelId: string; name: string; score: number; zone: ZoneId; reason: string }[];
  topAlerts: Alert[];
  /** Short prose summary. */
  summary: string;
  generatedBy: "claude" | "template";
}

// ---------------------------------------------------------------------------------------------
// Runs (what the crawler did, shown on the Runs page)
// ---------------------------------------------------------------------------------------------

export type StringSurface = "fetch" | "search" | "integration" | "browser" | "enrich";

/** One call to String. Shown on the Runs page; never contains the API key or response bodies. */
export interface StringCall {
  id: string;
  at: string;
  surface: StringSurface;
  /** URL, search query, or "site/action" for integrations. */
  target: string;
  ok: boolean;
  httpStatus?: number;
  ms: number;
  cached: boolean;
  /** Sent without a key (String's keyless mode). */
  keyless: boolean;
  credits?: number;
  bytes?: number;
  error?: string;
  /** Browser sessions only. */
  sessionId?: string;
  watchUrl?: string;
  replayUrl?: string;
}

export type StepStatus = "pending" | "running" | "done" | "skipped" | "error";

export type StepSource = PlatformId | "google" | "contacts" | "resolve" | "score" | "radar" | "alerts";

export interface RunStep {
  id: string;
  label: string;
  source: StepSource;
  status: StepStatus;
  startedAt?: string;
  endedAt?: string;
  /** One line about what happened, e.g. "235 hotels across 5 pages". */
  detail?: string;
  skippedReason?: string;
  counts?: Record<string, number>;
  calls: StringCall[];
  /** Live String Browser view while the step is running. */
  watchUrl?: string;
  /** Recording of the browser session after it ended. */
  replayUrl?: string;
  error?: string;
}

export type RunTrigger = "manual" | "daily" | "cli" | "seed";

export interface Run {
  id: string;
  trigger: RunTrigger;
  status: "queued" | "running" | "done" | "error";
  startedAt: string;
  endedAt?: string;
  keyless: boolean;
  steps: RunStep[];
  totals: {
    calls: number;
    cached: number;
    credits: number;
    listings: number;
    hotels: number;
    leads: number;
    alerts: number;
  };
  error?: string;
}
