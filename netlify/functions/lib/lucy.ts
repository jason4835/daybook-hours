/**
 * Lucy's conversation per workspace, her turns and their units of work, her suggestions and the morning routines.
 * The conversation (what the browser sees) and the server-only state (working set, step guard, cursors, the turn's
 * Claude call count) are stored under separate keys, so the state is never sent.
 */
import { randomUUID } from "node:crypto";
import {
  emptyServerState,
  marketsApi,
  pendingRuns,
  planTurn,
  ruleReply,
  runLucyUnit,
  runRoutines,
  type Llm,
  type LucyServerState,
} from "../../../engine";
import {
  LUCY_LIMITS,
  type LucyConversation,
  type LucyResponse,
  type LucyRoutine,
  type LucyState,
  type LucySuggestion,
  type LucyTurn,
} from "../../../shared/lucy";
import type { Deps } from "./deps";
import { badRequest, notFound, unauthorized } from "./http";
import { API_KEYS } from "./keys";
import { setIfAbsent } from "../../../engine/store";
import { loadStaffMask } from "./data";
import { lucyTools } from "./lucy-tools";
import { NAPPR_WORKSPACE, type Session } from "./session";
import { hideSuppliers, suppliersVisible } from "./suppliers";

/** A step guard older than this is treated as abandoned (a unit takes at most about 22 seconds). */
export const STEP_GUARD_MS = 40_000;

/**
 * A stored conversation larger than this (its JSON, in bytes) loses whole turns from the oldest end until it fits,
 * never the latest: every step call reads and rewrites it, and GET /api/lucy returns it whole.
 */
export const CONVERSATION_MAX_BYTES = 1_200_000;
/**
 * The same for a guest workspace. Anyone can make a new guest workspace with each cookie-less request, so what one may
 * keep is a quarter of a signed-in session's history.
 */
export const GUEST_CONVERSATION_MAX_BYTES = 300_000;

/** The step guard of one turn, on its own key so it can be taken with a conditional write. Never sent. */
export const lucyLockKey = (workspace: string, turnId: string) => `lucy/${workspace}/lock/${turnId}`;
const lockPrefix = (workspace: string) => `lucy/${workspace}/lock/`;

type StepLock = { turnId: string; since: string; token: string } | { released: true; at: string };

/**
 * Local development only: a request carrying this header is planned and closed by the rules, never Claude. Ignored
 * unless `config.localDev` (deployed functions never have it), so a browser cannot use it in production. Not part of
 * the API contract.
 */
export const RULES_ONLY_HEADER = "x-daybook-lucy-rules-only";

export function rulesOnlyRequested(req: Request, deps: Pick<Deps, "config">): boolean {
  return deps.config.localDev && req.headers.get(RULES_ONLY_HEADER) === "1";
}

export const SUGGESTIONS: LucySuggestion[] = [
  {
    prompt: "Book me meetings",
    hint: "I pick the best New York hotels without a draft, look up who runs the top 3 and prepare 20 drafts. Approving and sending stays with you.",
  },
  {
    prompt: "Prepare 100 outreach emails every morning",
    hint: "I prepare 100 template drafts now and, when you’re signed in, after each morning’s crawl.",
  },
  {
    prompt: "Find the top 20 prospects in Philadelphia",
    hint: "I read the day-use sites’ public Philadelphia pages and rank the hotels on them.",
  },
  {
    prompt: "What are the best markets to target in the US for our outreach?",
    hint: "I rank US markets by how many hotels sell day rooms there against how many Nappr’s page shows.",
  },
  {
    prompt: "Which hotels sell evening hours that Nappr doesn’t show?",
    hint: "I count New York hotels that sell day rooms from 5pm to 10pm that Nappr’s page doesn’t show, and list them.",
  },
];

const who = (session: Session) => (session.signedIn ? "member" : "guest");

/** Claude for this session behind the shared AI budget (`deps.llm`), or null on the rule-only path. */
function claudeFor(deps: Deps, session: Session, rulesOnly: boolean): Llm | null {
  return rulesOnly ? null : deps.llm(who(session));
}

async function loadConversation(deps: Deps, workspace: string): Promise<LucyConversation | null> {
  return deps.store.get<LucyConversation>(API_KEYS.lucyConversation(workspace));
}

async function loadState(deps: Deps, workspace: string): Promise<LucyServerState> {
  return (await deps.store.get<LucyServerState>(API_KEYS.lucyState(workspace))) ?? emptyServerState();
}

/** Drops whole turns from the oldest end until the conversation's JSON fits; the latest turn always stays. */
export function fitConversation(conversation: LucyConversation, maxBytes = CONVERSATION_MAX_BYTES): LucyConversation {
  const fitted = { ...conversation, turns: [...conversation.turns] };
  while (fitted.turns.length > 1 && Buffer.byteLength(JSON.stringify(fitted)) > maxBytes) fitted.turns.shift();
  return fitted;
}

