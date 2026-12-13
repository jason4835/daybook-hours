import { createHash, createHmac, randomBytes } from "node:crypto";
import { buildLeads, buildRadar, KEYS, resolveHotels, type Dataset, type Store } from "../../../engine";
import { setIfAbsent } from "../../../engine/store";
import type { Freshness, LeadDetail, SessionInfo } from "../../../shared/api";
import { DEFAULT_SENDER } from "../../../shared/constants";
import type {
  Contact,
  DataMode,
  Hotel,
  Lead,
  NapprInventory,
  NapprProviders,
  OutreachDraft,
  Radar,
  SenderProfile,
} from "../../../shared/types";
import type { Deps } from "./deps";
import { mergeContacts } from "./enrich";
import { notFound } from "./http";
import { API_KEYS } from "./keys";
import { privateAvailable, type Session } from "./session";
import { hideBrief, hideSuppliers, supplierMap, suppliersVisible } from "./suppliers";

/** What one request sees: the public dataset, or for a signed-in session its private-mode recomputation. */
export interface View {
  dataset: Dataset;
  freshness: Freshness;
  mode: DataMode;
  /** Nappr's side of every comparison: the private inventory in private mode, else the dataset's public one. */
  inventory: NapprInventory | null;
  hotels: Hotel[];
  leads: Lead[];
  radar: Radar;
  /** Hotels whose decision-makers were looked up at least once. */
  contactsSearched: Set<string>;
}

const CONTACTS_PREFIX = KEYS.contacts("");

/**
 * A deploy can bundle a dataset read after the one the last crawl stored (a crawl run elsewhere and committed). The
 * later reading is the one to show, and the one the next crawl should compare against.
 */
export function seedIsNewer(seed: Dataset, stored: Dataset): boolean {
  return seed.snapshot.hotels.length > 0 && seed.snapshot.capturedAt > stored.snapshot.capturedAt;
}

/** The crawled dataset from Blobs, or the bundled seed when there is none or the seed was read later. Public data only. */
export async function loadDataset(deps: Deps): Promise<{ dataset: Dataset; freshness: Freshness }> {
  const stored = await deps.store.get<Dataset>(KEYS.dataset);
  const seed = await deps.seed();
  const live = stored && !seedIsNewer(seed, stored) ? stored : null;
  const dataset = live ?? seed;
  return {
    dataset,
    freshness: {
      snapshotDate: dataset.snapshot.date,
      capturedAt: dataset.snapshot.capturedAt,
      source: live ? "live" : "seed",
      sources: dataset.snapshot.sources,
      ...googleRead(dataset.snapshot.hotels),
    },
  };
}

/** The dataset's Google Hotels rows for `freshness.google`: hotels with one and the latest one's New York date. */
export function googleRead(hotels: Pick<Dataset["snapshot"]["hotels"][number], "sources">[]): Pick<Freshness, "google"> {
  let n = 0;
  let latest = "";
  for (const h of hotels) {
    const at = h.sources.filter((s) => s.kind === "google").map((s) => s.capturedAt ?? "").sort().at(-1);
    if (at === undefined) continue;
    n++;
    if (at > latest) latest = at;
  }
  if (n === 0) return {};
  const readOn = latest ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(latest)) : "";
  return { google: { hotels: n, readOn } };
}

/**
 * Jared's inventory. The ONLY way any handler reaches private data, and it returns null unless the session is signed
 * in. Uploaded CSVs win; in local dev without a passcode the CSVs on disk stand in.
 */
export async function loadPrivateInventory(deps: Deps, session: Session): Promise<NapprInventory | null> {
  if (!session.signedIn) return null;
  return (await deps.store.get<NapprInventory>(KEYS.inventoryPrivate)) ?? (await deps.devPrivateInventory());
}

async function loadStoredContacts(deps: Deps, prefix = CONTACTS_PREFIX): Promise<Map<string, Contact[]>> {
  const keys = await deps.store.list(prefix);
  const entries = await Promise.all(
    keys.map(async (key) => [key.slice(prefix.length), (await deps.store.get<Contact[]>(key)) ?? []] as const),
  );
  return new Map(entries);
}

/** A guest's own lookups. The marker read spares a Blobs list on every request from a guest who never ran one. */
async function loadGuestContacts(deps: Deps, session: Session): Promise<Map<string, Contact[]>> {
  if (session.signedIn || !(await deps.store.get<string>(KEYS.guestLookup(session.workspace)))) return new Map();
  return loadStoredContacts(deps, KEYS.guestContacts(session.workspace, ""));
}

