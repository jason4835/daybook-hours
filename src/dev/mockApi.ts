/**
 * DEV ONLY. A Vite middleware that answers /api/* from src/dev/samples.ts, so the UI can be exercised
 * before the Netlify functions answer. Used only by src/dev/vite.mock.config.ts; never part of the app bundle.
 *
 *   npx vite --config src/dev/vite.mock.config.ts --port 5175 --strictPort
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { OutreachDraft, OutreachStatus } from "@shared/types";
import type { DaySheetLink } from "@shared/api";
import {
  sampleAlerts,
  sampleBrief,
  sampleDetail,
  sampleInventory,
  sampleLeadsResponse,
  sampleRadar,
  sampleRun,
  sampleRuns,
  sampleSession,
  sampleSummary,
  sampleFreshness,
} from "./samples";
import { sampleClock } from "./samples.clock";
import { SCHEDULE } from "../../shared/constants";
import { nextCronRun } from "../../netlify/functions/lib/time";
import { lucyRoute } from "./mockLucy";
import { sampleReplies, sampleSheet, sampleSheetResponse } from "./samples.sheet";

const outreach = new Map<string, OutreachDraft | null>();
let signedIn = false;
let sender = { name: "Jared Lerner", title: "Founder and ZzZEO", company: "Nappr" };

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    return {};
  }
}

/** The live share link per hotel, made by "Create share link" and removed by Revoke (the real server keeps one per sheet). */
const shareLinks = new Map<string, DaySheetLink>();

/** When "Search again" last ran per lead: the real search stamps each contact with the time it ran, so the demo does too. */
const searchedAt = new Map<string, string>();

