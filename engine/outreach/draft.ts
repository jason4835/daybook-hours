/**
 * Outreach drafts. The deterministic template is a finished email on its own; Claude, when available,
 * may write a better one from the same facts, and any failure falls back to the template. Nothing is ever sent:
 * every draft starts as "draft" and waits for a human.
 */
import { NAPPR_PUBLIC, PLATFORMS } from "../../shared/constants";
import { DAY_MASK } from "../../shared/hours";
import type { Contact, DayRatio, DaySheet, Hotel, Lead, OutreachDraft, PlatformPresence, ScoreReason, SenderProfile } from "../../shared/types";
import { dayRatio } from "../radar/prices";
import { describeOffer, formatPrice, formatSlot } from "../score/score";
import { formatMinutes, joinAnd, noHoursPhrase, noHoursSites, readSites, sellingSpans, siteName, unsoldPhrase } from "../sheet";
import type { Llm } from "../types";

export const SUBJECT_MAX = 59;
export const BODY_MIN_WORDS = 90;
export const BODY_MAX_WORDS = 130;
/** With a day sheet the email is shorter: the sheet carries the detail. */
export const SHEET_BODY_MIN_WORDS = 60;
export const SHEET_BODY_MAX_WORDS = 110;
export const LINKEDIN_MAX = 299;

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** "The Draper New York, Tapestry Collection by Hilton" -> "The Draper New York". */
export function shortHotelName(name: string, max = 40): string {
  const head = name.split(/,\s| - | – | \| /)[0].trim();
  if (head.length <= max) return head;
  return head.slice(0, max).replace(/\s+\S*$/, "");
}

function firstName(contact: Contact | null): string | undefined {
  const first = contact?.name.trim().split(/\s+/)[0];
  return first && /^\p{Lu}/u.test(first) ? first : undefined;
}

function distanceText(m: number): string {
  if (m < 150) return "steps";
  if (m < 1000) return `${Math.round(m / 50) * 50}\u00A0meters`;
  return `${(m / 1000).toFixed(1)}\u00A0km`;
}

/** The competitor listing to mention: Dayuse first (most important), then the others in platform order. */
function bestListing(hotel: Hotel): PlatformPresence | undefined {
  const order = ["dayuse", "hotelsbyday", "byhours", "daybreak", "resortpass"];
  return [...hotel.presence].filter((p) => order.includes(p.platform)).sort((a, b) => order.indexOf(a.platform) - order.indexOf(b.platform))[0];
}

/** First line: specific to this hotel. */
function opening(lead: Lead): string {
  const h = lead.hotel;
  if (lead.score.segment === "convert_direct") {
    const nappr = h.presence.find((p) => p.platform === "nappr");
    const window = nappr?.slots[0] ? `, mostly in the ${formatSlot(nappr.slots[0])} window` : "";
    return `Your rooms at ${h.name} are already bookable by the hour on Nappr${window}.`;
  }
  const listing = bestListing(h);
  if (listing) {
    const detail = describeOffer(listing);
    return `I saw that ${h.name} sells day rooms on ${PLATFORMS[listing.platform].label}${detail ? ` (${detail})` : ""}.`;
  }
  if (h.presence.some((p) => p.platform === "direct")) return `I saw that ${h.name} offers day stays on its own website.`;
  const anchor = h.zone.anchors.find((a) => a.distanceM <= 1500) ?? h.zone.anchors[0];
  if (anchor) return `${h.name} is ${distanceText(anchor.distanceM)} from ${anchor.name}.`;
  return `${h.name} is in ${h.zone.label}.`;
}

/** Why the timing works for this hotel, without claims we cannot source. */
function context(lead: Lead): string {
  switch (lead.score.segment) {
    case "convert_direct":
      return "I would like to introduce Nappr to your team directly.";
    case "net_new":
      return "Your team already prices and staffs those daytime windows, so the same rooms could reach Nappr’s guests with little extra work.";
    case "whitespace":
      return "I could not find a site that sells your rooms by the day, so daytime stays would be new for you, on terms your team sets between checkout and check-in.";
  }
}

