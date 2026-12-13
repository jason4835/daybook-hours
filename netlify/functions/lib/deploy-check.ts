import { randomBytes } from "node:crypto";
import { MemoryStore, type Dataset, type StringClient } from "../../../engine";
import type { DeployCheck, DeployStatus } from "../../../shared/api";
import type { PlatformId } from "../../../shared/types";
import { handle as exportCsv } from "../export";
import { handle as leads } from "../leads";
import { handle as radar } from "../radar";
import { handle as session } from "../session";
import { handle as summary } from "../summary";
import { invoke, type ApiHandler } from "./app";
import { DEFAULT_AI_LIMITS, type Deps } from "./deps";
import { maskedName } from "./data";
import { previewMailer } from "./mail";

/**
 * The checks a build runs on the dataset it is about to ship (scripts/deploy-check.ts, run by plugins/deploy-check
 * after `npm run build`). A failed check fails the build, so Netlify never publishes the deploy.
 *
 * The privacy check calls the real API handlers as a guest, over the dataset being shipped, and looks in every
 * response for the decision-makers' full names, emails and profile links. It also asks as a signed-in member, who does
 * see them: if that control finds nothing, the check could not have seen a leak either, and it fails.
 */

const CHECK_EMAIL = "deploy-check@daybook.invalid";

/** Deps over the dataset alone: an empty in-memory store, a throwaway secret and passcode, no network of any kind. */
function offlineDeps(dataset: Dataset, passcode: string): Deps {
  const refuse = () => {
    throw new Error("The deploy check makes no network calls");
  };
  return {
    store: new MemoryStore(),
    config: { passcode, loginEmail: CHECK_EMAIL, sessionSecret: randomBytes(32).toString("hex"), localDev: false, ...DEFAULT_AI_LIMITS },
    now: () => new Date(),
    seed: async () => dataset,
    devPrivateInventory: async () => null,
    stringClient: refuse as unknown as () => StringClient,
    llm: () => null,
    llmConfigured: () => false,
    emailFinder: () => null,
    startCrawl: async () => refuse(),
    mailer: previewMailer(),
    whop: null,
  };
}

/** Everything that identifies a decision-maker and must never reach a guest: full name, email, their own pages. */
export function staffMarkers(dataset: Dataset): { markers: string[]; people: number; hotels: string[] } {
  const markers = new Set<string>();
  let people = 0;
  const hotels: string[] = [];
  for (const lead of dataset.leads) {
    if (!lead.contacts.length) continue;
    hotels.push(lead.id);
    for (const c of lead.contacts) {
      people++;
      // Guests see "Jordan E.". A name that is already that short ("Jordan", "Jordan E") is shown as it is, so only a
      // name the guest form cuts down is a marker.
      const name = c.name.trim();
      if (name && !maskedName(name).includes(name)) markers.add(name);
      if (c.email) markers.add(c.email);
      if (c.linkedinUrl) markers.add(c.linkedinUrl);
      for (const s of c.sources) if (s.url && s.kind !== "hotel_site") markers.add(s.url);
    }
  }
  return { markers: [...markers], people, hotels };
}

