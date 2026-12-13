/**
 * HTTP API contract between netlify/functions (server) and src/ (client). Types only.
 * Every endpoint lives under /api. JSON in and out. Errors are `ApiError` with a real status code.
 */
import type {
  Alert,
  Brief,
  ClockFinding,
  DataMode,
  DaySheet,
  DaySheetReply,
  HotelHours,
  HourMask,
  Lead,
  MarketClock,
  SupplierTrace,
  OutreachDraft,
  OutreachStatus,
  PlatformId,
  PriceComparison,
  Radar,
  Run,
  Segment,
  SenderProfile,
  SlotComparison,
  Tier,
  ZoneId,
  NapprStatus,
  Snapshot,
} from "./types";
import type { PIPELINE_STAGES } from "./constants";

export interface ApiError {
  error: { code: string; message: string };
}

/** GET /api/session, POST /api/session { passcode }, DELETE /api/session */
export interface SessionInfo {
  /** "nappr" when signed in with the passcode, otherwise a random per-visitor id. */
  workspace: string;
  signedIn: boolean;
  mode: DataMode;
  /** Whether private mode can be unlocked on this deployment (a passcode is configured, or local dev). */
  privateAvailable: boolean;
  /** DAYBOOK_REQUIRE_LOGIN=1: the workspace needs sign-in. False: a visitor who is not signed in uses it as a guest. */
  loginRequired: boolean;
  /** Server has a String API key (stealth browser and integrations available). */
  stringKey: boolean;
  /** Server can reach Claude (outreach drafts are model written, otherwise template). */
  llm: boolean;
  /** Approving a draft can send a real email in this session: live sending is configured and the session is signed in. */
  emailSends: boolean;
  /**
   * Forward partnership stage changes in this session are reported to Whop: Whop is configured and the session is
   * signed in. Always sent by the server; optional only so older fixtures still type.
   */
  whop?: boolean;
  /**
   * Whether this response may name the aggregator a Nappr hotel arrives through and show the supplier trace. True in
   * private mode, or when the deployment sets DAYBOOK_PUBLIC_SUPPLIERS=1 (the client has approved it for the public demo).
   */
  showSuppliers?: boolean;
  /**
   * An email-finder provider is configured, so a signed-in lookup also asks it for business emails. False: lookups
   * find people but never their addresses. Says only whether the feature is set up. Optional for older fixtures.
   */
  emailFinder?: boolean;
}

export interface Freshness {
  snapshotDate: string;
  capturedAt: string;
  /** "seed" = bundled public dataset; "live" = produced by a crawl on this deployment. */
  source: "seed" | "live";
  /**
   * Per source: the day its listings were read, whether that read succeeded, and how ("saved" = a saved public page,
   * not a live browser run). The About screen's sources table and any "read on" date come from here, never from a
   * constant.
   */
  sources?: Snapshot["sources"];
  /**
   * Google Hotels rows in this dataset: how many hotels carry one and the New York date of the latest. Absent when
   * the dataset has none, so About never says Google was read when it was not, nor that it was not when it was.
   */
  google?: { hotels: number; readOn: string };
}

export interface Kpi {
  key: "net_new" | "convert_direct" | "priority_gaps" | "awaiting_approval" | "approved" | "nappr_higher";
  label: string;
  value: number;
  hint?: string;
  /** In-app link that shows the rows behind the number. */
  href?: string;
}

