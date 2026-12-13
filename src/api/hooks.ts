import { keepPreviousData, queryOptions, useMutation, useQuery, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import type { DaySheetReplyRequest, FollowUpUpdate, LeadDetail, LeadsResponse, OutreachUpdate, PipelineStageRequest, RunResponse, RunsResponse, Settings, Summary } from "@shared/api";
import type { OutreachDraft } from "@shared/types";
import type { LucyConversation, LucyResponse, LucyResult, LucyState } from "@shared/lucy";
import type { LeadFilters } from "@/lib/filters";
import { api, ApiError } from "./client";

export const keys = {
  session: ["session"] as const,
  summary: ["summary"] as const,
  leadsAll: ["leads"] as const,
  leads: (f: LeadFilters) => ["leads", f] as const,
  lead: (id: string) => ["lead", id] as const,
  radar: ["radar"] as const,
  clock: ["clock"] as const,
  sheet: (hotelId: string) => ["sheet", hotelId] as const,
  publicSheet: (token: string) => ["public-sheet", token] as const,
  replies: ["replies"] as const,
  alerts: (since?: string) => ["alerts", since ?? ""] as const,
  brief: ["brief"] as const,
  runs: ["runs"] as const,
  run: (id: string) => ["run", id] as const,
  inventory: ["inventory"] as const,
  settings: ["settings"] as const,
  lucy: ["lucy"] as const,
};

/** Don't hammer a backend that is not there; do retry transient errors once. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError) {
    if (error.unreachable) return false;
    if (error.status >= 400 && error.status < 500) return false;
  }
  return failureCount < 1;
}

/** Crawled data (radar, clock, inventory) changes once per crawl, not per tab focus. */
const CRAWL_STALE = 5 * 60_000;

/**
 * One definition per query (key, function, stale time), used by its hook and by every prefetch, so a prefetch never
 * treats as stale what the screen treats as fresh. The leads list carries each lead's outreach status and replied
 * hours, and a day sheet its hotel's reply and share link: both change between crawls, so they keep short stale times.
 */
export const leadsQuery = (f: LeadFilters) =>
  queryOptions({
    queryKey: keys.leads(f),
    // TanStack aborts the request when the filters change before it answers; `request` rethrows the AbortError as is,
    // and the query goes back to its previous state rather than to an error (no error state, no toast).
    queryFn: ({ signal }) => api.leads(f, signal),
    staleTime: 30_000,
  });
export const leadQuery = (id: string) => queryOptions({ queryKey: keys.lead(id), queryFn: () => api.lead(id), staleTime: 30_000 });
export const radarQuery = () => queryOptions({ queryKey: keys.radar, queryFn: api.radar, staleTime: CRAWL_STALE });
export const clockQuery = (hours?: string) =>
  queryOptions({
    queryKey: hours ? ([...keys.clock, hours] as const) : keys.clock,
    queryFn: () => api.clock(hours),
    staleTime: CRAWL_STALE,
  });
export const sheetQuery = (hotelId: string) => queryOptions({ queryKey: keys.sheet(hotelId), queryFn: () => api.sheet(hotelId), staleTime: 60_000 });
/** The frozen sheet behind a public link. It never changes, so it is never refetched. */
export const publicSheetQuery = (token: string) =>
  queryOptions({ queryKey: keys.publicSheet(token), queryFn: () => api.publicSheet(token), staleTime: Number.POSITIVE_INFINITY });

export const useSession = () => useQuery({ queryKey: keys.session, queryFn: api.session, staleTime: 60_000 });
export const useSummary = () => useQuery({ queryKey: keys.summary, queryFn: api.summary, staleTime: 30_000 });

export const useLeads = (f: LeadFilters) => useQuery({ ...leadsQuery(f), placeholderData: keepPreviousData });

export const useLead = (id: string | undefined) => useQuery({ ...leadQuery(id ?? ""), enabled: !!id });

export const useRadar = () => useQuery(radarQuery());
/**
 * The market clock. Pass the brushed stretch as "FROM-TO" (see `hoursParam` in shared/hours.ts) to also get
 * `data.brush`; the previous answer stays on screen while a new stretch loads, so the clock never flashes.
 */
export const useClock = (hours?: string) => useQuery({ ...clockQuery(hours), placeholderData: (previous) => previous });

/** A hotel's day sheet as the app previews it, with its share link when one exists. */
export const useDaySheet = (hotelId: string | undefined) => useQuery({ ...sheetQuery(hotelId ?? ""), enabled: !!hotelId });

/**
 * Warm the cache for a lead the user is likely to open next (the next row, or a row under the pointer or focus):
 * its detail only, not its day sheet (each prefetch is a metered function call). Fresh entries are not fetched again.
 */
export function prefetchLead(qc: QueryClient, id: string) {
  void qc.prefetchQuery(leadQuery(id));
}

/** Make the public link (signed in only). The app never sends it anywhere: a person copies it. */
export function useShareSheet(hotelId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (note?: string) => api.shareSheet(hotelId, note ? { note } : {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.sheet(hotelId) }),
  });
}
/**
 * A decision on a follow-up note (approve, skip, mark sent). Nothing is sent by it. The sheet, Today and the lists all
 * show whether a note waits, so all three are refreshed.
 */