/** A guest's finds over a hotel's shared list, per person: the newer copy wins, so later signed-in updates still show. */
function overlay(own: Contact[], shared: Contact[]): Contact[] {
  const foundAt = new Map(shared.map((c) => [c.id, c.foundAt]));
  return mergeContacts(own.filter((c) => (foundAt.get(c.id) ?? "") <= c.foundAt), shared);
}

// Private-mode resolution is the expensive part (entity matching across every listing), so it is kept per instance
// and recomputed only when the snapshot or the uploaded inventory changes.
let privateMemo: { key: string; hotels: Hotel[] } | null = null;

function privateHotels(dataset: Dataset, inventory: NapprInventory, providers: NapprProviders = {}): Hotel[] {
  const key = `${dataset.snapshot.capturedAt}|${inventory.capturedAt}`;
  if (privateMemo?.key !== key) {
    // Resolving again from listings drops what later steps added to a hotel; the overnight rate is carried over by id.
    const rates = new Map(dataset.snapshot.hotels.flatMap((h) => (h.overnight ? [[h.id, h.overnight] as const] : [])));
    const hotels = resolveHotels(dataset.snapshot.listings, inventory, providers).map((h) => (rates.has(h.id) ? { ...h, overnight: rates.get(h.id) } : h));
    privateMemo = { key, hotels };
  }
  return privateMemo.hotels;
}

/**
 * Every score a person reads comes from the lead: the radar's gap list carries the lead's current
 * score, not the one computed when the radar was built.
 */
function withLeadScores(radar: Radar, leads: Lead[]): Radar {
  const scores = new Map(leads.map((lead) => [lead.id, lead.score.total]));
  return {
    ...radar,
    gaps: radar.gaps.map((gap) => (scores.has(gap.hotelId) ? { ...gap, leadScore: scores.get(gap.hotelId) } : gap)),
  };
}

/**
 * The view as this session may see it. Without supplier visibility, leads, hotels, radar, alerts and brief are shaped
 * once here, so KPIs, lead detail and the CSV are all computed from data that never names a supplier.
 */
function finishView(deps: Deps, view: View): View {
  const radar = withLeadScores(view.radar, view.leads);
  if (suppliersVisible(deps, view.mode)) return { ...view, radar };
  const known = supplierMap(view.hotels);
  return {
    ...view,
    hotels: hideSuppliers(view.hotels, known),
    leads: hideSuppliers(view.leads, known),
    radar: hideSuppliers(radar, known),
    dataset: {
      ...view.dataset,
      alerts: hideSuppliers(view.dataset.alerts, known),
      brief: hideBrief(view.dataset.brief, view.dataset.alerts, known),
    },
  };
}

export async function loadView(deps: Deps, session: Session): Promise<View> {
  const view = finishView(deps, await loadRawView(deps, session));
  return session.signedIn ? view : maskStaff(view, await contactIdKey(deps));
}

const contactKeys = new WeakMap<Store, Promise<string>>();

/**
 * The key opaque contact ids are made with: the session secret, or, on a deployment without one, a random key made
 * once and kept in Blobs (the first request that needs it writes it with setIfAbsent, every later one reads that same
 * key). Never no key: a plain hash of `hotel-id--name-slug` would let a guest check guessed names offline.
 */
export function contactIdKey(deps: Pick<Deps, "config" | "store">): Promise<string> {
  if (deps.config.sessionSecret) return Promise.resolve(deps.config.sessionSecret);
  let key = contactKeys.get(deps.store);
  if (!key) {
    key = (async () => {
      await setIfAbsent(deps.store, API_KEYS.contactIdKey, { key: randomBytes(32).toString("base64url") });
      const stored = await deps.store.get<{ key: string }>(API_KEYS.contactIdKey);
      if (!stored?.key) throw new Error("The contact id key could not be read");
      return stored.key;
    })();
    // A failed read is tried again by the next request rather than remembered.
    key.catch(() => contactKeys.delete(deps.store));
    contactKeys.set(deps.store, key);
  }
  return key;
}

/**
 * The view built from public listings only, even for a signed-in session: for anything that leaves the building, such
 * as an outreach draft (as the day sheet is). Contacts, and so contact ids, are the same as in `loadView`; scores,
 * segments and Nappr's side come from Nappr's public page, never from the private inventory.
 */
