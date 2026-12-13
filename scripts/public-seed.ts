/**
 * npx tsx scripts/public-seed.ts [--in <dataset.json>] [--out <file>]
 *
 * Produces the dataset bundled with the public repository. It reads the working dataset (`main:seed/seed.json`
 * from git, or `--in`) and writes `seed/seed.json` (or `--out`) with the same numbers, ranks and hours, minus what a
 * public copy must not carry:
 * - no supplier: no `napprVia`, inventory rows say only that a hotel comes through an aggregator, no price comparison
 *   between Nappr and the platform that supplies that hotel (guests never see those either), every text through
 *   `hideSupplierText`, every Nappr hotel-page link replaced by Nappr's city page, and Nappr's own hotel ids replaced
 *   by opaque ones (a Nappr hotel URL carries the supplying platform's id, so those ids would pair the two listings);
 * - no hotel staff: every decision-maker becomes an obviously invented placeholder person with example.com links,
 *   keeping their role, score points and the dataset's references to them;
 * - no browser-session viewer links in the run log.
 * It checks its own output and exits 1 if anything it removes is still there. Prints counts and field paths only.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { UNNAMED_AGGREGATOR } from "../shared/constants";
import { slugify } from "../engine/resolve/normalize";
import { hideSupplierText, isSupplierComparison, supplierMap } from "../netlify/functions/lib/suppliers";
import type { Dataset } from "../engine";
import type { Contact, Hotel, PlatformId } from "../shared/types";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

const { values: args } = parseArgs({ options: { in: { type: "string" }, out: { type: "string", default: "seed/seed.json" } } });
const raw = args.in ? readFileSync(args.in, "utf8") : execFileSync("git", ["show", "main:seed/seed.json"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const input = JSON.parse(raw) as Dataset;
const data = JSON.parse(raw) as Dataset;

const tally = new Map<string, number>();
const count = (path: string, n = 1) => tally.set(path, (tally.get(path) ?? 0) + n);

/** Visit every value, calling `fn(holder, key, value, path)`; `path` uses [] for array items. */
function visit(value: unknown, fn: (holder: Obj | unknown[], key: string | number, v: unknown, path: string) => void, path = ""): void {
  if (Array.isArray(value)) value.forEach((item, i) => (fn(value, i, item, `${path}[]`), visit(item, fn, `${path}[]`)));
  else if (isObj(value)) for (const [k, item] of Object.entries(value)) (fn(value, k, item, `${path}.${k}`), visit(item, fn, `${path}.${k}`));
}

// ---------------------------------------------------------------------------------------------
// 1. Supplier comparisons (decided while napprVia is still there), then napprVia itself
// ---------------------------------------------------------------------------------------------

const suppliers = supplierMap([...data.snapshot.hotels, ...data.leads.map((l) => l.hotel)] as Hotel[]);
{
  const before = data.radar.prices.length;
  data.radar.prices = data.radar.prices.filter((p) => !isSupplierComparison(p, suppliers));
  count(".radar.prices[] (supplier comparisons removed)", before - data.radar.prices.length);
  const isSupplierAlert = (a: Obj) =>
    a.type === "nappr_less_competitive" && typeof a.hotelId === "string" && suppliers.get(a.hotelId) === (a.platform as PlatformId);
  const alertsBefore = data.alerts.length;
  const removedAlerts = data.alerts.filter((a) => isSupplierAlert(a as unknown as Obj));
  data.alerts = data.alerts.filter((a) => !isSupplierAlert(a as unknown as Obj));
  count(".alerts[] (supplier alerts removed)", alertsBefore - data.alerts.length);
  if (data.brief) {
    const topBefore = data.brief.topAlerts.length;
    data.brief.topAlerts = data.brief.topAlerts.filter((a) => !isSupplierAlert(a as unknown as Obj));
    count(".brief.topAlerts[] (supplier alerts removed)", topBefore - data.brief.topAlerts.length);
    // As hideBrief: the brief's "Nappr higher" count drops the supplier alerts of its own two weeks.
    const monday = Date.parse(`${data.brief.weekOf}T00:00:00Z`);
    const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const since = iso(monday - 7 * 864e5);
    const until = iso(monday + 7 * 864e5);
    const n = removedAlerts.filter((a) => a.date >= since && a.date < until).length;
    if (n) data.brief.counts.napprLessCompetitive = Math.max(0, data.brief.counts.napprLessCompetitive - n);
  }
}
visit(data, (holder, key, _v, path) => {
  if (key === "napprVia" && isObj(holder)) {
    delete holder.napprVia;
    count(path);
  }
});
for (const h of data.inventory?.hotels ?? []) {
  if (h.source !== "nappr") {
    (h as { source: string }).source = UNNAMED_AGGREGATOR;
    count(".inventory.hotels[].source");
  }
}