async function saveConversation(deps: Deps, workspace: string, conversation: LucyConversation): Promise<LucyConversation> {
  const fitted = fitConversation(conversation, workspace === NAPPR_WORKSPACE ? CONVERSATION_MAX_BYTES : GUEST_CONVERSATION_MAX_BYTES);
  await deps.store.set(API_KEYS.lucyConversation(workspace), fitted);
  return fitted;
}

/** Server state as stored: the legacy in-state guard is never written (the guard lives on its own key). */
function storedState(state: LucyServerState): LucyServerState {
  const { lock: _lock, ...rest } = state;
  return rest;
}

/**
 * Takes the turn's step guard, or returns null when another request holds it. Atomic on stores with conditional
 * writes: a free guard is created only if absent; a released or stale one (older than STEP_GUARD_MS) is replaced only
 * if it is still the version just read, so of two racers exactly one wins. (Deleting a stale guard and then creating
 * it would not be safe: a slower racer's delete could remove the winner's new guard.)
 */
async function takeStepLock(deps: Deps, workspace: string, turnId: string): Promise<string | null> {
  const key = lucyLockKey(workspace, turnId);
  const token = randomUUID();
  const lock: StepLock = { turnId, since: deps.now().toISOString(), token };
  if (await setIfAbsent(deps.store, key, lock)) return token;
  if (!deps.store.getVersioned || !deps.store.setIfVersion) return null;
  const current = await deps.store.getVersioned<StepLock>(key);
  // Gone since the write above was refused: try once more to create it.
  if (!current) return (await setIfAbsent(deps.store, key, lock)) ? token : null;
  const held = current.value;
  const age = "since" in held ? deps.now().getTime() - Date.parse(held.since) : Number.POSITIVE_INFINITY;
  const free = "released" in held || !(age < STEP_GUARD_MS);
  if (!free) return null;
  return (await deps.store.setIfVersion(key, lock, current.version)) ? token : null;
}

/** Releases the guard only if it is still this request's (a stale one may have been taken over meanwhile). */
async function releaseStepLock(deps: Deps, workspace: string, turnId: string, token: string): Promise<void> {
  const key = lucyLockKey(workspace, turnId);
  try {
    if (deps.store.getVersioned && deps.store.setIfVersion) {
      const current = await deps.store.getVersioned<StepLock>(key);
      if (!current || !("token" in current.value) || current.value.token !== token) return;
      await deps.store.setIfVersion(key, { released: true, at: deps.now().toISOString() } satisfies StepLock, current.version);
      return;
    }
    const current = await deps.store.get<StepLock>(key);
    if (current && "token" in current && current.token === token) await deps.store.delete(key);
  } catch (error) {
    // A guard left behind is ignored once it is stale.
    console.error("Lucy: the step guard could not be released:", error instanceof Error ? error.message : String(error));
  }
}

async function loadRoutines(deps: Deps): Promise<LucyRoutine[]> {
  return (await deps.store.get<LucyRoutine[]>(API_KEYS.lucyRoutines)) ?? [];
}

/**
 * Guests never see a supplier: every response is shaped as the Leads API shapes theirs. Nor a
 * staff member's full name or personal link: a conversation stored before staff were masked can hold them.
 */
async function respond<T>(deps: Deps, session: Session, body: T): Promise<T> {
  if (session.signedIn) return body;
  const masked = (await loadStaffMask(deps, session))(body);
  return suppliersVisible(deps, "demo") ? masked : hideSuppliers(masked);
}

/** Trimmed, control characters removed, within `LUCY_LIMITS.messageMax`. */
export function cleanMessage(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const message = raw.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim();
  if (!message) throw badRequest("Type a request first.", "empty_message");
  if (message.length > LUCY_LIMITS.messageMax) {
    throw badRequest(`A request can be at most ${LUCY_LIMITS.messageMax} characters.`, "message_too_long");
  }
  return message;
}

export async function getLucyState(deps: Deps, session: Session): Promise<LucyState> {
  const [conversation, routines] = await Promise.all([
    loadConversation(deps, session.workspace),
    session.signedIn ? loadRoutines(deps) : Promise.resolve([]),
  ]);
  return await respond(deps, session, {
    conversation,
    suggestions: SUGGESTIONS,
    routines,
    capabilities: {
      claude: deps.llmConfigured(),
      canSchedule: session.signedIn,
      stringBrowser: Boolean(deps.config.stringApiKey),
    },
    markets: (await marketsApi()).listMarkets(),
  });
}