export async function loadPublicView(deps: Deps, session: Session): Promise<View> {
  const view = finishView(deps, await loadRawView(deps, session, { publicOnly: true }));
  return session.signedIn ? view : maskStaff(view, deps.config.sessionSecret);
}

/** A contact id as a guest sees it: `c_` and 16 hex characters. Raw ids are `hotel-id--name-slug`, never this shape. */
const OPAQUE_CONTACT_ID = /^c_[0-9a-f]{16}$/;

/**
 * The id a guest sees for a contact. Raw ids are `${hotel.id}--${slugify(name)}` (engine/contacts/find.ts), so they
 * spell the person's full name; this one is an HMAC of it under `contactIdKey` (the session secret, or a stored random
 * key), so it cannot be read, and a guessed name cannot be checked against it offline. The API always passes a key;
 * without one (unit tests only) a plain SHA-256 keeps it unreadable. Stable for as long as the key is, and idempotent,
 * so an id that is already opaque is returned as it is.
 */
export function opaqueContactId(id: string, secret?: string): string {
  if (OPAQUE_CONTACT_ID.test(id)) return id;
  const digest = secret
    ? createHmac("sha256", secret).update(`daybook:contact:${id}`).digest("hex")
    : createHash("sha256").update(id).digest("hex");
  return `c_${digest.slice(0, 16)}`;
}

/**
 * An outreach record as a guest may read it. A guest's records are drafted from the masked view, so new ones hold no
 * staff details; records written before staff were masked can hold a raw contact id, the recipient's email and full
 * names in the text, so all three are masked on every read.
 */
export function maskOutreach<T extends OutreachDraft | null | undefined>(draft: T, mask: StaffMask, secret?: string): T {
  if (!draft) return draft;
  const masked = mask(draft) as OutreachDraft;
  const out: OutreachDraft = { ...masked };
  if (out.contactId) out.contactId = opaqueContactId(out.contactId, secret);
  if (out.delivery) {
    const { to: _to, ...delivery } = out.delivery;
    out.delivery = delivery;
  }
  return out as T;
}

/** An outreach record as this session may read it (see `maskOutreach`). */
export async function outreachFor<T extends OutreachDraft | null | undefined>(deps: Deps, session: Session, draft: T): Promise<T> {
  if (session.signedIn || !draft) return draft;
  return maskOutreach(draft, await loadStaffMask(deps, session), await contactIdKey(deps));
}

/** Every outreach record of a workspace as this session may read it. */
export async function outreachAllFor(
  deps: Deps,
  session: Session,
  drafts: Record<string, OutreachDraft>,
): Promise<Record<string, OutreachDraft>> {
  if (session.signedIn) return drafts;
  const [mask, key] = await Promise.all([loadStaffMask(deps, session), contactIdKey(deps)]);
  return Object.fromEntries(Object.entries(drafts).map(([id, d]) => [id, maskOutreach(d, mask, key)]));
}

