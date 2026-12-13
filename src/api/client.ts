/**
 * The one place the UI talks HTTP. Typed against shared/api.ts.
 */
import type {
  AlertsResponse,
  BriefResponse,
  ClockResponse,
  DaySheetLink,
  DaySheetReplyRequest,
  DaySheetResponse,
  DaySheetShareRequest,
  FollowUpUpdate,
  FollowUpView,
  DraftDoneEvent,
  InventoryStatus,
  LeadDetail,
  LeadsResponse,
  PipelineStageRequest,
  PipelineView,
  OutreachUpdate,
  PublicDaySheet,
  RadarResponse,
  RepliesResponse,
  RunResponse,
  RunsResponse,
  SessionInfo,
  Settings,
  StartRunResponse,
  Summary,
} from "@shared/api";
import type { OutreachDraft, OutreachStatus } from "@shared/types";
import type { LucyResponse, LucyRoutinesResponse, LucyState, LucyStepRequest } from "@shared/lucy";
import { filtersToQuery, type LeadFilters } from "@/lib/filters";
import { SseParser } from "./sse";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
  /** The API is not answering at all (offline, not deployed yet, or the dev server has no functions). */
  get unreachable() {
    return this.status === 0 || this.code === "not_json" || this.status === 502 || this.status === 504;
  }
}

const BASE = "/api";

async function toApiError(res: Response): Promise<ApiError> {
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      if (body?.error) return new ApiError(res.status, body.error.code ?? "error", body.error.message ?? res.statusText);
    } catch {
      /* fall through */
    }
  }
  if (res.status === 404 && !type.includes("json")) {
    return new ApiError(res.status, "not_json", "The Daybook API is not answering on this address yet.");
  }
  return new ApiError(res.status, `http_${res.status}`, defaultMessage(res.status));
}

function defaultMessage(status: number): string {
  if (status === 401 || status === 403) return "Sign in with your email and password to continue.";
  if (status === 429) return "Too many requests in a short time. Wait a moment and try again.";
  if (status >= 500) return "The server hit an error. Try again in a moment.";
  return "The request did not go through.";
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      credentials: "same-origin",
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch (e) {
    // An aborted request (TanStack cancelling a superseded query) is rethrown untouched, never turned into an ApiError.
    if ((e as Error)?.name === "AbortError") throw e;
    throw new ApiError(0, "network", "Can’t reach Daybook. Check your connection and try again.");
  }
  if (!res.ok) {
    const error = await toApiError(res);
    if (error.code === "login_required" && typeof window !== "undefined") window.dispatchEvent(new Event("daybook:login-required"));
    throw error;
  }
  if (res.status === 204) return undefined as T;
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("json")) {
    throw new ApiError(res.status, "not_json", "The Daybook API is not answering on this address yet.");
  }
  return (await res.json()) as T;
}

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });

export const api = {
  session: () => request<SessionInfo>("/session"),
  signIn: (credentials: { email: string; password: string }) => request<SessionInfo>("/session", { method: "POST", ...json(credentials) }),
  signOut: () => request<SessionInfo | undefined>("/session", { method: "DELETE" }),

  summary: () => request<Summary>("/summary"),
  leads: (f: LeadFilters, signal?: AbortSignal) => request<LeadsResponse>(`/leads${filtersToQuery(f)}`, { signal }),
  lead: (id: string) => request<LeadDetail>(`/leads/${encodeURIComponent(id)}`),
  enrich: (id: string) => request<LeadDetail>(`/leads/${encodeURIComponent(id)}/enrich`, { method: "POST" }),
  saveOutreach: (id: string, update: OutreachUpdate) =>
    request<OutreachDraft>(`/leads/${encodeURIComponent(id)}/outreach`, { method: "PUT", ...json(update) }),
  setStage: (id: string, body: PipelineStageRequest) =>
    request<PipelineView>(`/leads/${encodeURIComponent(id)}/pipeline`, { method: "POST", ...json(body) }),

  radar: () => request<RadarResponse>("/radar"),
  /** With `hours` ("18-22"), the answer also carries `brush`: counts for that stretch from the clock's own hotels. */
  clock: (hours?: string) => request<ClockResponse>(hours ? `/clock?hours=${encodeURIComponent(hours)}` : "/clock"),

  sheet: (hotelId: string) => request<DaySheetResponse>(`/sheet/${encodeURIComponent(hotelId)}`),
  shareSheet: (hotelId: string, body: DaySheetShareRequest = {}) =>
    request<DaySheetLink>(`/sheet/${encodeURIComponent(hotelId)}/share`, { method: "POST", ...json(body) }),
  revokeSheet: (hotelId: string) =>
    request<undefined>(`/sheet/${encodeURIComponent(hotelId)}/share`, { method: "DELETE" }),
  updateFollowUp: (hotelId: string, update: FollowUpUpdate) =>
    request<FollowUpView>(`/sheet/${encodeURIComponent(hotelId)}/follow-up`, { method: "PUT", ...json(update) }),
  /** The public page's data. No session: the token is the only thing sent. */
  publicSheet: (token: string) =>
    request<PublicDaySheet>(`/d/${encodeURIComponent(token)}`, { credentials: "omit" }),
  /** The reader of a public day sheet sends the hours they marked. Their own explicit act; no session. */
  replyToSheet: (token: string, body: DaySheetReplyRequest) =>
    request<{ ok: true }>(`/d/${encodeURIComponent(token)}/reply`, { method: "POST", credentials: "omit", ...json(body) }),
  /** Every reply received from hotels. Signed in only. */
  replies: () => request<RepliesResponse>("/replies"),
  alerts: (since?: string) => request<AlertsResponse>(`/alerts${since ? `?since=${encodeURIComponent(since)}` : ""}`),
  brief: () => request<BriefResponse>("/briefs/latest"),

  runs: () => request<RunsResponse>("/runs"),
  run: (id: string) => request<RunResponse>(`/runs/${encodeURIComponent(id)}`),
  startRun: () => request<StartRunResponse>("/runs", { method: "POST" }),

  inventory: () => request<InventoryStatus>("/inventory"),
  uploadInventory: (hotels: File, rates: File) => {
    const form = new FormData();
    form.set("hotels", hotels);
    form.set("rates", rates);
    return request<InventoryStatus>("/inventory", { method: "POST", body: form });
  },

  settings: () => request<Settings>("/settings"),
  saveSettings: (s: Settings) => request<Settings>("/settings", { method: "PUT", ...json(s) }),

  /** Lucy (shared/lucy.ts): the conversation, suggestions, standing instructions and what this session may do. */
  lucy: () => request<LucyState>("/lucy"),
  /** Plans the request; the answer carries the new turn as "working", its steps "pending". */
  askLucy: (message: string) => request<LucyResponse>("/lucy", { method: "POST", ...json({ message }) }),
  /** Runs the next unit of work of a turn (or ends it with `stop: true`). Called again while the turn is "working". */
  lucyStep: (body: LucyStepRequest, signal?: AbortSignal) => request<LucyResponse>("/lucy/step", { method: "POST", signal, ...json(body) }),
  /** Starts a new conversation. */
  resetLucy: () => request<LucyResponse>("/lucy", { method: "DELETE" }),
  removeLucyRoutine: (id: string) => request<LucyRoutinesResponse>(`/lucy/routines/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export function exportCsvUrl(status: OutreachStatus | "all"): string {
  return `${BASE}/export.csv?status=${encodeURIComponent(status)}`;
}

/**
 * POST /api/leads/:id/draft and read the SSE stream.
 * Calls onDelta with each piece of body text, resolves with the saved draft on `done`.
 */
export async function streamDraft(
  id: string,
  opts: { contactId?: string; signal?: AbortSignal; onDelta?: (text: string) => void },
): Promise<OutreachDraft> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/leads/${encodeURIComponent(id)}/draft`, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
      body: JSON.stringify(opts.contactId ? { contactId: opts.contactId } : {}),
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e;
    throw new ApiError(0, "network", "Can’t reach Daybook. Check your connection and try again.");
  }
  if (!res.ok) throw await toApiError(res);

  const type = res.headers.get("content-type") ?? "";
  // Some hosts buffer the stream and return JSON; accept that too.
  if (type.includes("application/json")) {
    const body = (await res.json()) as Partial<DraftDoneEvent> & { error?: { message?: string } };
    if (body.outreach) return body.outreach;
    throw new ApiError(500, "bad_draft", body.error?.message ?? "The draft came back empty.");
  }
  if (!res.body) throw new ApiError(500, "no_stream", "The draft stream did not start.");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let done: OutreachDraft | null = null;

  const handle = (events: ReturnType<SseParser["feed"]>) => {
    for (const ev of events) {
      if (ev.event === "delta") {
        try {
          const d = JSON.parse(ev.data) as { text?: string };
          if (d.text) opts.onDelta?.(d.text);
        } catch {
          /* ignore malformed delta */
        }
      } else if (ev.event === "done") {
        const d = JSON.parse(ev.data) as DraftDoneEvent;
        done = d.outreach;
      } else if (ev.event === "error") {
        let msg = "Writing the draft failed.";
        let code = "draft_error";
        try {
          const d = JSON.parse(ev.data) as { code?: string; message?: string };
          msg = d.message ?? msg;
          code = d.code ?? code;
        } catch {
          /* keep defaults */
        }
        throw new ApiError(500, code, msg);
      }
    }
  };

  for (;;) {
    const { value, done: finished } = await reader.read();
    if (finished) break;
    handle(parser.feed(decoder.decode(value, { stream: true })));
  }
  handle(parser.feed(decoder.decode()));
  handle(parser.end());
  if (!done) throw new ApiError(500, "no_done", "The draft stream ended before the draft was saved.");
  return done;
}
