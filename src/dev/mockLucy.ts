/**
 * DEV ONLY. Lucy in the demo: a request is planned by her own rules (the planner the server falls back to) and each
 * step is filled from the sample data, one step call at a time, so a request runs on screen as it does on the site.
 * Nothing here reads the web or writes a draft.
 */
import type { LucyConversation, LucyPlanStep, LucyResponse, LucyResult, LucyStepRun, LucyTurn } from "../../shared/lucy";
import { listMarkets, resolveMarket, scanMarket } from "../../engine/markets";
import type { Store } from "../../engine/types";
import { createStringClient } from "../../engine/string/client";
import { planByRules } from "../../engine/lucy/rules";
import { followUpsFor, ruleReply } from "../../engine/lucy/reply";
import { sampleLucyConversation, sampleLucyState } from "./samples.lucy";
import { sampleRows } from "./samples";

// The markets the live planner knows, so a city resolves in the demo as it does on the site.
const DEMO_MARKETS = { listMarkets, resolveMarket };

/** Offline reading: a String client that never touches the network, and no cache. */
const OFFLINE = createStringClient({ offline: true });
const NO_STORE = { get: async () => null, set: async () => {}, list: async () => [], delete: async () => {} } as Store;

const FREE = { stringCalls: 0, stringCredits: 0, claudeCalls: 0 };
const [, t2, , t4] = sampleLucyConversation.turns;
const resultOf = (turn: LucyTurn, i: number) => turn.steps[i].result as LucyResult;

// Kept on the Node process, not the module: Vite restarts the demo server on every file change, and a request asked
// in the demo should not vanish with it. Restarting the demo itself starts over from the samples.
const kept = globalThis as { daybookLucy?: { conversation: LucyConversation | null } };
const store = (kept.daybookLucy ??= { conversation: structuredClone(sampleLucyConversation) });

/** A finished step: its result from the samples, or a failed note where the demo has nothing to show. */
async function finish(run: LucyStepRun, turn: LucyTurn, signedIn: boolean): Promise<void> {
  const step: LucyPlanStep = run.step;
  run.status = "done";
  run.endedAt = new Date().toISOString();
  switch (step.tool) {
    case "find_prospects": {
      const a = step.args;
      if (a.market !== "new-york") {
        // The saved city pages the app ships with, read offline: no String call is made.
        const market = resolveMarket(a.market);
        const scan = market ? await scanMarket(market, { string: OFFLINE, store: NO_STORE, now: () => new Date() }, { deadlineMs: 5000, live: false }) : null;
        if (!scan || scan.rows.length === 0) {
          run.status = "failed";
          run.note = `I have no saved city pages for ${market?.name ?? a.market}.`;
          return;
        }
        run.result = { kind: "prospects", market: scan.market, rows: scan.rows.slice(0, a.limit), matched: scan.rows.length, sites: scan.sites, unread: scan.unread, readOn: scan.readOn };
        return;
      }
      const rows = sampleRows.filter((r) => (!a.segment || a.segment === "any" || r.segment === a.segment) && (!a.withoutDraft || r.outreachStatus === "none"));
      const total = Math.min(a.limit, rows.length);
      if (total < a.limit) run.note = `Only ${total} ${total === 1 ? "lead" : "leads"} matched, so I kept ${total === 1 ? "it" : "all of them"}.`;
      run.result = { kind: "leads", rows: rows.slice(0, total), matched: rows.length, total, leadsQuery: a.withoutDraft ? "?status=none" : "", source: "dataset", readOn: "2026-12-11" };
      return;
    }
    case "rank_markets": {
      const markets = resultOf(t2, 0);
      if (markets.kind === "markets") run.result = { ...markets, rows: markets.rows.slice(0, step.args.limit) };
      run.cost = { stringCalls: 9, stringCredits: 18, claudeCalls: 0 };
      return;
    }
    case "market_hours":
      run.result = resultOf(t2, 1);
      return;
    case "find_decision_makers": {
      const contacts = resultOf(t4, 0);
      if (contacts.kind === "contacts") run.result = { ...contacts, looked: contacts.looked.slice(0, step.args.top) };
      run.cost = { stringCalls: 3, stringCredits: 9, claudeCalls: 0 };
      return;
    }
    case "prepare_drafts": {
      // No more drafts than the hotels picked before this step.
      const picked = turn.steps.map((s) => s.result).find((r) => r?.kind === "leads");
      const n = Math.min(step.args.count, picked?.kind === "leads" ? (picked.total ?? picked.rows.length) : step.args.count);
      run.result = {
        kind: "drafts",
        prepared: n,
        alreadyHad: 0,
        remaining: Math.max(0, 312 - n),
        writtenBy: "template",
        // The hotels this turn picked, not some other sample rows.
        sample: (picked?.kind === "leads" ? picked.rows : sampleRows).slice(0, Math.min(3, n)).map((r) => ({ leadId: r.id, name: r.name, subject: `Day rooms at ${r.name} on Nappr` })),
      };
      return;
    }
    case "schedule_routine":
      if (!signedIn) {
        run.status = "skipped";
        run.note = "Routines are kept for signed-in sessions only. Sign in under Settings and ask me again to save one.";
        run.result = { kind: "routine", saved: false, reason: run.note };
        return;
      }
      run.result = {
        kind: "routine",
        saved: true,
        routine: { id: "demo", action: "prepare_drafts", count: step.args.count, request: "", createdAt: new Date().toISOString() },
      };
      return;
    case "pipeline_status":
      run.result = { kind: "pipeline", drafts: 104, approved: 12, sent: 31, skipped: 6, replies: 3, withoutDraft: 212 };
      return;
  }
}