// ---------------------------------------------------------------------------------------------
// 2. Nappr's own hotel ids -> opaque ids (every one, so the replaced ones do not stand out)
// ---------------------------------------------------------------------------------------------

const opaque = (id: string) => `np-${createHash("sha256").update(`nappr-public:${id}`).digest("hex").slice(0, 10)}`;
const napprIds = new Map<string, string>();
visit(data, (holder, _k, v) => {
  if (isObj(v) && v.platform === "nappr" && typeof v.platformHotelId === "string") napprIds.set(v.platformHotelId, opaque(v.platformHotelId));
});
for (const h of data.inventory?.hotels ?? []) napprIds.set(h.hotelId, opaque(h.hotelId));
const otherIds = new Set<string>();
visit(input, (_h, _k, v) => {
  if (isObj(v) && typeof v.platform === "string" && v.platform !== "nappr" && typeof v.platformHotelId === "string") otherIds.add(v.platformHotelId);
});
count("Nappr ids equal to another platform's id (before)", [...napprIds.keys()].filter((id) => otherIds.has(id)).length);
visit(data, (_h, _k, v, path) => {
  if (isObj(v) && v.platform === "nappr" && typeof v.platformHotelId === "string") {
    v.platformHotelId = napprIds.get(v.platformHotelId);
    count(`${path}.platformHotelId (Nappr id)`);
  }
});
for (const h of data.inventory?.hotels ?? []) {
  h.hotelId = napprIds.get(h.hotelId)!;
  count(".inventory.hotels[].hotelId (Nappr id)");
}

// ---------------------------------------------------------------------------------------------
// 3. Hotel staff -> placeholder people
// ---------------------------------------------------------------------------------------------

const FIRST = ["Avery", "Blake", "Casey", "Drew", "Emery", "Finley", "Harper", "Jordan", "Kendall", "Logan", "Morgan", "Parker", "Quinn", "Reese", "Rowan", "Sawyer", "Taylor", "Skyler", "Dakota", "Hayden"];
const LAST = ["Example", "Sample", "Placeholder", "Demo", "Fictional"];
const ROLE_WORDS = new Set(["general", "manager", "director", "of", "sales", "marketing", "revenue", "events", "operations", "&", "and", "commercial", "assistant", "hotel", "managing", "senior", "regional"]);
const genericTitle = (title: string) => title.split(/[\s,]+/).filter(Boolean).every((w) => ROLE_WORDS.has(w.toLowerCase()));
const DEFAULT_TITLE: Record<string, string> = { gm: "General Manager", dos: "Director of Sales" };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const realNames: string[] = [];
const realEmails: string[] = [];
const realLinks: string[] = [];
const urlMap = new Map<string, string>();
const idMap = new Map<string, string>();
let person = 0;
let sourceN = 0;