function detailWithState(id: string) {
  const d = sampleDetail(id);
  if (!d) return null;
  const at = searchedAt.get(id);
  if (at) for (const c of d.lead.contacts) c.foundAt = at;
  if (outreach.has(id)) d.outreach = outreach.get(id) ?? null;
  return d;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function mockApi(): Plugin {
  return {
    name: "daybook-mock-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://x");
        if (!url.pathname.startsWith("/api/")) return next();
        const path = url.pathname.slice(4);
        const m = req.method ?? "GET";
        // To look at loading states, set a cookie in the page: document.cookie = "mockDelay=3000" (remove it to go back).
        await sleep(Number(/(?:^|;\s*)mockDelay=(\d+)/.exec(req.headers.cookie ?? "")?.[1] ?? 250));
        const session = { ...sampleSession, signedIn, workspace: signedIn ? "nappr" : sampleSession.workspace };

        if (path === "/session") {
          if (m === "POST") {
            const b = await readJson(req);
            if (typeof b.email !== "string" || b.email.trim().toLowerCase() !== "demo@nappr.test" || b.password !== "demo") return send(res, 401, { error: { code: "invalid_credentials", message: "Email or password is incorrect." } });
            signedIn = true;
            return send(res, 200, { ...session, signedIn: true, workspace: "nappr" });
          }
          if (m === "DELETE") {
            signedIn = false;
            return send(res, 200, { ...session, signedIn: false });
          }
          return send(res, 200, session);
        }
        if (path === "/summary") {
          const rows = sampleLeadsResponse().leads.map((r) => ({ ...r, outreachStatus: (outreach.has(r.id) ? outreach.get(r.id)?.status ?? "none" : r.outreachStatus) as OutreachStatus | "none" }));
          // The next crawl is worked out from the clock, as the server does, so it is never in the past.
          return send(res, 200, { ...sampleSummary, nextRunAt: nextCronRun(SCHEDULE.daily, new Date()), session, topLeads: rows.slice(0, 5), awaitingApproval: rows.filter((r) => r.outreachStatus === "draft") });
        }
        if (path === "/leads") {
          const q = url.searchParams;
          const resp = sampleLeadsResponse((r) => {
            const st = outreach.has(r.id) ? outreach.get(r.id)?.status ?? "none" : r.outreachStatus;
            return (
              (!q.get("zone") || r.zone === q.get("zone")) &&
              (!q.get("segment") || r.segment === q.get("segment")) &&
              (!q.get("tier") || r.tier === q.get("tier")) &&
              (!q.get("status") || st === q.get("status")) &&
              (!q.get("q") || r.name.toLowerCase().includes(q.get("q")!.toLowerCase()))
            );
          });
          resp.leads = resp.leads.map((r) => ({ ...r, outreachStatus: (outreach.has(r.id) ? outreach.get(r.id)?.status ?? "none" : r.outreachStatus) as OutreachStatus | "none" }));
          return send(res, 200, resp);
        }
        const shm = /^\/sheet\/([^/]+)\/share$/.exec(path);
        if (shm && (m === "POST" || m === "DELETE")) {
          const hotelId = decodeURIComponent(shm[1]);
          if (m === "DELETE") {
            shareLinks.delete(hotelId);
            res.statusCode = 204;
            return res.end();
          }
          await readJson(req);
          await sleep(600);
          const token = Array.from({ length: 24 }, () => "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 57)]).join("");
          const link: DaySheetLink = { token, url: `https://daybook.example/d/${token}`, createdAt: new Date().toISOString() };
          shareLinks.set(hotelId, link);
          return send(res, 200, link);
        }
        const sm = /^\/sheet\/([^/]+)$/.exec(path);
        if (sm && m === "GET") {
          const d = detailWithState(sm[1]);
          if (!d) return send(res, 404, { error: { code: "not_found", message: "No such lead" } });
          const h = d.lead.hotel;
          return send(res, 200, sampleSheetResponse({ share: shareLinks.get(h.id) ?? null, sheet: { ...sampleSheet, hotelId: h.id, name: h.name, address: h.address, stars: h.stars ?? sampleSheet.stars } }));
        }
        const lm = /^\/leads\/([^/]+)(?:\/(enrich|draft|outreach))?$/.exec(path);
        if (lm) {
          const [, id, action] = lm;
          const d = detailWithState(id);
          if (!d) return send(res, 404, { error: { code: "not_found", message: "No such lead" } });
          if (!action) return send(res, 200, d);
          if (action === "enrich") {
            await sleep(2500);
            searchedAt.set(id, new Date().toISOString());
            return send(res, 200, { ...detailWithState(id)!, contactsSearched: true });
          }
          if (action === "outreach" && m === "PUT") {
            const b = await readJson(req);
            const cur = d.outreach;
            if (!cur) return send(res, 409, { error: { code: "no_draft", message: "Write a draft first" } });
            const next: OutreachDraft = { ...cur, ...(b as Partial<OutreachDraft>), editedAt: b.body || b.subject ? new Date().toISOString() : cur.editedAt };
            if (b.status === "approved") next.approvedAt = new Date().toISOString();
            if (b.status === "approved" && cur.status === "draft") {
              // Like the server in preview mode: the exact email, never sent.
              const to = d.lead.contacts.find((c) => c.id === next.contactId)?.email;
              next.delivery = to
                ? { mode: "preview", status: "previewed", at: next.approvedAt!, to, subject: next.subject, body: next.body }
                : { mode: "preview", status: "blocked", at: next.approvedAt!, subject: next.subject, body: next.body, reason: "No published address for this contact." };
            }
            outreach.set(id, next);
            return send(res, 200, next);
          }
          if (action === "draft" && m === "POST") {
            res.statusCode = 200;
            res.setHeader("content-type", "text/event-stream");
            res.setHeader("cache-control", "no-cache");
            const base = sampleDetail(id)!;
            const draft: OutreachDraft = {
              hotelId: id,
              contactId: base.lead.contacts[0]?.id,
              subject: `Daytime bookings for ${base.lead.hotel.name}`,
              body: `Hi there,\n\nI noticed ${base.lead.hotel.name} already sells daytime stays. Nappr lists 6,100+ hotels in 41 countries and territories for stays of 2 to 12 hours, and travellers near ${base.lead.hotel.zone.label} book them every day.\n\nA direct relationship would let you set the rooms, times and prices yourself, and turn rooms that sit empty between checkout and check-in into revenue.\n\nWould you have 15 minutes next week for a short call?\n\nBest,\n${sender.name}\n${sender.title}, ${sender.company}`,
              linkedinNote: `Hi, I run Nappr (day-use stays, 6,100+ hotels). ${base.lead.hotel.name} looks like a strong fit for a direct partnership. Open to a 15-minute call?`,
              status: "draft",
              generatedBy: "template",
              createdAt: new Date().toISOString(),
            };
            for (const word of draft.body.split(/(\s+)/)) {
              res.write(`event: delta\ndata: ${JSON.stringify({ text: word })}\n\n`);
              await sleep(18);
            }
            outreach.set(id, draft);
            res.write(`event: done\ndata: ${JSON.stringify({ outreach: draft })}\n\n`);
            return res.end();
          }
        }
        if (path === "/radar") return send(res, 200, sampleRadar);
        if (path === "/alerts") return send(res, 200, { alerts: sampleAlerts });
        if (path === "/briefs/latest") return send(res, 200, { brief: sampleBrief });
        if (path === "/runs") {
          if (m === "POST") return signedIn ? send(res, 202, { runId: "run_live" }) : send(res, 401, { error: { code: "auth", message: "Sign in first" } });
          return send(res, 200, { ...sampleRuns, canRun: signedIn });
        }
        const rm = /^\/runs\/([^/]+)$/.exec(path);
        if (rm) return send(res, 200, { run: sampleRun(rm[1] === "run_live" ? "running" : "done", rm[1]) });
        if (path === "/inventory") return send(res, 200, sampleInventory);
        if (path === "/replies") return signedIn ? send(res, 200, { replies: sampleReplies.map((r, i) => { const h = sampleLeadsResponse().leads[i + 1]; return h ? { ...r, hotelId: h.id, hotelName: h.name } : r; }) }) : send(res, 401, { error: { code: "auth", message: "Sign in first" } });
        // ponytail: fixed wouldFill and no `brush`; compute from sample leads if brushing needs review.
        if (path === "/clock") return send(res, 200, { clock: { ...sampleClock, findings: sampleClock.findings.map((f, i) => ({ ...f, wouldFill: 12 - i * 3, ...(f.zone === "all" ? { mostlyIn: i === 0 ? [{ zone: "midtown", label: "Midtown", hotels: 7 }, { zone: "penn", label: "Penn Station", hotels: 3 }] : [{ zone: "midtown", label: "Midtown", hotels: 5 }] } : {}) })) }, freshness: sampleFreshness });
        // Lucy plans with her own rules and fills each step from the samples (mockLucy.ts); a step call takes a moment.
        if (path === "/lucy" || path === "/lucy/step") {
          const body = m === "POST" ? await readJson(req) : {};
          if (path === "/lucy/step" && !body.stop) await new Promise((r) => setTimeout(r, 700));
          return send(res, 200, await lucyRoute(m, path, body, signedIn));
        }
        if (path === "/settings") {
          if (m === "PUT") {
            const b = await readJson(req);
            sender = (b.sender as typeof sender) ?? sender;
          }
          return send(res, 200, { sender });
        }
        if (path.startsWith("/export.csv")) {
          res.setHeader("content-type", "text/csv");
          return res.end("﻿hotel_name\nSample\n");
        }
        return send(res, 404, { error: { code: "not_found", message: `No mock for ${m} ${path}` } });
      });
    },
  };
}