/** Light row for lists. Everything the Leads list and mini day strip need, nothing more. */
export interface LeadRow {
  id: string;
  rank: number;
  name: string;
  zone: ZoneId;
  zoneLabel: string;
  neighborhood?: string;
  address?: string;
  stars?: number;
  rating?: number;
  reviewCount?: number;
  brandName?: string;
  independent: boolean;
  napprStatus: NapprStatus;
  napprVia?: PlatformId;
  /** Platforms the hotel is listed on, in canonical order. */
  platforms: PlatformId[];
  sellsDirect: boolean;
  score: number;
  evidence: number;
  location: number;
  relationship: number;
  tier: Tier;
  segment: Segment;
  deprioritized: boolean;
  fromPrice?: number;
  /** Slots for the mini day strip: one per platform (the widest window), "HH:MM". */
  slots: { platform: PlatformId; start: string; end: string }[];
  contactName?: string;
  contactTitle?: string;
  hasEmail: boolean;
  hasLinkedin: boolean;
  outreachStatus: OutreachStatus | "none";
  lat?: number;
  lng?: number;
  /** Hours this hotel is for sale on the market and on Nappr. `market & ~nappr` is what it would add. */
  hours?: HotelHours;
  /** Hours the hotel said it would open, from its latest day-sheet reply. Signed-in sessions only. */
  repliedHours?: HourMask;
  /** A follow-up note written after the day sheet was shared and waiting for approval. Signed-in sessions only. */
  followUpDraft?: FollowUpKind;
}

/** GET /api/summary */
export interface Summary {
  session: SessionInfo;
  freshness: Freshness;
  /** One sentence that says what matters today. */
  headline: string;
  kpis: Kpi[];
  alerts: Alert[];
  topLeads: LeadRow[];
  /** Drafts waiting for a human decision. */
  awaitingApproval: LeadRow[];
  /** How many drafts this workspace has approved. Shown with the drafts, not as a headline number. */
  approvedCount?: number;
  lastRun: RunSummary | null;
  /** Next scheduled crawl, ISO UTC. Nothing runs then while `dailyPaused`. */
  nextRunAt: string;
  /** The scheduled daily crawl is paused (DAYBOOK_DAILY_CRAWL=0): say so instead of when the next crawl runs. */
  dailyPaused: boolean;
}

/**
 * GET /api/leads?zone=&segment=&tier=&status=&q=&hours=
 * `hours` is "FROM-TO" in whole local hours, e.g. "18-22": only hotels the market sells during at least one hour of
 * that stretch that Nappr does not sell (the hotels that would fill it). Bad values are a 400.
 */
export interface LeadsResponse {
  leads: LeadRow[];
  total: number;
  /** Counts over the unfiltered set, for filter badges. */
  facets: {
    zone: Partial<Record<ZoneId, number>>;
    segment: Partial<Record<Segment, number>>;
    tier: Partial<Record<Tier, number>>;
    status: Partial<Record<OutreachStatus | "none", number>>;
  };
  freshness: Freshness;
}

/** GET /api/leads/:id and POST /api/leads/:id/enrich */
export interface LeadDetail {
  lead: Lead;
  outreach: OutreachDraft | null;
  /** Nappr vs competitor prices for this hotel, when Nappr has it. */
  prices: PriceComparison[];
  slots: SlotComparison | null;
  /** True when contacts were looked up at least once (so "none found" is a real result). */
  contactsSearched: boolean;
  /**
   * The partnership stage and its log. Signed-in members only: a guest's detail never has it, and it is left out (not
   * an error) when it cannot be read.
   */
  pipeline?: PipelineView;
}

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** Whop's copy of a forward stage change, when Whop reporting is on: queued (or retrying), delivered, or given up. */
export type WhopDeliveryState = "queued" | "delivered" | "failed";

/** One entry of a lead's partnership log. */
export interface PipelineEvent {
  /** Random; for list keys only. */
  id: string;
  from: PipelineStage | null;
  to: PipelineStage;
  at: string;
  /** A signed-in member's own change, or "contacted" set when an approved email was sent. */
  by: "member" | "email_sent";
  /** Only when Whop reporting is on and this change was reported (the first forward move to that stage). */
  whop?: WhopDeliveryState;
}

/** GET /api/leads/:id `pipeline`, and POST /api/leads/:id/pipeline. Signed-in members only. */
export interface PipelineView {
  /** null: never put in the pipeline. */
  stage: PipelineStage | null;
  /** Newest first, at most the last 50. */
  events: PipelineEvent[];
}

/** POST /api/leads/:id/pipeline -> PipelineView. 401 for guests, 409 stale_stage, 409 no_change, 422 confirmation_required. */
export interface PipelineStageRequest {
  stage: PipelineStage;
  /** The stage the person was looking at. */
  expectedStage: PipelineStage | null;
  /** Required for stages past "contacted". */
  confirmed?: boolean;
}