export function useUpdateFollowUp(hotelId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (update: FollowUpUpdate) => api.updateFollowUp(hotelId, update),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.sheet(hotelId) });
      void qc.invalidateQueries({ queryKey: keys.summary });
      void qc.invalidateQueries({ queryKey: keys.leadsAll });
      void qc.invalidateQueries({ queryKey: keys.runs });
    },
  });
}
export function useRevokeSheet(hotelId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.revokeSheet(hotelId),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.sheet(hotelId) }),
  });
}

export const usePublicSheet = (token: string | undefined) =>
  useQuery({ ...publicSheetQuery(token ?? ""), enabled: !!token, refetchOnWindowFocus: false });

/** Send the marked hours from a public day sheet. Used only on the public page. */
export function useReplyToSheet(token: string) {
  return useMutation({ mutationFn: (body: DaySheetReplyRequest) => api.replyToSheet(token, body) });
}

/** Replies from hotels, newest first. Only signed-in sessions may ask (pass `enabled: session.signedIn`). */
export const useReplies = (enabled: boolean) =>
  useQuery({ queryKey: keys.replies, queryFn: api.replies, enabled, staleTime: 30_000 });

export const useAlerts = (since?: string) => useQuery({ queryKey: keys.alerts(since), queryFn: () => api.alerts(since) });
export const useBrief = (enabled = true) => useQuery({ queryKey: keys.brief, queryFn: api.brief, enabled, staleTime: 60_000 });

const ACTIVE = new Set(["queued", "running"]);
/**
 * How a crawl ends. A run that ends in "error" may already have written part of its data, and its status cannot say
 * whether it did, so it is treated like "done".
 */
const ENDED = new Set(["done", "error"]);

/** A crawl just finished: the data it wrote replaces what is on screen (lists, details, sheets), without waiting for the long stale time. */
function invalidateCrawlData(qc: QueryClient) {
  // A refetch already running is kept rather than cancelled and restarted.
  const keep = { cancelRefetch: false };
  void qc.invalidateQueries({ queryKey: keys.leadsAll }, keep);
  void qc.invalidateQueries({ queryKey: ["lead"] }, keep);
  void qc.invalidateQueries({ queryKey: ["sheet"] }, keep);
  void qc.invalidateQueries({ queryKey: keys.radar }, keep);
  void qc.invalidateQueries({ queryKey: keys.clock }, keep);
  void qc.invalidateQueries({ queryKey: keys.summary }, keep);
}

/** Runs whose end has already been acted on, per client: `useRuns` and `useRun` both see the same end. */
const endsSeen = new WeakMap<QueryClient, Set<string>>();

/**
 * Called with each run's status before and after a poll. Invalidates the crawl's data once when at least one run went
 * from queued or running to an end, and never again for the same run, whichever hook sees it first.
 */
export function noteRunEnds(qc: QueryClient, runs: { id: string; before: string | undefined; after: string }[]) {
  let seen = endsSeen.get(qc);
  if (!seen) endsSeen.set(qc, (seen = new Set()));
  let ended = false;
  for (const r of runs) {
    if (r.before && ACTIVE.has(r.before) && ENDED.has(r.after) && !seen.has(r.id)) {
      seen.add(r.id);
      ended = true;
    }
  }
  if (ended) invalidateCrawlData(qc);
}