async function guestPrivacy(dataset: Dataset): Promise<DeployCheck> {
  const { markers, people, hotels } = staffMarkers(dataset);
  if (!markers.length) return { id: "guest_privacy", ok: true, detail: "The dataset names no hotel staff, so there is nothing to hide." };
  const passcode = randomBytes(16).toString("hex");
  const deps = offlineDeps(dataset, passcode);
  const call = (handler: ApiHandler, path: string, params: Record<string, string> = {}, init: RequestInit = {}) =>
    invoke(handler, new Request(`https://deploy-check.invalid${path}`, init), deps, { params, ip: "192.0.2.1" });

  const probes: [ApiHandler, string, Record<string, string>?][] = [
    [leads, "/api/leads"],
    [summary, "/api/summary"],
    [radar, "/api/radar"],
    [exportCsv, "/api/export.csv?status=all"],
    ...hotels.map((id): [ApiHandler, string, Record<string, string>] => [leads, `/api/leads/${id}`, { id }]),
  ];
  const leaks: string[] = [];
  for (const [handler, path, params] of probes) {
    const res = await call(handler, path, params);
    const text = await res.text();
    if (res.status !== 200) leaks.push(`${path} answered ${res.status}`);
    else if (markers.some((m) => text.includes(m))) leaks.push(path);
  }

  // The control: a signed-in member sees the people, so the markers do match what the API serves.
  const signIn = await call(session, "/api/session", {}, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: CHECK_EMAIL, password: passcode }) });
  const cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const member = await (await call(leads, `/api/leads/${hotels[0]}`, { id: hotels[0] }, { headers: { cookie } })).text();
  const control = markers.some((m) => member.includes(m));

  const scope = `${people} decision-makers at ${hotels.length} hotels, ${probes.length} guest responses`;
  if (leaks.length) return { id: "guest_privacy", ok: false, detail: `A guest could read hotel staff details in: ${leaks.slice(0, 5).join(", ")}. Checked ${scope}.` };
  if (!control) return { id: "guest_privacy", ok: false, detail: `A signed-in request showed none of the staff details either, so the check cannot tell a leak from nothing. Checked ${scope}.` };
  return { id: "guest_privacy", ok: true, detail: `Checked ${scope}. No full name, email or profile link reached a guest; a signed-in member sees them.` };
}

const PLATFORM_ORDER: PlatformId[] = ["dayuse", "hotelsbyday", "byhours", "daybreak", "resortpass", "nappr", "direct"];

/** Runs every check. `env` is Netlify's build environment (CONTEXT, BRANCH, COMMIT_REF, DEPLOY_ID). */
export async function checkDeploy(dataset: Dataset, env: Record<string, string | undefined>, now = new Date()): Promise<DeployStatus> {
  const { hotels, sources = {} } = dataset.snapshot;
  const sourceList = (Object.entries(sources) as [PlatformId, { readOn: string; ok: boolean; via?: string }][])
    .map(([platform, s]) => ({ platform, ok: s.ok, readOn: s.readOn, ...(s.via ? { via: s.via } : {}) }))
    .sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform));
  const read = sourceList.filter((s) => s.ok);
  const { people, hotels: peopleHotels } = staffMarkers(dataset);
  const run = dataset.runs[0];

  const checks: DeployCheck[] = [
    {
      id: "dataset",
      ok: hotels.length > 0 && dataset.leads.length > 0,
      detail: `${hotels.length} hotels and ${dataset.leads.length} leads, read ${dataset.snapshot.date}.`,
    },
    {
      id: "sources",
      ok: read.length > 0,
      detail: `${read.length} of ${sourceList.length} sources read${read.length < sourceList.length ? `; not read: ${sourceList.filter((s) => !s.ok).map((s) => s.platform).join(", ")}` : ""}.`,
    },
    await guestPrivacy(dataset),
    {
      id: "no_commission",
      ok: !/commission/i.test(JSON.stringify(dataset)),
      detail: /commission/i.test(JSON.stringify(dataset)) ? "The dataset mentions commission." : "No commission field or mention anywhere in the dataset.",
    },
  ];
  const value = (name: string) => env[name]?.trim() || undefined;
  return {
    checkedAt: now.toISOString(),
    deploy: Object.fromEntries(
      Object.entries({ context: value("CONTEXT"), branch: value("BRANCH") ?? value("HEAD"), commit: value("COMMIT_REF"), id: value("DEPLOY_ID") }).filter(([, v]) => v),
    ),
    dataset: {
      snapshotDate: dataset.snapshot.date,
      capturedAt: dataset.snapshot.capturedAt,
      hotels: hotels.length,
      leads: dataset.leads.length,
      people,
      peopleHotels: peopleHotels.length,
      ...(run ? { trigger: run.trigger, keyless: run.keyless } : {}),
      sources: sourceList,
    },
    checks,
    ok: checks.every((c) => c.ok),
  };
}