/** PUT /api/leads/:id/outreach */
export interface OutreachUpdate {
  subject?: string;
  body?: string;
  linkedinNote?: string;
  status?: OutreachStatus;
  contactId?: string;
  /**
   * Required for an approval that would send a real email (live sending, signed in, a sendable address). Without it
   * the server answers 409 `confirm_send`, changes nothing, and says who the email would go to.
   */
  confirmSend?: boolean;
  /**
   * With an approval: the contact the person saw on the To line (null when none was shown). If the draft is now
   * addressed to someone else (another tab changed it), the server answers 409 `contact_changed` and changes nothing.
   */
  expectedContactId?: string | null;
  /**
   * After a send whose outcome is unknown (delivery status "unknown"), a signed-in person who checked Resend records
   * what happened: "sent" marks it sent; "not_sent" clears the hold so it can be approved and sent again.
   */
  sendOutcome?: "sent" | "not_sent";
}

/**
 * POST /api/leads/:id/draft  body: { contactId?: string }
 * Server-Sent Events. Events:
 *   event: delta  data: {"text":"..."}          (body text as it is written; may be absent for template drafts)
 *   event: done   data: {"outreach": OutreachDraft}
 *   event: error  data: {"code":"...","message":"..."}
 */
export interface DraftDoneEvent {
  outreach: OutreachDraft;
}

/** GET /api/radar */
export interface RadarResponse {
  radar: Radar;
  freshness: Freshness;
  /** Hotels for the map: every hotel in the snapshot with coordinates. */
  map: MapHotel[];
  /** Present only when `session.showSuppliers` is true. */
  supplierTrace?: SupplierTrace;
}

/** GET /api/clock */
export interface ClockResponse {
  clock: ClockWithCounts;
  freshness: Freshness;
  /**
   * Distinct hotels over a stretch, counted from the same hotels as the clock's cells, so a brushed sentence can
   * never disagree with a finding for the same hours. The stretch is `?hours=FROM-TO` when the request carries it
   * (same rules as /api/leads; a bad value is a 400 `bad_hours`), otherwise the first finding's hours; absent when
   * there is neither. Check `fromHour`/`toHour` before using the counts for a stretch.
   */
  brush?: ClockBrush;
}

/** The clock as /api/clock sends it: the engine's clock, each finding with the count behind its link to Leads. */
export interface ClockWithCounts extends MarketClock {
  findings: CountedClockFinding[];
}

export interface CountedClockFinding extends ClockFinding {
  /**
   * Leads that would fill the finding's stretch, in its zone when the finding is for one zone: counted by the same
   * function as `brush.wouldFill`, over the leads, so it equals the rows /api/leads returns for `?hours=FROM-TO` (and
   * `&zone=`). It can be lower than `brush.wouldFill`, which also counts hotels Nappr already sells direct.
   */
  wouldFill: number;
  /**
   * Citywide findings only: the fewest zones (at most 3, largest first) that hold more than half of `wouldFill`, counted
   * the same way per zone. Absent for a zone's finding, and when no 3 zones hold most of them (the hotels are spread out).
   */
  mostlyIn?: { zone: ZoneId; label: string; hotels: number }[];
}

export interface ClockBrush {
  fromHour: number;
  toHour: number;
  /** Hotels that sell a day room somewhere in at least one hour of the stretch. */
  market: number;
  /** Of those, hotels Nappr sells in at least one hour of the stretch. */
  nappr: number;
  /** Hotels that sell an hour of the stretch somewhere that Nappr does not: the ones that would fill it. */
  wouldFill: number;
}