export function useRuns() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.runs,
    queryFn: async () => {
      const before = new Map(qc.getQueryData<RunsResponse>(keys.runs)?.runs.map((r) => [r.id, r.status]));
      const next = await api.runs();
      noteRunEnds(qc, next.runs.map((r) => ({ id: r.id, before: before.get(r.id), after: r.status })));
      return next;
    },
    refetchInterval: (q) => (q.state.data?.runs.some((r) => ACTIVE.has(r.status)) ? 4000 : false),
  });
}

export function useRun(id: string | undefined) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.run(id ?? ""),
    queryFn: async () => {
      const before = qc.getQueryData<RunResponse>(keys.run(id!))?.run.status;
      const next = await api.run(id!);
      noteRunEnds(qc, [{ id: next.run.id, before, after: next.run.status }]);
      return next;
    },
    enabled: !!id,
    refetchInterval: (q) => (q.state.data && ACTIVE.has(q.state.data.run.status) ? 2000 : false),
  });
}

export function useStartRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.startRun,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.runs });
      qc.invalidateQueries({ queryKey: keys.summary });
    },
  });
}

export const useInventory = (enabled = true) => useQuery({ queryKey: keys.inventory, queryFn: api.inventory, enabled, staleTime: CRAWL_STALE });
export function useUploadInventory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (f: { hotels: File; rates: File }) => api.uploadInventory(f.hotels, f.rates),
    onSuccess: (data) => {
      qc.setQueryData(keys.inventory, data);
      qc.invalidateQueries({ queryKey: keys.session });
      qc.invalidateQueries({ queryKey: keys.summary });
      qc.invalidateQueries({ queryKey: keys.radar });
      qc.invalidateQueries({ queryKey: keys.clock });
      qc.invalidateQueries({ queryKey: keys.leadsAll });
    },
  });
}

export const useSettings = (enabled = true) => useQuery({ queryKey: keys.settings, queryFn: api.settings, enabled });
export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: Settings) => api.saveSettings(s),
    onSuccess: (data) => qc.setQueryData(keys.settings, data),
  });
}

/**
 * After signing in or out, nothing read under the other session may stay: not the private leads, details and day
 * sheets (hotel replies, share links), and not guest data a signed-in user would otherwise see until a refetch lands.
 * Queries no screen observes are removed. Observed ones are reset rather than removed: a removed query's observer
 * keeps showing its data until its component happens to re-render, while a reset clears it at once and refetches it
 * under the new session. Settled mutations go too (their variables hold outreach text and the passcode). The session
 * query itself is kept; the caller sets or refetches it.
 */
export function dropSessionData(qc: QueryClient) {
  bumpSession(qc);
  const other = (q: Query) => q.queryKey[0] !== keys.session[0];
  qc.removeQueries({ predicate: (q) => other(q) && q.getObserversCount() === 0 });
  void qc.resetQueries({ predicate: other });
  const mutations = qc.getMutationCache();
  // The sign-in or sign-out that called this is still pending here, as is any save in flight.
  for (const m of mutations.getAll()) if (m.state.status !== "pending") mutations.remove(m);
}

export function useSignIn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (credentials: { email: string; password: string }) => api.signIn(credentials),
    onSuccess: (s) => {
      qc.setQueryData(keys.session, s);
      dropSessionData(qc);
    },
  });
}
export function useSignOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.signOut,
    onSuccess: (session) => {
      qc.setQueryData(keys.session, session ?? { signedIn: false });
      dropSessionData(qc);
      void qc.invalidateQueries({ queryKey: keys.session });
    },
  });
}

/** Move a lead to a partnership stage (signed in only). The answer replaces the lead's pipeline in place. */
export function useSetStage(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PipelineStageRequest) => api.setStage(id, body),
    onSuccess: (pipeline) => {
      qc.setQueryData<LeadDetail>(keys.lead(id), (d) => (d ? { ...d, pipeline } : d));
    },
  });
}