function close(turn: LucyTurn, signedIn: boolean) {
  turn.reply = { text: ruleReply(turn), writtenBy: "rules" };
  turn.followUps = turn.status === "done" ? followUpsFor(turn, { signedIn }) : [];
}

const respond = (): LucyResponse => ({ conversation: store.conversation && structuredClone(store.conversation) });

/** The /lucy routes; null for any other path. */
export async function lucyRoute(method: string, path: string, body: Record<string, unknown>, signedIn: boolean): Promise<unknown> {
  if (path === "/lucy") {
    if (method === "DELETE") {
      store.conversation = null;
      return { conversation: null };
    }
    if (method === "POST") {
      const message = String(body.message ?? "").trim();
      const plan = planByRules(message, { markets: DEMO_MARKETS });
      const turn: LucyTurn = {
        id: `d${Date.now()}`,
        at: new Date().toISOString(),
        user: message,
        planner: "rules",
        understanding: plan.understanding,
        steps: plan.steps.map((step) => ({ step, status: "pending", cost: { ...FREE } })),
        limits: plan.limits,
        followUps: [],
        status: plan.steps.length ? "working" : "done",
      };
      if (!plan.steps.length) close(turn, signedIn);
      store.conversation ??= { id: "demo", turns: [], updatedAt: turn.at };
      store.conversation.turns.push(turn);
      store.conversation.updatedAt = turn.at;
      return respond();
    }
    return { ...sampleLucyState, conversation: store.conversation };
  }
  if (path === "/lucy/step" && method === "POST") {
    const turn = store.conversation?.turns.find((t) => t.id === body.turnId);
    if (!turn || turn.status !== "working") return respond();
    if (body.stop) {
      for (const s of turn.steps) {
        if (s.status === "pending" || s.status === "running") Object.assign(s, { status: "skipped", note: "Stopped before this step." });
      }
      turn.status = "stopped";
      close(turn, signedIn);
      return respond();
    }
    // One step call starts a step, the next finishes it, so "Running" shows between them.
    const run = turn.steps.find((s) => s.status === "pending" || s.status === "running");
    if (run?.status === "pending") {
      run.status = "running";
      run.startedAt = new Date().toISOString();
    } else if (run) {
      await finish(run, turn, signedIn);
    }
    if (turn.steps.every((s) => s.status !== "pending" && s.status !== "running")) {
      turn.status = "done";
      close(turn, signedIn);
    }
    return respond();
  }
  return null;
}