const NAPPR_FACTS = `Nappr sells hotel rooms for stays of ${NAPPR_PUBLIC.stayHours} at ${NAPPR_PUBLIC.hotels} hotels in ${NAPPR_PUBLIC.countries} countries and territories, including near ${NAPPR_PUBLIC.airports} airports.`;

/** One clear benefit, framed for the segment. */
function benefit(lead: Lead): string {
  if (lead.score.segment === "convert_direct") {
    return "A direct relationship would give you control of which rooms, hours and prices we sell, with our team as your single point of contact.";
  }
  return "You would decide which rooms we sell, in which hours and at what price, and our team would be your single point of contact.";
}

function signature(sender: SenderProfile): string {
  return [sender.name, `${sender.title}, ${sender.company}`, sender.email, sender.phone, sender.signatureNote].filter(Boolean).join("\n");
}

function subjectFor(lead: Lead): string {
  const [before, after] =
    lead.score.segment === "convert_direct"
      ? ["", " and Nappr, directly"]
      : lead.score.segment === "net_new"
        ? ["Daytime rooms at ", " on Nappr"]
        : ["Daytime rooms at ", ""];
  return `${before}${shortHotelName(lead.hotel.name, SUBJECT_MAX - before.length - after.length)}${after}`;
}

function fitLinkedin(note: string): string {
  return note.length <= LINKEDIN_MAX ? note : `${note.slice(0, LINKEDIN_MAX - 1).replace(/\s+\S*$/, "")}…`;
}

/** Lower-case the first letter so a sentence can follow "Hi Rowan, ", except the pronoun "I". */
function afterGreeting(sentence: string): string {
  return /^I\b/.test(sentence) ? sentence : sentence.charAt(0).toLowerCase() + sentence.slice(1);
}

function linkedinNoteFor(lead: Lead, contact: Contact | null, sender: SenderProfile, sheet?: DaySheet): string {
  const name = shortHotelName(lead.hotel.name, 40);
  const hello = firstName(contact) ? `Hi ${firstName(contact)}, ` : "Hello, ";
  if (sheet) {
    const ask = `${sheetAsk(sheet).split("?")[0]}? ${sender.name}`;
    const full = `${hello}${afterGreeting(sheetOpening(sheet))} ${ask}`;
    if (full.length <= LINKEDIN_MAX) return full;
    return fitLinkedin(`${hello}${afterGreeting(sheetOpening(sheet, { short: true }))} ${ask}`);
  }
  const hook =
    lead.score.segment === "convert_direct"
      ? `your rooms at ${name} are already bookable by the hour on Nappr. I would like to introduce Nappr to your team directly.`
      : `I run Nappr, which sells hotel rooms for ${NAPPR_PUBLIC.stayHours} at ${NAPPR_PUBLIC.hotels} hotels. I’d like to talk about daytime stays at ${name}.`;
  return fitLinkedin(`${hello}${hook} Open to a 15-minute call? ${sender.name}`);
}

/**
 * The opening drawn from the day sheet, in the sender's voice: where and when the hotel's rooms are for sale by day
 * and which hours no site sells. `short` drops the unsold hours (for the LinkedIn note).
 */