export function useEnrich(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.enrich(id),
    onSuccess: (detail) => {
      qc.setQueryData(keys.lead(id), detail);
      qc.invalidateQueries({ queryKey: keys.leadsAll });
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Outreach: optimistic with rollback
// ---------------------------------------------------------------------------------------------

type Snapshot = { detail: LeadDetail | undefined; lists: [readonly unknown[], LeadsResponse | undefined][]; summary: Summary | undefined };

function snapshot(qc: QueryClient, id: string): Snapshot {
  return {
    detail: qc.getQueryData<LeadDetail>(keys.lead(id)),
    lists: qc.getQueriesData<LeadsResponse>({ queryKey: keys.leadsAll }),
    summary: qc.getQueryData<Summary>(keys.summary),
  };
}

function restore(qc: QueryClient, id: string, s: Snapshot) {
  qc.setQueryData(keys.lead(id), s.detail);
  for (const [k, v] of s.lists) qc.setQueryData(k, v);
  qc.setQueryData(keys.summary, s.summary);
}

export function applyOutreachLocally(qc: QueryClient, id: string, patch: Partial<OutreachDraft>) {
  qc.setQueryData<LeadDetail>(keys.lead(id), (d) =>
    d && d.outreach ? { ...d, outreach: { ...d.outreach, ...patch } } : d,
  );
  if (patch.status) {
    const status = patch.status;
    qc.setQueriesData<LeadsResponse>({ queryKey: keys.leadsAll }, (r) =>
      r ? { ...r, leads: r.leads.map((l) => (l.id === id ? { ...l, outreachStatus: status } : l)) } : r,
    );
  }
}

export function useSaveOutreach(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["outreach", id],
    // One at a time per lead: an autosave still in flight must land before an approval, or the email could be built
    // from older text and the late save would then withdraw the approval.
    scope: { id: `outreach:${id}` },
    mutationFn: (u: OutreachUpdate) => api.saveOutreach(id, u),
    onMutate: async (u) => {
      await qc.cancelQueries({ queryKey: keys.lead(id) });
      const snap = snapshot(qc, id);
      const now = new Date().toISOString();
      const patch: Partial<OutreachDraft> = {};
      if (u.subject !== undefined) patch.subject = u.subject;
      if (u.body !== undefined) patch.body = u.body;
      if (u.linkedinNote !== undefined) patch.linkedinNote = u.linkedinNote;
      if (u.subject !== undefined || u.body !== undefined || u.linkedinNote !== undefined) patch.editedAt = now;
      if (u.status) {
        patch.status = u.status;
        if (u.status === "approved") patch.approvedAt = now;
        if (u.status === "sent") patch.sentAt = now;
      }
      applyOutreachLocally(qc, id, patch);
      return snap;
    },
    onError: (_e, _u, snap) => {
      if (snap) restore(qc, id, snap);
    },
    onSuccess: (draft) => {
      if (draft && typeof draft === "object" && "status" in draft) {
        qc.setQueryData<LeadDetail>(keys.lead(id), (d) => (d ? { ...d, outreach: draft } : d));
        // A sent email moves a member's lead to "contacted" on the server: fetch the pipeline again, or the next stage
        // change would be made against the old stage and refused as stale.
        if (draft.status === "sent") void qc.invalidateQueries({ queryKey: keys.lead(id) });
      }
    },
    onSettled: (_d, _e, u) => {
      if (u.status || u.sendOutcome) {
        qc.invalidateQueries({ queryKey: keys.leadsAll });
        qc.invalidateQueries({ queryKey: keys.summary });
      }
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Lucy (shared/lucy.ts). The screen drives the run loop itself (src/components/lucy/useLucyRun.ts); these are the
// query, the one-shot mutations, and what a finished step means for the other screens' data.
// ---------------------------------------------------------------------------------------------

export const lucyQuery = () => queryOptions({ queryKey: keys.lucy, queryFn: api.lucy, staleTime: 30_000 });
/** Not refetched on focus: a refetch landing mid-run would replace the conversation the run loop is writing. */
export const useLucy = () => useQuery({ ...lucyQuery(), refetchOnWindowFocus: false });

/** Results whose step wrote to the workspace (drafts, contacts, a standing instruction). */
const LUCY_WRITES = new Set<LucyResult["kind"]>(["drafts", "contacts", "routine"]);

/** Ids ("turn:step") of steps that wrote and whose end has already been acted on, per client. */
const lucyWritesSeen = new WeakMap<QueryClient, Set<string>>();

/**
 * The steps that ended in `after` with a result that wrote to the workspace, and had not ended in `before`. Pure, for
 * tests; `noteLucySteps` is what the screen calls.
 */
export function lucyWrites(before: LucyConversation | null | undefined, after: LucyConversation | null | undefined): string[] {
  if (!after) return [];
  const prior = new Map<string, string>();
  for (const t of before?.turns ?? []) for (const s of t.steps) prior.set(`${t.id}:${s.step.id}`, s.status);
  const out: string[] = [];
  for (const t of after.turns) {
    for (const s of t.steps) {
      const id = `${t.id}:${s.step.id}`;
      if (s.status === "done" && s.result && LUCY_WRITES.has(s.result.kind) && prior.get(id) !== "done") out.push(id);
    }
  }
  return out;
}

/** Drafts or contacts changed: the leads lists, the lead details and Today's summary (drafts awaiting approval) refetch. */
export function invalidateOutreachData(qc: QueryClient) {
  const keep = { cancelRefetch: false };
  void qc.invalidateQueries({ queryKey: keys.leadsAll }, keep);
  void qc.invalidateQueries({ queryKey: ["lead"] }, keep);
  void qc.invalidateQueries({ queryKey: keys.summary }, keep);
}

/**
 * Called with the conversation before and after each Lucy answer, like `noteRunEnds` for crawls: when a step that
 * writes (drafts, contacts, a routine) has just finished, the data other screens show is invalidated, once per step.
 */
export function noteLucySteps(qc: QueryClient, before: LucyConversation | null | undefined, after: LucyConversation | null | undefined) {
  let seen = lucyWritesSeen.get(qc);
  if (!seen) lucyWritesSeen.set(qc, (seen = new Set()));
  let wrote = false;
  for (const id of lucyWrites(before, after)) {
    if (seen.has(id)) continue;
    seen.add(id);
    wrote = true;
  }
  if (wrote) invalidateOutreachData(qc);
}

/**
 * The session a Lucy request was started in, per client: `dropSessionData` (sign-in and sign-out) moves it on. An answer
 * that arrives after the session changed (a request sent signed in, answered after signing out) is not written into
 * the new session's cache, and the run loop stops (`onSessionChange`).
 */
const sessions = new WeakMap<QueryClient, { n: number; listeners: Set<() => void> }>();
function sessionOf(qc: QueryClient) {
  let s = sessions.get(qc);
  if (!s) sessions.set(qc, (s = { n: 0, listeners: new Set() }));
  return s;
}
function bumpSession(qc: QueryClient) {
  const s = sessionOf(qc);
  s.n++;
  for (const fn of [...s.listeners]) fn();
}
/** The current session's number, to pass back to `isCurrentSession` or `applyLucyResponse` when the answer arrives. */
export const currentSession = (qc: QueryClient): number => sessionOf(qc).n;
export const isCurrentSession = (qc: QueryClient, session: number | undefined): boolean => session === undefined || session === sessionOf(qc).n;
/** Calls `fn` each time the session changes; returns the unsubscribe. */
export function onSessionChange(qc: QueryClient, fn: () => void): () => void {
  const s = sessionOf(qc);
  s.listeners.add(fn);
  return () => void s.listeners.delete(fn);
}

/**
 * Put an answer from POST /api/lucy, /api/lucy/step or DELETE /api/lucy into the cache. With `session`, the answer is
 * dropped (returns false) when the session changed since the request was sent.
 */
export function applyLucyResponse(qc: QueryClient, res: LucyResponse, session?: number): boolean {
  if (!isCurrentSession(qc, session)) return false;
  const prev = qc.getQueryData<LucyState>(keys.lucy);
  noteLucySteps(qc, prev?.conversation, res.conversation);
  qc.setQueryData<LucyState>(keys.lucy, (s) => (s ? { ...s, conversation: res.conversation, ...(res.routines ? { routines: res.routines } : {}) } : s));
  return true;
}

/** The mutation's `onMutate` result is the session the request was sent in; per-call `onSuccess` gets it third. */
export function useAskLucy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (message: string) => api.askLucy(message),
    onMutate: () => currentSession(qc),
    onSuccess: (res, _m, session) => void applyLucyResponse(qc, res, session),
  });
}

export function useResetLucy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.resetLucy,
    onMutate: () => currentSession(qc),
    onSuccess: (res, _v, session) => void applyLucyResponse(qc, res, session),
  });
}

export function useRemoveLucyRoutine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.removeLucyRoutine(id),
    onMutate: () => currentSession(qc),
    onSuccess: (res, _id, session) => {
      if (!isCurrentSession(qc, session)) return;
      qc.setQueryData<LucyState>(keys.lucy, (s) => (s ? { ...s, routines: res.routines } : s));
    },
  });
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return "Something went wrong.";
}