for (const lead of data.leads) {
  const replacements: [RegExp, string][] = [];
  lead.contacts = lead.contacts.map((c: Contact) => {
    const first = FIRST[person % FIRST.length];
    const surname = LAST[person % LAST.length];
    person++;
    const name = `${first} ${surname}`;
    const slug = slugify(name);
    realNames.push(c.name);
    const parts = c.name.trim().split(/\s+/);
    replacements.push([new RegExp(`\\b${escape(c.name.trim())}\\b`, "g"), name]);
    if (parts.length > 1) {
      replacements.push([new RegExp(`(?<![\\p{L}])${escape(parts.at(-1)!)}(?![\\p{L}])`, "gu"), surname]);
      replacements.push([new RegExp(`(?<![\\p{L}])${escape(parts[0])}(?![\\p{L}])`, "gu"), first]);
    }
    const out: Contact = { ...c, name, title: c.title && genericTitle(c.title) ? c.title : (DEFAULT_TITLE[c.role] ?? "General Manager") };
    if (c.title && !genericTitle(c.title)) count(".leads[].contacts[].title (made generic)");
    count(".leads[].contacts[].name");
    if (c.email) {
      realEmails.push(c.email);
      out.email = `${slug.replace(/-/g, ".")}@example.com`;
      count(".leads[].contacts[].email");
    }
    if (c.linkedinUrl) {
      realLinks.push(c.linkedinUrl);
      out.linkedinUrl = `https://example.com/profile/${slug}`;
      urlMap.set(c.linkedinUrl, out.linkedinUrl);
      count(".leads[].contacts[].linkedinUrl");
    }
    out.sources = c.sources.map((s) => {
      realLinks.push(s.url);
      const url = urlMap.get(s.url) ?? (s.url === c.linkedinUrl ? out.linkedinUrl! : `https://example.com/source/${++sourceN}`);
      urlMap.set(s.url, url);
      count(".leads[].contacts[].sources[].url");
      return { ...s, url };
    });
    const newId = `${lead.id}--${slug}`;
    idMap.set(c.id, newId);
    out.id = newId;
    return out;
  });
  if (lead.primaryContactId) {
    lead.primaryContactId = idMap.get(lead.primaryContactId) ?? lead.primaryContactId;
    count(".leads[].primaryContactId");
  }
  // Names inside this lead's contacts (labels) and score (reasons, explanation): full name, then surname, then first name.
  const rename = (s: string) => replacements.reduce((acc, [re, to]) => acc.replace(re, to), s);
  for (const [part, base] of [[lead.contacts, ".contacts"], [lead.score, ".score"]] as [unknown, string][]) {
    visit(part, (holder, key, v, path) => {
      if (typeof v !== "string" || key === "url" || key === "sourceUrl" || key === "id" || key === "email" || key === "linkedinUrl") return;
      const next = rename(v);
      if (next !== v) {
        (holder as Obj)[key as string] = next;
        count(`.leads[]${path} (staff name)`);
      }
    }, base);
  }
}

// Profile links and contact sources anywhere else (score reasons) -> the same placeholder links.
let profileN = 0;
visit(data, (holder, key, v, path) => {
  if (typeof v !== "string") return;
  if (urlMap.has(v)) {
    (holder as Obj)[key as string] = urlMap.get(v);
    if (!path.includes(".contacts[]")) count(`${path} (staff link)`);
  } else if (/linkedin\.com\/in\//i.test(v)) {
    realLinks.push(v);
    const url = `https://example.com/profile/person-${++profileN}`;
    urlMap.set(v, url);
    (holder as Obj)[key as string] = url;
    count(`${path} (profile link)`);
  }
});
// Anything else keyed by an old contact id.
visit(data, (holder, key, v, path) => {
  if (typeof v === "string" && idMap.has(v) && key !== "id") {
    (holder as Obj)[key as string] = idMap.get(v);
    if (!path.endsWith("primaryContactId")) count(`${path} (contact id)`);
  }
});

// ---------------------------------------------------------------------------------------------
// 4. Run log: no browser-session viewer links
// ---------------------------------------------------------------------------------------------

visit(data, (holder, key, _v, path) => {
  if ((key === "watchUrl" || key === "replayUrl") && isObj(holder) && path.startsWith(".runs")) {
    delete holder[key];
    count(path);
  }
});

// ---------------------------------------------------------------------------------------------
// 5. Long text copied from a booking site (descriptions, reviews): dropped
// ---------------------------------------------------------------------------------------------