export function sheetOpening(sheet: DaySheet, opts: { short?: boolean } = {}): string {
  const name = shortHotelName(sheet.name);
  const spans = sellingSpans(sheet.rows);
  const hourless = noHoursSites(sheet.rows);
  const read = readSites(sheet.checked);
  const checked = read.length ? `; I checked ${joinAnd(read)}` : "";
  if (spans.length === 0) {
    if (hourless.length) return `Your rooms at ${name} are for sale by day on ${noHoursPhrase(hourless)}${opts.short ? "" : checked}.`;
    return opts.short
      ? `I could not find a site that sells day rooms at ${name}.`
      : `I could not find a site that sells day rooms at ${name}${checked}.`;
  }
  const sites = joinAnd([...spans.map((s) => siteName(s.platform, "your")), ...hourless.map((p) => siteName(p, "your"))]);
  const from = formatMinutes(Math.min(...spans.map((s) => s.start)));
  const to = formatMinutes(Math.max(...spans.map((s) => s.end)));
  const sells = `Your rooms at ${name} are for sale by day on ${sites} between ${from} and ${to}`;
  const unsold = sheet.unsoldHours & DAY_MASK;
  if (opts.short || unsold === DAY_MASK) return `${sells}.`;
  if (unsold === 0) return `${sells}, so between them these sites cover every hour from 6am to midnight.`;
  return `${sells}; no site sells them ${unsoldPhrase(unsold)}.`;
}

function sheetAsk(sheet: DaySheet): string {
  const which = sellingSpans(sheet.rows).length > 0 && sheet.unsoldHours !== 0 ? "Which of those hours" : "Which daytime hours";
  return `${which} would you consider opening on Nappr? If a 15-minute call is easier, I can do that instead.`;
}

export const SHEET_LINK_INTRO = "I put your daytime hours on one page:";

/** "December 12". */
function longDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric" });
}

/**
 * The day price against the night's rate as a public price fact for a draft: two prices in dollars, each with its
 * date and where it is listed. Never a percentage (the checker refuses those as commission terms) and never what the
 * hotel earns.
 */