/** Plans `message` and adds it as a new turn, "working" (or "done" when the plan has no steps). */
export async function askLucy(
  deps: Deps,
  session: Session,
  message: string,
  opts: { rulesOnly: boolean; origin: string },
): Promise<LucyResponse> {
  const now = deps.now().toISOString();
  const conversation: LucyConversation = (await loadConversation(deps, session.workspace)) ?? {
    id: randomUUID(),
    turns: [],
    updatedAt: now,
  };
  let state = await loadState(deps, session.workspace);

  // A new request ends a turn still under way, without a Claude call.
  const last = conversation.turns[conversation.turns.length - 1];
  if (last?.status === "working") {
    const stopped = await runLucyUnit({ turn: last, state, tools: lucyTools(deps, session, opts.origin), stop: true });
    conversation.turns[conversation.turns.length - 1] = stopped.turn;
    state = stopped.state;
  }

  const llm = claudeFor(deps, session, opts.rulesOnly);
  const planned = await planTurn(
    message,
    {
      previousRequest: last?.user,
      workingSet: state.workingSet ? { market: state.workingSet.market, size: state.workingSet.ids.length } : null,
      signedIn: session.signedIn,
      markets: await marketsApi(),
    },
    llm,
  );
  const turn: LucyTurn = {
    id: randomUUID(),
    at: now,
    user: message,
    planner: planned.planner,
    ...(opts.rulesOnly
      ? { plannerNote: "Claude is switched off for this request, so I planned it with my own rules." }
      : planned.plannerNote
        ? { plannerNote: planned.plannerNote }
        : {}),
    understanding: planned.plan.understanding,
    steps: pendingRuns(planned.plan.steps),
    limits: planned.plan.limits,
    followUps: [],
    status: "working",
  };
  if (turn.steps.length === 0) {
    turn.status = "done";
    turn.reply = { text: ruleReply(turn), writtenBy: "rules" };
    turn.followUps = SUGGESTIONS.slice(0, 3).map((s) => s.prompt);
  }

  // Read again just before writing: a unit may have finished, or the conversation been reset, while the planner ran.
  const [latest, latestState] = await Promise.all([loadConversation(deps, session.workspace), loadState(deps, session.workspace)]);
  const base: LucyConversation = latest ?? { id: conversation.id, turns: [], updatedAt: now };
  if (last?.status === "working") {
    // Our stopped copy replaces the turn only if it is still under way there.
    const at = base.turns.findIndex((t) => t.id === last.id);
    if (at !== -1 && base.turns[at].status === "working") base.turns[at] = conversation.turns[conversation.turns.length - 1];
  }
  // The planner made one Claude call if a client was given (reserved even when it returned nothing).
  const nextState: LucyServerState = {
    ...storedState(latestState),
    cursors: {},
    ...(turn.status === "working" ? { turn: { turnId: turn.id, claudeCalls: llm ? 1 : 0, rulesOnly: opts.rulesOnly } } : { turn: undefined }),
  };
  base.turns = [...base.turns, turn].slice(-LUCY_LIMITS.turnsMax);
  base.updatedAt = now;
  await deps.store.set(API_KEYS.lucyState(session.workspace), nextState);
  const saved = await saveConversation(deps, session.workspace, base);
  return await respond(deps, session, { conversation: saved });
}

/**
 * Runs the next unit of work of one turn. Two calls racing for the same turn do not run the same unit: the guard is
 * taken with a conditional write, so the second sees it held and answers with the conversation as it is (the screen
 * simply asks again). Stop takes no guard: it applies to the turn as stored at that moment.
 */