/** "Jordan Example" -> "Jordan E.": a guest learns that a decision-maker was found, not who they are. */
export function maskedName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].charAt(0)}.`;
}

/** Masks hotel staff anywhere inside a JSON value (see `staffMask`). */
export type StaffMask = <T>(value: T) => T;
const NO_MASK: StaffMask = (value) => value;

/** "José O'Brien-Lee" -> ["jose", "obrienlee"]: a name's words as they appear in a URL slug. */
function slugWords(name: string): string[] {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9]/g, ""))
    .filter(Boolean);
}

/** A URL as text a name can be found in: lower case, percent-decoded, `+` read as a space. */
function readableUrl(url: string): string {
  const text = url.toLowerCase().replace(/\+/g, " ");
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Anything that looks like a link, inside longer text too. */
const URL_IN_TEXT = /\b(?:https?:\/\/|www\.)[^\s"'<>]+/gi;
/** Anything that looks like an email address. */
const EMAIL_IN_TEXT = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

/**
 * Hotel staff are real people found on public pages. The public demo shows that one was found, by first name and
 * initial, and never their email, LinkedIn or a link that carries their full name. Built from every contact a guest's
 * records can mention; the returned function masks any JSON value: names become first name and initial, contact ids
 * become opaque ids, and personal links become "". Null when there are no contacts (nothing to mask).
 */
export function staffMask(contacts: Iterable<Contact>, secret?: string): StaffMask | null {
  const names = new Map<string, string>();
  // A person's own pages (a LinkedIn profile, a search link that redirects to one) are blanked whatever they look like.
  const urls = new Set<string>();
  // Contact ids spell the name too (`hotel-id--jordan-example`): any value that IS one (the contact's own id,
  // primaryContactId) becomes its opaque id.
  const ids = new Map<string, string>();
  const emails = new Set<string>();
  // Any other link (a hotel's team page included) is blanked when it spells a full name in a slug, however written:
  // jordan-example, jordan_example, jordanexample, jordan.example, Jordan%20Example, jordan+lee+example.
  const slugs: string[] = [];
  const escape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const c of contacts) {
    ids.set(c.id, opaqueContactId(c.id, secret));
    if (c.name.trim()) names.set(c.name, maskedName(c.name));
    if (c.linkedinUrl) urls.add(c.linkedinUrl);
    if (c.email) emails.add(c.email.toLowerCase());
    // Search results and profiles are personal whatever their URL says; the hotel's own pages are judged by the slug.
    for (const s of c.sources ?? []) if (s.url && s.kind !== "hotel_site") urls.add(s.url);
    const words = slugWords(c.name);
    if (words.length >= 2) {
      const sep = "[-_. ]?";
      const middle = words.slice(1, -1).map((w) => `(?:${escape(w)}${sep})?`).join("");
      slugs.push(`${escape(words[0])}${sep}${middle}${escape(words[words.length - 1])}`);
    }
  }
  if (!ids.size) return null;
  const slugPattern = slugs.length ? new RegExp(`(?<![a-z])(?:${slugs.join("|")})(?![a-z])`) : null;
  // Only ever asked of a link: in plain text "Jordan Example" is a name to shorten, not a reason to drop the sentence.
  const personal = (url: string) => urls.has(url) || (slugPattern !== null && slugPattern.test(readableUrl(url)));
  const personalEmail = (email: string) => emails.has(email.toLowerCase()) || (slugPattern !== null && slugPattern.test(email.toLowerCase()));
  // Longest first, so "Jordan Lee Example" is replaced before "Lee Example"; URL-encoded forms are search links.
  const variants = [...names].flatMap(([full, short]) => [
    [full, short],
    [encodeURIComponent(full), encodeURIComponent(short)],
    [full.replace(/\s+/g, "+"), short.replace(/\s+/g, "+")],
  ]);
  variants.sort((a, b) => b[0].length - a[0].length);
  // An empty alternation would match everywhere, so no names means no pattern. Whole words only: "Ann Lee" is shortened
  // in "Ann Lee runs it", never inside "JoAnn Leeds", now that free text (alerts, the brief, drafts, Lucy) is masked too.
  const pattern = variants.length
    ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${variants.map(([v]) => escape(v)).join("|")})(?![\\p{L}\\p{N}])`, "gu")
    : null;
  const lookup = new Map(variants as [string, string][]);
  const text = (value: string): string => {
    if (urls.has(value)) return "";
    if (ids.has(value)) return ids.get(value)!;
    // A personal link or address inside longer text (a note, a step's detail) goes; the rest of the text stays.
    const linked = value
      .replace(URL_IN_TEXT, (url) => (personal(url) ? "" : url))
      .replace(EMAIL_IN_TEXT, (email) => (personalEmail(email) ? "" : email));
    return pattern ? linked.replace(pattern, (m) => lookup.get(m)!) : linked;
  };
  // Replaced inside each string value, never over serialized JSON: a scraped name may hold quotes or backslashes.
  const mask = (value: unknown): unknown =>
    typeof value === "string"
      ? text(value)
      : Array.isArray(value)
        ? value.map(mask)
        : value && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mask(v)]))
          : value;
  return mask as StaffMask;
}

/** Applied to the leads only: every name a guest can read in the view (rows, detail, score reasons, CSV) comes from them. */
export function maskStaff(view: View, secret?: string): View {
  const mask = staffMask(view.leads.flatMap((lead) => lead.contacts), secret);
  if (!mask) return view;
  const leads = mask(view.leads).map((lead) => ({
    ...lead,
    contacts: lead.contacts.map(({ email: _email, linkedinUrl: _linkedin, ...c }) => ({ ...c, sources: [], emailStatus: "none" as const })),
  }));
  return { ...view, leads };
}

/**
 * The staff mask for what this session reads outside the view (its drafts, Lucy's conversation, run logs, the brief
 * and alerts): built from every contact the guest could have seen, the shared ones and its own lookups. The identity
 * for a signed-in session.
 */