/** GET /api/sheet/:hotelId. Anyone may preview a hotel's day sheet inside the app. */
export interface DaySheetResponse {
  sheet: DaySheet;
  /** The live share link for this hotel, when a signed-in person has made one. */
  share: DaySheetLink | null;
  /** Sharing makes a public page in Nappr's name, so it needs the passcode. */
  canShare: boolean;
  /** What the hotel sent back from the public page, newest first. Always empty for sessions that are not signed in. */
  replies?: DaySheetReply[];
  /** The follow-up sequence that started when the sheet was shared. Signed-in sessions only; absent when there is none. */
  followUp?: FollowUpView;
}

/** The two notes a shared day sheet can be followed by: a reminder, then a last note. */
export type FollowUpKind = "nudge" | "final";

/**
 * Where one follow-up stands. waiting: its time has not come. draft: written, in the approval queue. approved: a person
 * approved it and sends it from their own mail. sent: a person marked it sent. skipped: a person decided against it.
 * cancelled: the sequence stopped first (a reply, a withdrawn link, a later stage).
 */
export type FollowUpState = "waiting" | "draft" | "approved" | "sent" | "skipped" | "cancelled";

export interface FollowUpStep {
  kind: FollowUpKind;
  state: FollowUpState;
  /** When it is written into the approval queue. Absent for the last note until the reminder is sent. */
  dueAt?: string;
  subject?: string;
  body?: string;
  draftedAt?: string;
  approvedAt?: string;
  sentAt?: string;
  /** When it was skipped or cancelled. */
  endedAt?: string;
}

/**
 * The follow-ups after a day sheet was shared (signed-in workspace only). Daybook writes each note into the approval
 * queue when its wait is over and never sends one: a person approves it and sends it from their own mail.
 */
export interface FollowUpView {
  hotelId: string;
  hotelName: string;
  /** When the sheet was shared: the sequence starts there. */
  startedAt: string;
  status: "active" | "done" | "stopped";
  /**
   * What ended it: the hotel replied (endedAt is the reply's time), the link was withdrawn or replaced by a new one, the
   * lead moved past Contacted (`endedStage`), a person skipped a note, or the last note was sent.
   */
  endedBy?: "reply" | "link_withdrawn" | "link_replaced" | "stage" | "skipped" | "last_sent";
  endedStage?: PipelineStage;
  endedAt?: string;
  steps: FollowUpStep[];
  /** Waits are minutes instead of days (DAYBOOK_FOLLOWUP_DEMO=1), so a demo can show a whole sequence. */
  demo: boolean;
}

/** PUT /api/sheet/:hotelId/follow-up (signed in). Approving never sends: the person sends from their own mail. */
export interface FollowUpUpdate {
  kind: FollowUpKind;
  status?: "draft" | "approved" | "sent" | "skipped";
  subject?: string;
  body?: string;
}

/**
 * POST /api/d/:token/reply -> 201 { ok: true }. Public, no session, rate limited. The reader of a day sheet sends the
 * hours they marked ("Which hours would you open?"). `hours` must have at least one shown hour; `name` at most 80
 * characters, `message` at most 500. Stored with the sheet's hotel; at most 20 replies are kept per hotel.
 */
export interface DaySheetReplyRequest {
  hours: HourMask;
  name?: string;
  message?: string;
}

/** GET /api/replies. Signed in only (401 otherwise): every reply received, newest first. */
export interface RepliesResponse {
  replies: DaySheetReply[];
}

export interface DaySheetLink {
  token: string;
  /** Absolute URL of the public page: <origin>/d/<token>. */
  url: string;
  createdAt: string;
}

/**
 * POST /api/sheet/:hotelId/share  body: { note?: string }  -> DaySheetLink. Signed in only (401 otherwise).
 * DELETE /api/sheet/:hotelId/share revokes the link (204). The app never sends the link to anyone.
 */
export interface DaySheetShareRequest {
  note?: string;
}

/** GET /api/d/:token. Public, no session. 404 when the token is unknown or revoked. */
export interface PublicDaySheet {
  sheet: DaySheet;
  sender: Pick<SenderProfile, "name" | "title" | "company" | "email">;
  note?: string;
  createdAt: string;
}

export interface MapHotel {
  id: string;
  name: string;
  lat: number;
  lng: number;
  zone: ZoneId;
  napprStatus: NapprStatus;
  platforms: PlatformId[];
  score?: number;
  fromPrice?: number;
  hours?: HotelHours;
}

