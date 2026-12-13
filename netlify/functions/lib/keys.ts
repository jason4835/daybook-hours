/** The site-wide Blobs store everything lives in (lib/store.ts; read directly by the day-sheet preview edge function). */
export const STORE_NAME = "daybook";

/**
 * Store keys owned by the API (the engine's own keys are `KEYS` in engine/types.ts). Defined here and nowhere else.
 * Every segment is validated before it reaches a key: share tokens by `SHARE_TOKEN`, hotel ids by `HOTEL_ID`.
 */
export const API_KEYS = {
  /** A frozen `DaySheetShare`, served publicly at /d/<token>. */
  sheet: (token: string) => `sheets/${token}`,
  /** Pointer to the live share of one hotel's day sheet: `SheetLinkRecord`. */
  sheetLink: (hotelId: string) => `sheet-links/${hotelId}`,
  /** Replies sent from a hotel's shared day sheet, newest first, at most MAX_REPLIES: `DaySheetReply[]`. */
  sheetReplies: (hotelId: string) => `sheet-replies/${hotelId}`,
  sheetRepliesPrefix: "sheet-replies/",
  /** Decision-maker lookups run by guests on one UTC day: `{ count }`. */
  enrichUsage: (utcDate: string) => `usage/enrich/${utcDate}`,
  /** Claude calls reserved per UTC day, the last 31 days only: `AiUsage` (lib/ai-budget.ts). */
  aiUsage: "usage/ai",
  /** The key for guests' opaque contact ids when no session secret is set: `{ key }`, made once (lib/data.ts). */
  contactIdKey: "secrets/contact-id-key",
  /** Lucy's conversation in one workspace, as the browser sees it: `LucyConversation`. */
  lucyConversation: (workspace: string) => `lucy/${workspace}/conversation`,
  /** Lucy's server-only state in one workspace (working set, step guard, cursors): `LucyServerState`. Never sent. */
  lucyState: (workspace: string) => `lucy/${workspace}/state`,
  /** Standing instructions of the signed-in workspace, run after each morning's crawl: `LucyRoutine[]`. */
  lucyRoutines: "lucy/routines",
  /** One lead's partnership stage, its log and the stages already queued for Whop, signed-in workspace only: `PipelineRecord` (lib/pipeline.ts). */
  pipeline: (workspace: string, hotelId: string) => `pipeline/${workspace}/${hotelId}`,
  /** Whop outbox, one `WhopDelivery` per (hotel, stage) under its deterministic event id (lib/whop.ts). */
  whopOutbox: (eventId: string) => `whop/outbox/${eventId}`,
  whopOutboxPrefix: "whop/outbox/",
  /** The follow-up sequence after a hotel's day sheet was shared, signed-in workspace only: `FollowUpRecord` (lib/followups.ts). */
  followUp: (hotelId: string) => `followups/${hotelId}`,
  followUpsPrefix: "followups/",
  /**
   * The one real email Daybook sent (or may have sent) to a hotel from a workspace: `EmailSendRecord` (lib/sends.ts).
   * Apart from the draft, so nothing that rewrites a draft can erase it.
   */
  emailSend: (workspace: string, hotelId: string) => `email-sends/${workspace}/${hotelId}`,
} as const;

/** Share tokens as minted (32 characters) and as accepted from a URL. */
export const SHARE_TOKEN = /^[A-Za-z0-9_-]{22,64}$/;
/** Hotel ids are URL-safe slugs. */
export const HOTEL_ID = /^[A-Za-z0-9_-]{1,200}$/;

export interface SheetLinkRecord {
  token: string;
  createdAt: string;
}