const COPIED_TEXT = /^(description|summary|review|reviews|about|text|body|content|blurb|amenities)$/i;
visit(data, (holder, key, v, path) => {
  if (typeof v === "string" && v.length > 200 && typeof key === "string" && COPIED_TEXT.test(key) && !path.startsWith(".brief")) {
    delete (holder as Obj)[key];
    count(`${path} (long copied text dropped)`);
  }
});

// ---------------------------------------------------------------------------------------------
// 6. Every text through the supplier-hiding function (Nappr hotel links become the city page)
// ---------------------------------------------------------------------------------------------

visit(data, (holder, key, v, path) => {
  if (typeof v !== "string") return;
  const next = hideSupplierText(v);
  if (next !== v) {
    (holder as Obj | unknown[])[key as never] = next as never;
    count(`${path} (supplier text / Nappr hotel link)`);
  }
});

// ---------------------------------------------------------------------------------------------
// Self-check
// ---------------------------------------------------------------------------------------------

const text = JSON.stringify(data);
const lower = text.toLowerCase();
const failures: string[] = [];
if (/"napprVia"/.test(text)) failures.push("napprVia still present");
if (/nappr\.io\/hotel\//i.test(text)) failures.push("Nappr hotel-page link still present");
if (/linkedin\.com\/in\//i.test(text)) failures.push("profile link still present");
if (/"(watchUrl|replayUrl)"/.test(text)) failures.push("session link still present");
const staffLeft = [
  ...realNames.filter((n) => new RegExp(`\\b${escape(n)}\\b`, "i").test(text)),
  ...realNames.map((n) => n.trim().split(/\s+/).at(-1)!).filter((s) => s.length >= 5 && new RegExp(`(?<![\\p{L}])${escape(s)}(?![\\p{L}])`, "iu").test(text)),
  ...realEmails.filter((e) => lower.includes(e.toLowerCase())),
  ...realLinks.filter((u) => u && text.includes(u)),
];
if (staffLeft.length) failures.push(`${staffLeft.length} staff name(s), email(s) or link(s) still present`);
const napprNow = new Set<string>();
visit(data, (_h, _k, v) => {
  if (isObj(v) && v.platform === "nappr" && typeof v.platformHotelId === "string") napprNow.add(v.platformHotelId);
});
for (const h of data.inventory?.hotels ?? []) napprNow.add(h.hotelId);
const otherNow = new Set<string>();
visit(data, (_h, _k, v) => {
  if (isObj(v) && typeof v.platform === "string" && v.platform !== "nappr" && typeof v.platformHotelId === "string") otherNow.add(v.platformHotelId);
});
const shared = [...napprNow].filter((id) => otherNow.has(id)).length;
if (shared) failures.push(`${shared} Nappr id(s) equal to another platform's id`);
let unshaped = 0;
visit(data, (_h, _k, v) => {
  if (typeof v === "string" && hideSupplierText(v) !== v) unshaped++;
});
if (unshaped) failures.push(`${unshaped} text(s) still name a supplier`);
const contactIds = new Set(data.leads.flatMap((l) => l.contacts.map((c) => c.id)));
const dangling = data.leads.filter((l) => l.primaryContactId && !contactIds.has(l.primaryContactId)).length;
if (dangling) failures.push(`${dangling} primaryContactId(s) point at no contact`);
const inventoryIds = new Set((data.inventory?.hotels ?? []).map((h) => h.hotelId));
const napprPresenceIds = new Set<string>();
for (const h of data.snapshot.hotels) for (const p of h.presence) if (p.platform === "nappr" && p.platformHotelId) napprPresenceIds.add(p.platformHotelId);
const orphanInventory = [...inventoryIds].filter((id) => !napprPresenceIds.has(id)).length;

writeFileSync(args.out!, `${text}\n`);

console.log("Changes by field path:");
for (const [path, n] of [...tally].sort()) console.log(`  ${String(n).padStart(5)}  ${path}`);
console.log(`Placeholder people: ${person}; inventory rows without a matching Nappr presence id: ${orphanInventory}`);
console.log(`Wrote ${args.out} (${(text.length / 1024).toFixed(0)} KB)`);
if (failures.length) {
  console.error(`SELF-CHECK FAILED:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("Self-check passed.");