/** GET /api/alerts?since=YYYY-MM-DD */
export interface AlertsResponse {
  alerts: Alert[];
}

/** GET /api/briefs/latest */
export interface BriefResponse {
  brief: Brief | null;
}

export interface RunSummary {
  id: string;
  trigger: Run["trigger"];
  status: Run["status"];
  startedAt: string;
  endedAt?: string;
  keyless: boolean;
  totals: Run["totals"];
  /** Steps as (source, status) pairs for a compact timeline. */
  steps: { id: string; label: string; source: string; status: string }[];
}

/** GET /api/runs */
export interface RunsResponse {
  runs: RunSummary[];
  /** `dailyPaused`: the scheduled daily crawl is paused (DAYBOOK_DAILY_CRAWL=0), so `nextDailyAt` will not run. */
  schedule: { daily: string; weekly: string; nextDailyAt: string; nextWeeklyAt: string; dailyPaused: boolean };
  canRun: boolean;
  /** What the build of the deploy serving this request checked, or null when there is no record (local dev). */
  deploy: DeployStatus | null;
  /** Follow-up sequences, signed-in sessions only (they name hotels in partner conversations). */
  followUps?: FollowUpsSummary;
}

/** The follow-up sequences on Runs: counts by where they stand, and the next note due. */
export interface FollowUpsSummary {
  /** Sequences still running. */
  active: number;
  /** Notes written and waiting in the approval queue. */
  drafts: number;
  /** Sequences stopped by a reply, a withdrawn link or a later stage. */
  stopped: number;
  /** Sequences finished: the last note was sent or a person skipped one. */
  done: number;
  next?: { hotelId: string; hotelName: string; kind: FollowUpKind; at: string };
  /** How the waits are kept: "Checked every hour by a scheduled function". */
  timer: string;
  demo: boolean;
}

/** One check the build ran against the dataset it ships. */
export interface DeployCheck {
  id: "dataset" | "sources" | "guest_privacy" | "no_commission";
  ok: boolean;
  /** What was checked and found, with counts: "16 people at 12 hotels checked across 291 guest responses". */
  detail: string;
}

/**
 * Written by the build (plugins/deploy-check) into this deploy's own Blobs store, so every deploy, preview or rollback
 * reports its own checks. A build whose checks fail is never published, so a served record always passed.
 */
export interface DeployStatus {
  checkedAt: string;
  /** Netlify's build environment: CONTEXT, BRANCH, COMMIT_REF, DEPLOY_ID. Absent outside a Netlify build. */
  deploy: { context?: string; branch?: string; commit?: string; id?: string };
  /** The bundled dataset (seed/seed.json) the deploy serves until its first crawl. */
  dataset: {
    snapshotDate: string;
    capturedAt: string;
    hotels: number;
    leads: number;
    /** Decision-makers in the dataset, and the hotels they work at. */
    people: number;
    peopleHotels: number;
    /** How the dataset was made: the run that produced it. */
    trigger?: Run["trigger"];
    keyless?: boolean;
    sources: { platform: PlatformId; ok: boolean; readOn: string; via?: string }[];
  };
  checks: DeployCheck[];
  ok: boolean;
}

/** GET /api/runs/:id */
export interface RunResponse {
  run: Run;
}

/** POST /api/runs -> 202 */
export interface StartRunResponse {
  runId: string;
}

/** GET /api/inventory, POST /api/inventory (multipart: hotels, rates) */
export interface InventoryStatus {
  mode: DataMode;
  hotels: number;
  offers: number;
  dateRange?: { from: string; to: string };
  capturedAt?: string;
  /** Where demo inventory came from, e.g. "Nappr public listing, read with String Browser". */
  sourceLabel: string;
  /** Only for signed-in sessions after an upload: first rows for the preview table. */
  preview?: { name: string; city?: string; source: string; offers: number; minPrice?: number }[];
}

/** GET/PUT /api/settings */
export interface Settings {
  sender: SenderProfile;
}