export function tonightSentence(r: DayRatio): string {
  const site = PLATFORMS[r.day.platform].label;
  const window = r.day.slot ? `${formatMinutes(minutesOf(r.day.slot.start))} to ${formatMinutes(minutesOf(r.day.slot.end))} ` : "";
  const price = r.day.slot || r.day.basis === "offer" ? `at ${formatPrice(r.day.price)}` : `from ${formatPrice(r.day.price)}`;
  const night = r.overnight.date === r.day.date ? "that night" : `the night of ${longDate(r.overnight.date)}`;
  return `${site} lists your ${window}day room ${price} on ${longDate(r.day.date)}; the lowest nightly rate Google Hotels showed for ${night} was ${formatPrice(r.overnight.lowest)} before taxes.`;
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export interface SheetExtra {
  sheet?: DaySheet;
  sheetUrl?: string;
}

/**
 * Deterministic outreach draft. Always works, no network. With a day sheet it opens with the hotel's own listings,
 * says what Nappr is, links the one-page sheet when a URL is given, and asks which hours the hotel would open.
 */
export function templateOutreach(lead: Lead, contact: Contact | null, sender: SenderProfile, extra: SheetExtra = {}): OutreachDraft {
  const first = firstName(contact);
  const greeting = first ? `Hi ${first},` : "Hello,";
  const intro = first ? "" : "I’m writing to the general manager’s office. ";
  const { sheet, sheetUrl } = extra;
  const ask = `Would you be open to a 15-minute call next week to see whether this fits ${shortHotelName(lead.hotel.name)}?`;
  const body = (
    sheet
      ? [
          greeting,
          `${intro}${sheetOpening(sheet)}`,
          NAPPR_FACTS,
          ...(sheetUrl ? [`${SHEET_LINK_INTRO}\n${sheetUrl}`] : []),
          sheetAsk(sheet),
          `Best,\n${signature(sender)}`,
        ]
      : [greeting, `${intro}${opening(lead)} ${context(lead)}`, `${NAPPR_FACTS} ${benefit(lead)}`, ask, `Best,\n${signature(sender)}`]
  ).join("\n\n");
  return {
    hotelId: lead.id,
    contactId: contact?.id,
    subject: subjectFor(lead),
    body,
    linkedinNote: linkedinNoteFor(lead, contact, sender, sheet),
    status: "draft",
    generatedBy: "template",
    createdAt: new Date().toISOString(),
    wordLimits: wordLimitsFor(Boolean(sheet)),
  };
}

// ---------------------------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------------------------

interface DraftJson {
  subject: string;
  body: string;
  linkedinNote: string;
}

function bodyLimits(withSheet: boolean): [number, number] {
  return withSheet ? [SHEET_BODY_MIN_WORDS, SHEET_BODY_MAX_WORDS] : [BODY_MIN_WORDS, BODY_MAX_WORDS];
}

/** The body word range a draft was checked against, stored on the draft so the editor shows the same range. */
function wordLimitsFor(withSheet: boolean): { min: number; max: number } {
  const [min, max] = bodyLimits(withSheet);
  return { min, max };
}

function draftSchema(withSheet: boolean) {
  const [min, max] = bodyLimits(withSheet);
  return {
    type: "object",
    properties: {
      subject: { type: "string", description: `Email subject, under ${SUBJECT_MAX + 1} characters.` },
      body: { type: "string", description: `Plain-text email body, ${min} to ${max} words including greeting and signature.` },
      linkedinNote: { type: "string", description: `LinkedIn connection note, under ${LINKEDIN_MAX + 1} characters.` },
    },
    required: ["subject", "body", "linkedinNote"],
    additionalProperties: false,
  } as const;
}

/** Words and phrases no draft may use (template or model). */
export const BANNED_PHRASES = [
  "boost",
  "unlock",
  "maximize",
  "maximise",
  "revenue stream",
  "untapped",
  "skyrocket",
  "game-changer",
  "game changer",
  "missing out",
];

/**
 * How the email should read. Guidance only: unlike the rules above, nothing here rejects a draft, so a plain but
 * slightly stiff email still goes to the human, who edits it before approving.
 */
export const WRITING_TIPS = `Writing (the reader runs a hotel and reads this on a phone between other tasks; they are not technical):
- Write as a courteous hotel professional writes to a peer: plain words, complete sentences, most under 20 words, one idea each.
- No software or data words such as data, dataset, platform, crawl, scrape, API, dashboard, leverage, optimize, solution or seamless.
- Say each fact once. If one sentence says the rooms are bookable on Nappr, no other sentence repeats it.
- Name the hotel as given the first time; after that say "the hotel" or "your rooms".
- Write times one way throughout: 10am, 4pm, "between 10am and 4pm", "before 8am", "after 9pm".
- Do not say today, now, currently or at the moment about listings: they were read on one date and may have changed.
- Layout: the greeting on its own line, two or three short paragraphs, the ask in its own paragraph, then "Best," and the signature exactly as given, with a blank line between paragraphs.
- LinkedIn note: open with the same greeting as the email ("Hi <first name>," or "Hello,") and end with the sender's full name.
- Before answering, read the draft as the hotel manager would: cut any sentence that repeats, hedges or is not needed, and fix any that reads awkwardly.`;

function systemPrompt(withSheet: boolean): string {
  const [min, max] = bodyLimits(withSheet);
  const shape = withSheet
    ? `- The facts include daySheet: the hotel's own listings. The first sentence after the greeting says where and when the hotel's rooms are for sale by day and which hours no site sells, from daySheet only (one or two plain sentences in the sender's voice). Then one sentence on what Nappr is, from the public facts. Then, only when daySheet.url is given, the line "${SHEET_LINK_INTRO}" followed by the URL alone on its own line, exactly once. Then one ask: which of those hours they would consider opening on Nappr, with a 15-minute call as the alternative.`
    : `- The first line after the greeting is specific to this hotel: its existing day-use listing and time window, or its location.
- One clear benefit and one ask: a 15-minute call.`;
  return `You write first-contact partnership emails from Nappr, which sells hotel rooms by the hour, to hotel decision-makers in New York.

Rules:
${shape}
- For a hotel already bookable on Nappr (onNappr is set), the angle is: "Your rooms are already bookable by the hour on Nappr. I would like to introduce Nappr to your team directly." Never characterise how the hotel reaches Nappr today (no "third party", "aggregator", "intermediary", "through", "via"), and never name or hint at which company supplies Nappr.
- Use only the facts provided. The only Nappr facts you may state are the public ones given. Do not invent numbers, results, partners, guests or familiarity.
- A listing is not a booking: make no claim about demand, occupancy, bookings, filling or empty rooms, how popular or busy anything is, sales, or what the hotel earns or would earn, and no counts in words such as "thousands of" or "twice as many". Never state or imply commission, fees, margins, rates paid to the hotel or any other terms.
- Never use these words or phrases: ${BANNED_PHRASES.join(", ")}. Do not mention revenue.
- Plain text, no markdown, no hype, no adjectives of praise, no exclamation marks. Never open with pleasantries such as "I hope this finds you well".
- If there is no contact, greet with "Hello," and address the general manager's office.
- tonightsRate, when given, is a public price fact you may use once, in its own words or as given: two prices in dollars with their dates. Never turn it into a percentage or a share, and never say what the hotel earns, loses or should charge.
- Body ${min} to ${max} words including greeting and signature; subject under ${SUBJECT_MAX + 1} characters; LinkedIn note under ${LINKEDIN_MAX + 1} characters.
- End the body with the sender's signature exactly as given.

${WRITING_TIPS}`;
}

/**
 * The angle given to the model. Not the scoring hints (SEGMENT_HINT), which speak of aggregators and margin: words a
 * draft must never use about how a hotel reaches Nappr or what Nappr earns.
 */
const DRAFT_ANGLE: Record<Lead["score"]["segment"], string> = {
  net_new: "The hotel already sells daytime stays on other sites.",
  convert_direct: "The hotel's rooms are already bookable by the hour on Nappr; the email introduces Nappr to its team directly.",
  whitespace: "No site sells the hotel's rooms by the day that we could find, so daytime stays would be new for it.",
};

/**
 * A score reason as a plain fact about the hotel's listings or location. The scoring rationale is cut ("layover and
 * early-arrival demand", "where travelers wait between trains", "one of Nappr's NYC priority zones"): it is why Daybook
 * ranks the hotel, not something the hotel can check, and handing it to the model invites a claim about demand.
 */
function factOnly(reason: ScoreReason): string {
  let text = reason.reason.replace(/,\s*where\b[^()]*$/, "").replace(/,\s*(one of Nappr\S* \w+ priority zones|outside the priority zones)/, "");
  if (reason.signal === "location") text = text.replace(/:\s[^:]*$/, "");
  return text.trim();
}

function factsFor(lead: Lead, contact: Contact | null, sender: SenderProfile, extra: SheetExtra = {}) {
  const h = lead.hotel;
  return {
    hotel: {
      name: h.name,
      address: h.address,
      area: h.zone.label,
      nearby: h.zone.anchors.slice(0, 3).map((a) => `${a.name} (${distanceText(a.distanceM)})`),
      brand: h.brand.name ? `${h.brand.name} (${h.brand.parent})` : "independent",
    },
    dayUseListings: h.presence
      .filter((p) => p.platform !== "nappr")
      .map((p) => ({ platform: PLATFORMS[p.platform].label, windows: p.slots.map(formatSlot), fromPrice: p.fromPrice })),
    onNappr:
      h.napprStatus === "via_aggregator"
        ? { alreadyBookableByTheHour: true, windows: h.presence.find((p) => p.platform === "nappr")?.slots.map(formatSlot) ?? [] }
        : null,
    daySheet: extra.sheet
      ? {
          opening: sheetOpening(extra.sheet),
          facts: extra.sheet.facts,
          unsoldHours: extra.sheet.unsoldRanges,
          sitesChecked: extra.sheet.checked.map((c) => c.label),
          readOn: extra.sheet.capturedOn,
          url: extra.sheetUrl ?? null,
        }
      : null,
    tonightsRate: tonightFact(h),
    angle: DRAFT_ANGLE[lead.score.segment],
    listingAndLocationFacts: lead.score.reasons.filter((r) => r.signal === "evidence" || r.signal === "location").map(factOnly),
    contact: contact ? { name: contact.name, title: contact.title } : null,
    sender: { signature: signature(sender) },
    napprPublicFacts: {
      hotels: NAPPR_PUBLIC.hotels,
      countriesAndTerritories: NAPPR_PUBLIC.countries,
      airports: NAPPR_PUBLIC.airports,
      stayLength: NAPPR_PUBLIC.stayHours,
    },
  };
}

function tonightFact(h: Hotel) {
  const r = dayRatio(h);
  if (!r) return null;
  return {
    sentence: tonightSentence(r),
    dayPrice: r.day.price,
    daySite: PLATFORMS[r.day.platform].label,
    dayDate: r.day.date,
    lowestNightlyRateBeforeTaxes: r.overnight.lowest,
    night: r.overnight.date,
    source: "Google Hotels",
  };
}

const numbersIn = (text: string) => (text.match(/\d[\d,.]*/g) ?? []).map((n) => n.replace(/[.,]$/, "").replace(/,/g, ""));

/** Supplier names as one word, any case. */
const SUPPLIER_WORDS = "Dayuse|HotelsByDay|Hotels By Day|BYHOURS|ByHours|DayBreakHotels|DayBreak|ResortPass";
/**
 * Supplier names written as separate words. Capitalised only: in lower case "day use" and "by hours" are ordinary
 * words a draft may use, while "Day Use" or "Resort Pass" in the middle of a sentence names the site.
 */
const SUPPLIER_SPACED = /\b(?:Day[ -]Use|By[ -]Hours|Day[ -]Break(?:[ -]Hotels)?|Resort[ -]Pass)\b/g;
const SUPPLIERS = new RegExp(`\\b(?:${SUPPLIER_WORDS})\\b`, "i");
/**
 * As lib/suppliers.ts hideSupplierText reads a supply relationship (through, via, from, source, supplier, feed), and more.
 * Not "from" before a price or a time: "on Dayuse from $89" or "from 10am" is the hotel's own listing, the fact a
 * net-new draft is built on, not where Nappr gets the rooms.
 */
const SUPPLY = "through|via|from(?!\\s*[$€£]?\\d)|suppl\\w*|sourc\\w*|feeds?|provide[sd]?|provider|powered|partner\\w*|aggregat\\w*";
const SUPPLY_WORDS = new RegExp(`\\b(?:${SUPPLY})\\b`, "i");
/**
 * A supply word joined to a supplier name ("through <site>", "<site> supplies"), for a sentence next to the one
 * naming Nappr. Tighter than the same-sentence rule, because a neighbouring sentence may list sites plainly ("sells day
 * rooms on Dayuse (from $89)").
 */
const SUPPLY_LINK = new RegExp(
  `\\b(?:${SUPPLY})\\s+(?:[\\w'’-]+\\s+){0,2}?(?:${SUPPLIER_WORDS})\\b|\\b(?:${SUPPLIER_WORDS})\\s+(?:[\\w'’-]+\\s+){0,2}?(?:${SUPPLY})\\b`,
  "i",
);
/** A sentence with every spaced supplier name written as one word, so the case-insensitive rules see it. */
const oneWordNames = (sentence: string) => sentence.replace(SUPPLIER_SPACED, (name) => name.replace(/[ -]/g, ""));
const CLAIMS = new RegExp(
  [
    "\\b(demand|occupancy|occupied|sits? empty|go(es)? unsold|revenue|earn(s|ed|ing|ings)?|income|profit\\w*|sell-?outs?|sold out)\\b",
    // Bookings and filling rooms. Allowed: "bookable" (a plain fact) and "booking" naming a thing ("a booking site",
    // "the booking page"), which says what Nappr is, not how many stays there are.
    "\\b(booked|bookings|booking(?!\\s+(?:site|page|platform|engine|system|link|calendar|tool)s?\\b)|fill(s|ed|ing)?|vacan(t|cy|cies)|empty|unoccupied|popular(ity)?|busy|busier|busiest|sought[- ]after|in high request)\\b",
    // Sales as a result, not as a job title ("Director of Sales" stays allowed).
    "\\b(more|extra|additional|higher|increased?|incremental|growing|grow(s|th)? in)\\s+(\\w+\\s+)?sales\\b|\\bsales (volume|figures|numbers|growth)\\b",
    // Numbers in words.
    "\\b(dozens|hundreds|thousands|millions)\\s+of\\b|\\b(twice|(two|three|four|five|ten|several|many|\\d+)\\s+times)\\s+(as\\s+(many|much)|more)\\b|\\b(doubl|tripl)(es|ed|ing)\\b|\\bdouble the\\b",
  ].join("|"),
  "i",
);
const COMMISSION = new RegExp(
  [
    "\\b(commissions?|percent|per cent|rev(enue)?[- ]share|split)\\b|\\d\\s?%",
    "\\b(fees?|margins?|take[- ]rates?|net[- ]rates?|mark[- ]?ups?|pay[- ]?outs?)\\b",
    // "Cut" as a share, not as a verb.
    "\\b(a|our|their|your|its|the)\\s+cut\\b|\\bcut of\\b",
  ].join("|"),
  "i",
);

/** Tone rules shared by the template and the model, sheet or not. Undefined when the text passes. */
export function toneProblem(text: string): string | undefined {
  if (text.includes("!")) return "exclamation mark";
  const lower = text.toLowerCase();
  const banned = BANNED_PHRASES.find((p) => lower.includes(p));
  if (banned) return `banned phrase "${banned}"`;
  const claim = CLAIMS.exec(text);
  if (claim) return `claim about "${claim[0]}"`;
  if (COMMISSION.test(text)) return "commission terms";
  if (/third[- ]party|\baggregator|\bintermediar|\breseller/i.test(text)) return "characterises how the hotel reaches Nappr";
  const sentences = text.split(/(?<=[.?;:])\s+|\n+/).map(oneWordNames);
  for (const [i, sentence] of sentences.entries()) {
    if (!/\bNappr\b/.test(sentence)) continue;
    if (SUPPLIERS.test(sentence) && SUPPLY_WORDS.test(sentence)) return "names Nappr's supplier";
    // The hint split over two sentences: "Your rooms are on Nappr. They come through <site>."
    if ([sentences[i - 1], sentences[i + 1]].some((next) => next !== undefined && SUPPLY_LINK.test(next))) return "names Nappr's supplier";
  }
  return undefined;
}

/** Why a draft is unusable, or undefined when it passes every rule. Limits depend on whether a day sheet is used. */
export function draftProblem(
  d: DraftJson | null,
  factsText: string,
  hotelName: string,
  opts: { sheet?: boolean; sheetUrl?: string } = {},
): string | undefined {
  if (!d || typeof d.subject !== "string" || typeof d.body !== "string" || typeof d.linkedinNote !== "string") return "missing fields";
  const subject = d.subject.trim();
  if (!subject || subject.length > SUBJECT_MAX) return `subject has ${subject.length} characters; limit ${SUBJECT_MAX}`;
  const [min, max] = bodyLimits(Boolean(opts.sheet));
  const words = wordCount(d.body);
  if (words < min || words > max) return `body has ${words} words; ${words > max ? `limit ${max}` : `minimum ${min}`}`;
  for (const text of [d.subject, d.body, d.linkedinNote]) {
    const tone = toneProblem(text);
    if (tone) return tone;
  }
  if (opts.sheetUrl) {
    const own = d.body.split("\n").filter((line) => line.trim() === opts.sheetUrl).length;
    if (own !== 1 || d.body.split(opts.sheetUrl).length !== 2) return "sheet link not on its own line exactly once";
  }
  if (!d.linkedinNote.trim() || d.linkedinNote.length > LINKEDIN_MAX) return `LinkedIn note has ${d.linkedinNote.length} characters; limit ${LINKEDIN_MAX}`;
  if (/hope (this|you|all)[^.]*(finds|well)/i.test(d.body)) return "pleasantry opener";
  if (/(\*\*|^#|^\s*[-*] )/m.test(d.body)) return "markdown";
  if (!d.body.includes(shortHotelName(hotelName))) return `hotel not named: the body must contain "${shortHotelName(hotelName)}"`;
  const allowed = new Set([...numbersIn(factsText), "15"]);
  const invented = [...numbersIn(d.body), ...numbersIn(d.subject), ...numbersIn(d.linkedinNote)].find((n) => !allowed.has(n));
  if (invented) return `unsourced number ${invented}: use only numbers given in the facts`;
  return undefined;
}

/** The first request again, plus the rejected draft and the rule it broke, so the model fixes that and keeps the rest. */
function retryPrompt(prompt: string, rejected: DraftJson, problem: string): string {
  return `${prompt}\n\nYour previous draft was rejected by the checker: ${problem}.\nRejected draft (JSON):\n${JSON.stringify(rejected)}\n\nWrite it again so that it fixes this and still follows every other rule.`;
}

/**
 * Outreach draft written by Claude when `llm` is given. A draft that breaks a rule gets one more call that
 * says which rule; if the second draft breaks a rule too, or anything else fails, the result is `templateOutreach`.
 * `onDelta` receives the email body text once it has passed validation. Returned status is always "draft".
 */
export async function draftOutreach(
  lead: Lead,
  contact: Contact | null,
  sender: SenderProfile,
  deps: {
    llm?: Llm | null;
    onDelta?: (text: string) => void;
    /** Told why a model-written draft was dropped for the template. For server logs only, never shown to a user. */
    onFallback?: (reason: string) => void;
    sheet?: DaySheet;
    sheetUrl?: string;
  },
): Promise<OutreachDraft> {
  const extra: SheetExtra = { sheet: deps.sheet, sheetUrl: deps.sheet ? deps.sheetUrl : undefined };
  const withSheet = Boolean(deps.sheet);
  const template = templateOutreach(lead, contact, sender, extra);
  const fallback = (reason?: string) => {
    if (reason) deps.onFallback?.(reason);
    deps.onDelta?.(template.body);
    return template;
  };
  if (!deps.llm) return fallback();

  const facts = factsFor(lead, contact, sender, extra);
  const factsText = JSON.stringify(facts);
  const llm = deps.llm;
  const prompt = `Facts (JSON):\n${factsText}\n\nA plain template draft for reference; write a better one under the same rules:\nSubject: ${template.subject}\n\n${template.body}`;
  const ask = (text: string) => llm.json<DraftJson>({ system: systemPrompt(withSheet), prompt: text, schema: draftSchema(withSheet) });
  const check = (d: DraftJson | null) => draftProblem(d, factsText, lead.hotel.name, { sheet: withSheet, sheetUrl: extra.sheetUrl });
  try {
    let result = await ask(prompt);
    // Null covers a call the allowance skipped, a refusal, a cut-off reply and unreadable JSON.
    if (!result) return fallback("no draft came back from the model");
    let problem = check(result);
    if (problem) {
      // One more try, told exactly what failed; the same rules check the second draft, and then the template is used.
      result = await ask(retryPrompt(prompt, result, problem));
      if (!result) return fallback(`the model's draft was rejected (${problem}) and no second draft came back`);
      problem = check(result);
      if (problem) return fallback(`the model's draft was rejected twice: ${problem}`);
    }
    const body = result.body.trim();
    deps.onDelta?.(body);
    return {
      ...template,
      subject: result.subject.trim(),
      body,
      linkedinNote: result.linkedinNote.trim(),
      generatedBy: "claude",
      model: deps.llm.model,
      wordLimits: wordLimitsFor(withSheet),
    };
  } catch (error) {
    return fallback(`the model call failed: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
  }
}