export async function loadStaffMask(deps: Deps, session: Session): Promise<StaffMask> {
  if (session.signedIn) return NO_MASK;
  const [{ dataset }, shared, own] = await Promise.all([
    loadDataset(deps),
    loadStoredContacts(deps),
    loadGuestContacts(deps, session),
  ]);
  const contacts = [
    ...dataset.leads.flatMap((lead) => lead.contacts),
    ...[...shared.values()].flat(),
    ...[...own.values()].flat(),
  ];
  return staffMask(contacts, await contactIdKey(deps)) ?? NO_MASK;
}

async function loadRawView(deps: Deps, session: Session, opts: { publicOnly?: boolean } = {}): Promise<View> {
  const [{ dataset, freshness }, privateInventory, shared, own] = await Promise.all([
    loadDataset(deps),
    opts.publicOnly ? null : loadPrivateInventory(deps, session),
    loadStoredContacts(deps),
    loadGuestContacts(deps, session),
  ]);

  const contactsByHotel: Record<string, Contact[]> = {};
  for (const lead of dataset.leads) contactsByHotel[lead.id] = lead.contacts;
  // A stored empty list means "looked, found nobody"; it never hides people the dataset already has.
  for (const [id, contacts] of shared) if (contacts.length > 0 || !contactsByHotel[id]?.length) contactsByHotel[id] = contacts;
  // A guest's own lookups sit on top of everyone's, per person, for that guest only.
  for (const [id, contacts] of own) contactsByHotel[id] = overlay(contacts, contactsByHotel[id] ?? []);
  const contactsSearched = new Set([
    ...shared.keys(),
    ...own.keys(),
    ...dataset.leads.filter((lead) => lead.contacts.length > 0).map((lead) => lead.id),
  ]);

  if (privateInventory) {
    const hotels = privateHotels(dataset, privateInventory, deps.config.napprProviders);
    const leads = buildLeads(hotels, contactsByHotel);
    return {
      dataset,
      freshness,
      mode: "private",
      inventory: privateInventory,
      hotels,
      leads,
      radar: buildRadar(hotels, privateInventory, leads),
      contactsSearched,
    };
  }

  const hotels = dataset.snapshot.hotels;
  return {
    dataset,
    freshness,
    mode: "demo",
    inventory: dataset.inventory,
    hotels,
    // Contacts found after the crawl (enrich) change scores, so leads are rebuilt when there are any.
    leads: shared.size + own.size > 0 ? buildLeads(hotels, contactsByHotel) : dataset.leads,
    radar: dataset.radar,
    contactsSearched,
  };
}

/** This workspace's outreach drafts, keyed by hotel id. */
export async function loadOutreach(deps: Deps, workspace: string): Promise<Record<string, OutreachDraft>> {
  const keys = await deps.store.list(KEYS.outreachPrefix(workspace));
  const drafts = await Promise.all(keys.map((key) => deps.store.get<OutreachDraft>(key)));
  const byHotel: Record<string, OutreachDraft> = {};
  for (const draft of drafts) if (draft) byHotel[draft.hotelId] = draft;
  return byHotel;
}

export async function loadSender(deps: Deps, workspace: string): Promise<SenderProfile> {
  return (await deps.store.get<SenderProfile>(KEYS.settings(workspace))) ?? { ...DEFAULT_SENDER };
}

export function findLead(view: View, id: string): Lead {
  const lead = view.leads.find((candidate) => candidate.id === id);
  if (!lead) throw notFound(`No lead with id “${id}”.`);
  return lead;
}

export function leadDetail(view: View, id: string, outreach: OutreachDraft | null): LeadDetail {
  return {
    lead: findLead(view, id),
    outreach,
    prices: view.radar.prices.filter((p) => p.hotelId === id),
    slots: view.radar.slots.find((s) => s.hotelId === id) ?? null,
    contactsSearched: view.contactsSearched.has(id),
  };
}

export function sessionInfo(deps: Deps, session: Session, mode: DataMode): SessionInfo {
  return {
    workspace: session.workspace,
    signedIn: session.signedIn,
    mode,
    privateAvailable: privateAvailable(deps.config),
    loginRequired: deps.config.requireLogin === true,
    stringKey: Boolean(deps.config.stringApiKey),
    llm: deps.llmConfigured(),
    emailSends: deps.mailer.mode === "live" && session.signedIn,
    whop: deps.whop !== null && session.signedIn,
    showSuppliers: suppliersVisible(deps, mode),
    emailFinder: deps.emailFinder() !== null,
  };
}