export async function stepLucy(
  deps: Deps,
  session: Session,
  args: { turnId: string; stop?: boolean },
  opts: { rulesOnly: boolean; origin: string },
): Promise<LucyResponse> {
  const workspace = session.workspace;
  const stateKey = API_KEYS.lucyState(workspace);
  const conversation = await loadConversation(deps, workspace);
  const turn = conversation?.turns.find((t) => t.id === args.turnId);
  if (!conversation || !turn) throw notFound("No turn with that id in this conversation.");
  if (turn.status !== "working") return await respond(deps, session, { conversation });

  if (args.stop) return stopTurn(deps, session, args.turnId, opts.origin);

  const token = await takeStepLock(deps, workspace, turn.id);
  if (!token) return await respond(deps, session, { conversation });
  let ended = false;
  try {
    // Read again under the guard: another request may have run a unit, stopped the turn or reset the conversation.
    const current = await loadConversation(deps, workspace);
    const now = current?.turns.find((t) => t.id === turn.id);
    if (!current || !now || now.status !== "working") return await respond(deps, session, { conversation: current });
    const state = await loadState(deps, workspace);
    const rulesOnly = opts.rulesOnly || Boolean(state.turn?.turnId === turn.id && state.turn.rulesOnly);
    const out = await runLucyUnit({
      turn: now,
      state: storedState(state),
      tools: lucyTools(deps, session, opts.origin),
      llm: claudeFor(deps, session, rulesOnly),
      // Saved before a Claude call, so a call that never returns is still counted; only while this turn is the one
      // under way (a reset or a new request in the meantime means no call at all).
      saveState: async (next) => {
        const stored = await loadState(deps, workspace);
        if (stored.turn?.turnId !== turn.id) throw new Error("the turn is no longer under way");
        await deps.store.set(stateKey, storedState(next));
      },
    });

    // The conversation may have moved on while this unit ran (stopped, a new request, a reset): only a turn still
    // under way takes the unit's result, and only then is the unit's state written.
    const fresh = await loadConversation(deps, workspace);
    const index = fresh?.turns.findIndex((t) => t.id === turn.id) ?? -1;
    if (!fresh || index === -1 || fresh.turns[index].status !== "working") return await respond(deps, session, { conversation: fresh });
    fresh.turns[index] = out.turn;
    fresh.updatedAt = deps.now().toISOString();
    ended = out.turn.status !== "working";
    await deps.store.set<LucyServerState>(stateKey, storedState(out.state));
    const saved = await saveConversation(deps, workspace, fresh);
    return await respond(deps, session, { conversation: saved, ...(out.routines ? { routines: out.routines } : {}) });
  } finally {
    await releaseStepLock(deps, workspace, turn.id, token);
    // A finished turn runs no more units: its guard is not needed (a late racer re-reads the turn and stops there).
    if (ended) await deps.store.delete(lucyLockKey(workspace, turn.id)).catch(() => undefined);
  }
}

/** Ends a turn where it is, applied to the turn as stored now; nothing happens if it is no longer under way. */
async function stopTurn(deps: Deps, session: Session, turnId: string, origin: string): Promise<LucyResponse> {
  const workspace = session.workspace;
  const [fresh, state] = await Promise.all([loadConversation(deps, workspace), loadState(deps, workspace)]);
  const index = fresh?.turns.findIndex((t) => t.id === turnId) ?? -1;
  if (!fresh || index === -1 || fresh.turns[index].status !== "working") return await respond(deps, session, { conversation: fresh });
  // Stopping never calls Claude and does no I/O of its own, so nothing can land between this read and the write.
  const out = await runLucyUnit({ turn: fresh.turns[index], state: storedState(state), tools: lucyTools(deps, session, origin), stop: true });
  fresh.turns[index] = out.turn;
  fresh.updatedAt = deps.now().toISOString();
  await deps.store.set<LucyServerState>(API_KEYS.lucyState(workspace), storedState(out.state));
  const saved = await saveConversation(deps, workspace, fresh);
  return await respond(deps, session, { conversation: saved });
}

/** Starts a new conversation. Routines are kept. */
export async function resetLucy(deps: Deps, session: Session): Promise<LucyResponse> {
  await deps.store.delete(API_KEYS.lucyConversation(session.workspace));
  await deps.store.delete(API_KEYS.lucyState(session.workspace));
  for (const key of await deps.store.list(lockPrefix(session.workspace))) await deps.store.delete(key);
  return { conversation: null };
}

export async function deleteRoutine(deps: Deps, session: Session, id: string): Promise<LucyRoutine[]> {
  if (!session.signedIn) throw unauthorized("Routines are kept for signed-in sessions only. Sign in under Settings.");
  const routines = await loadRoutines(deps);
  if (!routines.some((r) => r.id === id)) throw notFound("No routine with that id.");
  const remaining = routines.filter((r) => r.id !== id);
  await deps.store.set(API_KEYS.lucyRoutines, remaining);
  return remaining;
}

/**
 * Runs the signed-in workspace's routines after a crawl: template drafts for the best-ranked New York leads without an
 * outreach record, then `lastRun`. Never calls Claude and never throws.
 */
export async function runLucyRoutines(deps: Deps, opts: { origin?: string } = {}): Promise<LucyRoutine[]> {
  try {
    const session: Session = { workspace: NAPPR_WORKSPACE, signedIn: true, setCookies: [] };
    const tools = lucyTools(deps, session, opts.origin ?? null);
    return await runRoutines({
      loadRoutines: () => loadRoutines(deps),
      saveRoutines: (routines) => deps.store.set(API_KEYS.lucyRoutines, routines),
      leadsWithoutDraft: () => tools.leadsWithoutDraft(),
      prepareDrafts: (ids, o) => tools.prepareDrafts(ids, o),
      countWithoutDraft: () => tools.countWithoutDraft(),
      now: () => deps.now(),
    });
    /* v8 ignore start -- runRoutines (engine/lucy/routines.ts) catches every error it can meet; kept as a fence */
  } catch (error) {
    console.error("Lucy routines failed:", error instanceof Error ? error.message : String(error));
    return [];
  }
  /* v8 ignore stop */
}
