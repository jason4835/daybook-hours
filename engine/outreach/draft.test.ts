import { describe, expect, it } from "vitest";
import seed from "../../seed/seed.json";
import { PLATFORMS } from "../../shared/constants";
import type { CompetitorId, Contact, DaySheet, Hotel, Lead, Listing, PlatformId, SenderProfile } from "../../shared/types";
import { allFixtureListings, HAS_LISTING_PAGES } from "../resolve/fixture-listings.test-helper";
import { assignZone, resolveHotels } from "../resolve";
import { buildLeads } from "../score/score";
import type { Llm, LlmJsonRequest } from "../types";
import { buildDaySheet, sellingSpans } from "../sheet";
import {
  BANNED_PHRASES,
  BODY_MAX_WORDS,
  BODY_MIN_WORDS,
  draftOutreach,
  draftProblem,
  LINKEDIN_MAX,
  SHEET_BODY_MAX_WORDS,
  SHEET_BODY_MIN_WORDS,
  sheetOpening,
  SUBJECT_MAX,
  shortHotelName,
  templateOutreach,
  toneProblem,
  tonightSentence,
  wordCount,
  WRITING_TIPS,
} from "./draft";
import { dayRatio } from "../radar/prices";

const AT = "2026-12-11T12:00:00.000Z";
const sender: SenderProfile = { name: "Jared Lerner", title: "Founder", company: "Nappr" };
const fullSender: SenderProfile = { ...sender, email: "jared@nappr.example", phone: "+1 212 555 0100", signatureNote: "nappr.io" };

const gm: Contact = {
  id: "c1",
  name: "Rowan Fictitious",
  title: "General Manager",
  role: "gm",
  emailStatus: "none",
  confidence: 0.8,
  sources: [],
  foundAt: AT,
};

function hotel(over: Partial<Hotel>): Hotel {
  return {
    id: "fictional-manhattan",
    name: "Fictional Harbor Hotel",
    normalizedName: "fictional harbor",
    zone: assignZone({ lat: 40.7555, lng: -73.9863 }),
    rating: 4.3,
    brand: { kind: "independent" },
    isMotel: false,
    presence: [],
    napprStatus: "not_on_nappr",
    matchConfidence: 1,
    sources: [],
    ...over,
  };
}

const slot = { start: "10:00", end: "16:00", durationMin: 360 };
const leadsFor = (hotels: Hotel[]): Lead[] => buildLeads(hotels, {});

const [netNew] = leadsFor([hotel({ presence: [{ platform: "dayuse", url: "https://www.dayuse.com/hotels/fictional", fromPrice: 89, slots: [slot], offers: [], capturedAt: AT }] })]);
/** Every platform that could supply Nappr, and its label: supplier tests run for each, so none is singled out. */
const SUPPLIERS = (Object.keys(PLATFORMS) as PlatformId[]).filter((p): p is CompetitorId => p !== "nappr" && p !== "direct");
const LABELS = SUPPLIERS.map((p) => PLATFORMS[p].label);
/** A hotel on Nappr through an aggregator; with `via`, the deployment knows which one and the hotel is listed there too. */
const convertFor = (via?: CompetitorId): Lead =>
  leadsFor([
    hotel({
      napprStatus: "via_aggregator",
      napprVia: via,
      presence: [
        { platform: "nappr", url: "https://www.nappr.io/hotels/us/new-york-ny-usa", fromPrice: 120, slots: [slot], offers: [], capturedAt: AT },
        ...(via ? [{ platform: via, url: `https://listing.example/${via}/x`, slots: [slot], offers: [], capturedAt: AT }] : []),
      ],
    }),
  ])[0];
const convert = convertFor();
const [whitespace] = leadsFor([hotel({ zone: assignZone({ lat: 40.6672, lng: -73.7942 }) })]);

describe("templateOutreach", () => {
  it.each([
    ["net_new", netNew, "I saw that Fictional Harbor Hotel sells day rooms on Dayuse (from $89, 10am–4pm)."],
    ["convert_direct", convert, "Your rooms at Fictional Harbor Hotel are already bookable by the hour on Nappr, mostly in the 10am–4pm window."],
    ["whitespace", whitespace, "Fictional Harbor Hotel is 3.2\u00A0km from JFK Airport."],
  ])("%s: specific first line, one benefit, one ask", (_label, lead, firstLine) => {
    const d = templateOutreach(lead, gm, sender);
    const paragraphs = d.body.split("\n\n");
    expect(paragraphs[0]).toBe("Hi Rowan,");
    expect(paragraphs[1].startsWith(firstLine)).toBe(true);
    expect(d.body.match(/15-minute call/g)).toHaveLength(1);
    expect(d.body).not.toMatch(/hope this finds|!/i);
    expect(d).toMatchObject({ hotelId: lead.id, contactId: "c1", status: "draft", generatedBy: "template" });
  });

  it.each([undefined, ...SUPPLIERS])("tells a hotel already on Nappr the honest direct-relationship story (supplier: %s)", (via) => {
    const d = templateOutreach(convertFor(via), gm, sender);
    expect(d.body).toContain("I would like to introduce Nappr to your team directly.");
    expect(d.body).not.toMatch(/third party|aggregator/i);
    expect(d.linkedinNote).toBe(
      "Hi Rowan, your rooms at Fictional Harbor Hotel are already bookable by the hour on Nappr. I would like to introduce Nappr to your team directly. Open to a 15-minute call? Jared Lerner",
    );
    for (const label of LABELS) {
      expect(d.body).not.toContain(label);
      expect(d.linkedinNote).not.toContain(label);
    }
    expect(d.body).toContain("control of which rooms, hours and prices we sell");
    expect(d.subject).toBe("Fictional Harbor Hotel and Nappr, directly");
  });

  it("addresses the general manager's office when there is no contact", () => {
    const d = templateOutreach(netNew, null, sender);
    expect(d.body.startsWith("Hello,\n\nI’m writing to the general manager’s office. I saw that")).toBe(true);
    expect(d.contactId).toBeUndefined();
    expect(d.linkedinNote.startsWith("Hello, ")).toBe(true);
  });

  it("uses only public Nappr facts", () => {
    const d = templateOutreach(netNew, gm, sender);
    expect(d.body).toContain("2 to 12 hours at 6,100+ hotels in 41 countries and territories, including near 60 airports");
  });

  it.skipIf(!HAS_LISTING_PAGES)("stays within every length limit for every lead built from the saved public pages", () => {
    const leads = buildLeads(resolveHotels(allFixtureListings(), null), {});
    expect(leads.length).toBeGreaterThan(100);
    for (const lead of leads) {
      for (const [contact, profile] of [
        [null, sender],
        [gm, fullSender],
      ] as const) {
        const d = templateOutreach(lead, contact, profile);
        const words = wordCount(d.body);
        expect(words, `${lead.hotel.name}: ${words} words`).toBeGreaterThanOrEqual(90);
        expect(words, `${lead.hotel.name}: ${words} words`).toBeLessThanOrEqual(130);
        expect(d.subject.length).toBeLessThan(60);
        expect(d.linkedinNote.length).toBeLessThan(300);
        expect(d.body).toContain(shortHotelName(lead.hotel.name));
      }
    }
  });
});

/** Answers each call with the next of `answers`; the last one repeats. */
function fakeLlm(...answers: unknown[]): Llm & { requests: LlmJsonRequest[] } {
  const requests: LlmJsonRequest[] = [];
  return {
    model: "claude-test",
    requests,
    text: async () => {
      throw new Error("not used");
    },
    json: async <T>(req: LlmJsonRequest) => {
      requests.push(req);
      const answer = answers[Math.min(requests.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      return answer as T | null;
    },
  };
}

/** A valid Claude-style draft: same facts, different words. */
function claudeDraft(lead: Lead) {
  const t = templateOutreach(lead, gm, sender);
  return { subject: "Day rooms at Fictional Harbor Hotel", body: t.body.replace("I saw that", "I noticed that"), linkedinNote: t.linkedinNote };
}

describe("draftOutreach", () => {
  it("uses the template without an LLM and still streams the body", async () => {
    const deltas: string[] = [];
    const d = await draftOutreach(netNew, gm, sender, { onDelta: (t) => deltas.push(t) });
    expect(d.generatedBy).toBe("template");
    expect(deltas.join("")).toBe(d.body);
  });

  it("uses Claude's draft when it passes validation", async () => {
    const llm = fakeLlm(claudeDraft(netNew));
    const deltas: string[] = [];
    const d = await draftOutreach(netNew, gm, sender, { llm, onDelta: (t) => deltas.push(t) });
    expect(d).toMatchObject({ generatedBy: "claude", model: "claude-test", status: "draft", subject: "Day rooms at Fictional Harbor Hotel" });
    expect(d.body).toContain("I noticed that");
    expect(deltas.join("")).toBe(d.body);
    expect(llm.requests[0].schema).toMatchObject({ required: ["subject", "body", "linkedinNote"], additionalProperties: false });
    expect(llm.requests[0].prompt).toContain('"name":"Fictional Harbor Hotel"');
  });

  it.each([
    ["a refusal or unparseable reply", null],
    ["an API error", new Error("gateway down")],
    ["a body that is too short", { ...claudeDraft(netNew), body: "Hi Rowan, want day rooms at Fictional Harbor Hotel? Best, Jared" }],
    ["a subject that is too long", { ...claudeDraft(netNew), subject: "x".repeat(70) }],
    ["an invented number", { ...claudeDraft(netNew), body: claudeDraft(netNew).body.replace("6,100+", "9,000+") }],
    ["a pleasantry opener", { ...claudeDraft(netNew), body: claudeDraft(netNew).body.replace("Hi Rowan,", "Hi Rowan, I hope this email finds you well.") }],
  ])("falls back to the template on %s", async (_label, answer) => {
    const d = await draftOutreach(netNew, gm, sender, { llm: fakeLlm(answer) });
    expect(d.generatedBy).toBe("template");
    expect(d.body).toBe(templateOutreach(netNew, gm, sender).body);
  });

  it("asks once more with the specific problem, and uses a second draft that passes", async () => {
    const good = claudeDraft(netNew);
    const long = { ...good, body: good.body.replace("Best,", `${"More words here. ".repeat(10)}Best,`) };
    const words = wordCount(long.body);
    expect(words).toBeGreaterThan(BODY_MAX_WORDS);
    const llm = fakeLlm(long, good);
    const reasons: string[] = [];
    const d = await draftOutreach(netNew, gm, sender, { llm, onFallback: (r) => reasons.push(r) });
    expect(d).toMatchObject({ generatedBy: "claude", body: good.body.trim() });
    expect(llm.requests).toHaveLength(2);
    const [first, second] = llm.requests;
    expect(second.system).toBe(first.system);
    expect(second.schema).toEqual(first.schema);
    expect(second.prompt.startsWith(first.prompt)).toBe(true);
    expect(second.prompt).toContain(`body has ${words} words; limit ${BODY_MAX_WORDS}`);
    expect(second.prompt).toContain(JSON.stringify(long));
    expect(reasons).toEqual([]);
  });

  it("uses the template when the second draft breaks a rule too, after exactly two calls", async () => {
    const good = claudeDraft(netNew);
    const llm = fakeLlm({ ...good, subject: "x".repeat(70) }, { ...good, body: good.body.replace("I noticed", "I noticed, with excitement!, ") });
    const reasons: string[] = [];
    const d = await draftOutreach(netNew, gm, sender, { llm, onFallback: (r) => reasons.push(r) });
    expect(d.generatedBy).toBe("template");
    expect(d.body).toBe(templateOutreach(netNew, gm, sender).body);
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[1].prompt).toContain(`subject has 70 characters; limit ${SUBJECT_MAX}`);
    expect(reasons).toEqual(["the model's draft was rejected twice: exclamation mark"]);
  });

  it("only streams the draft that is kept", async () => {
    const good = claudeDraft(netNew);
    const deltas: string[] = [];
    await draftOutreach(netNew, gm, sender, { llm: fakeLlm({ ...good, subject: "x".repeat(70) }, good), onDelta: (t) => deltas.push(t) });
    expect(deltas.join("")).toBe(good.body.trim());
  });

  it.each([
    ["a refusal or unparseable reply", null],
    ["an API error", new Error("gateway down")],
  ])("does not retry on %s", async (_label, answer) => {
    const llm = fakeLlm(answer);
    expect((await draftOutreach(netNew, gm, sender, { llm })).generatedBy).toBe("template");
    expect(llm.requests).toHaveLength(1);
  });

  it("uses the template when the retry itself is refused (for example by the AI allowance)", async () => {
    const llm = fakeLlm({ ...claudeDraft(netNew), subject: "x".repeat(70) }, null);
    const reasons: string[] = [];
    const d = await draftOutreach(netNew, gm, sender, { llm, onFallback: (r) => reasons.push(r) });
    expect(d.generatedBy).toBe("template");
    expect(llm.requests).toHaveLength(2);
    expect(reasons[0]).toMatch(/no second draft came back/);
  });
});

describe("draftProblem", () => {
  it("accepts the template itself against its own facts", () => {
    const t = templateOutreach(netNew, gm, sender);
    expect(draftProblem(t, JSON.stringify({ price: 89, window: "10am–4pm", facts: "6,100+ 41 60 2 to 12" }), netNew.hotel.name)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// Day sheet emails and tone rules
// ---------------------------------------------------------------------------------------------

const seedSnapshot = (seed as unknown as { snapshot: { hotels: Hotel[]; listings: Listing[] } }).snapshot;
const seedLeads = buildLeads(seedSnapshot.hotels, {});
const sheetOf = (lead: Lead) => buildDaySheet(lead.hotel, seedSnapshot.hotels, { listings: seedSnapshot.listings });
const URL_ = "https://daybook.example/d/AbCdEfGhIjKlMnOpQrStUv";

describe("templateOutreach with a day sheet", () => {
  it("opens with the hotel's own listings, links the sheet once on its own line, and stays 60 to 110 words", () => {
    expect(seedLeads.length).toBeGreaterThan(200);
    for (const lead of seedLeads) {
      const sheet = sheetOf(lead);
      for (const [contact, profile] of [
        [null, fullSender],
        [gm, sender],
        [gm, fullSender],
        [null, sender],
      ] as const) {
        for (const sheetUrl of [URL_, undefined]) {
          const d = templateOutreach(lead, contact, profile, { sheet, sheetUrl });
          const words = wordCount(d.body);
          const label = `${lead.hotel.name}: ${words} words`;
          expect(words, label).toBeGreaterThanOrEqual(SHEET_BODY_MIN_WORDS);
          expect(words, label).toBeLessThanOrEqual(SHEET_BODY_MAX_WORDS);
          const paragraphs = d.body.split("\n\n");
          expect(paragraphs[1].endsWith(sheetOpening(sheet)), label).toBe(true);
          expect(paragraphs[2]).toContain("6,100+ hotels");
          if (sheetUrl) {
            expect(paragraphs[3]).toBe(`I put your daytime hours on one page:\n${URL_}`);
            expect(d.body.split(URL_)).toHaveLength(2);
          } else {
            expect(d.body).not.toContain("one page");
          }
          expect(d.body.match(/15-minute call/g)).toHaveLength(1);
          expect(d.body).toMatch(/would you consider opening on Nappr\?/);
          for (const text of [d.subject, d.body, d.linkedinNote]) expect(toneProblem(text), `${label}: ${text}`).toBeUndefined();
          expect(d.linkedinNote.length).toBeLessThanOrEqual(LINKEDIN_MAX);
          expect(d.subject.length).toBeLessThanOrEqual(59);
          expect(d.body).toContain(shortHotelName(lead.hotel.name));
          expect(d.body).not.toMatch(/undefined|NaN/);
          expect(draftProblem(d, `${JSON.stringify(sheet)} ${URL_} 15 6,100+ 41 60 2 to 12 ${profile.phone ?? ""}`, lead.hotel.name, { sheet: true, sheetUrl })).toBeUndefined();
        }
      }
    }
  });

  it("uses the same opening fact in the LinkedIn note", () => {
    const lead = seedLeads.find((l) => sheetOf(l).unsoldHours !== 0 && sellingSpans(sheetOf(l).rows).length > 0)!;
    const sheet = sheetOf(lead);
    const d = templateOutreach(lead, gm, sender, { sheet, sheetUrl: URL_ });
    const opening = sheetOpening(sheet);
    expect(d.linkedinNote).toBe(`Hi Rowan, ${opening.charAt(0).toLowerCase()}${opening.slice(1)} Which of those hours would you consider opening on Nappr? Jared Lerner`);
  });

  it("phrases the opening for each kind of sheet", () => {
    const at = "2026-12-12T02:00:00.000Z";
    const mk = (windows: [string, string][][], name = "Fictional Harbor Hotel"): DaySheet => {
      const platforms = ["dayuse", "hotelsbyday"] as const;
      const h = hotel({
        name,
        presence: windows.map((w, i) => ({
          platform: platforms[i],
          url: "",
          slots: w.map(([start, end]) => ({ start, end, durationMin: 0 })),
          offers: [],
          capturedAt: at,
        })),
      });
      return buildDaySheet(h, [h]);
    };
    expect(sheetOpening(mk([[["10:00", "15:00"]], [["12:00", "17:00"]]]))).toBe(
      "Your rooms at Fictional Harbor Hotel are for sale by day on Dayuse and HotelsByDay between 10am and 5pm; no site sells them before 10am or after 5pm.",
    );
    expect(sheetOpening(mk([[["06:00", "24:00"]]]))).toBe(
      "Your rooms at Fictional Harbor Hotel are for sale by day on Dayuse between 6am and midnight, so between them these sites cover every hour from 6am to midnight.",
    );
    expect(sheetOpening(mk([]))).toBe("I could not find a site that sells day rooms at Fictional Harbor Hotel.");
    expect(sheetOpening(mk([[]]))).toBe("Your rooms at Fictional Harbor Hotel are for sale by day on Dayuse, which lists no hours; I checked Dayuse.");
    expect(sheetOpening(mk([[["10:00", "15:00"]]]), { short: true })).toBe(
      "Your rooms at Fictional Harbor Hotel are for sale by day on Dayuse between 10am and 3pm.",
    );
    const none = templateOutreach(whitespace, gm, sender, { sheet: mk([[]]) });
    expect(none.body).toContain("Which daytime hours would you consider opening on Nappr?");
  });

  it("records the word range it was checked against: 60 to 110 with a sheet, 90 to 130 without", async () => {
    const lead = seedLeads[0];
    const sheet = sheetOf(lead);
    const withSheet = { min: SHEET_BODY_MIN_WORDS, max: SHEET_BODY_MAX_WORDS };
    const without = { min: BODY_MIN_WORDS, max: BODY_MAX_WORDS };
    expect(withSheet).toEqual({ min: 60, max: 110 });
    expect(without).toEqual({ min: 90, max: 130 });
    expect(templateOutreach(lead, gm, sender, { sheet, sheetUrl: URL_ }).wordLimits).toEqual(withSheet);
    expect(templateOutreach(lead, gm, sender).wordLimits).toEqual(without);
    expect((await draftOutreach(lead, gm, sender, { sheet })).wordLimits).toEqual(withSheet);
    expect((await draftOutreach(netNew, gm, sender, {})).wordLimits).toEqual(without);
    const claude = await draftOutreach(netNew, gm, sender, { llm: fakeLlm(claudeDraft(netNew)) });
    expect(claude.generatedBy).toBe("claude");
    expect(claude.wordLimits).toEqual(without);
  });

  it("is unchanged without a sheet, and a URL without a sheet is ignored", () => {
    const a = templateOutreach(netNew, gm, sender);
    const b = templateOutreach(netNew, gm, sender, { sheetUrl: URL_ });
    expect({ ...b, createdAt: a.createdAt }).toEqual(a);
  });

  it.skipIf(!HAS_LISTING_PAGES)("every template without a sheet passes the tone rules", () => {
    const leads = [...buildLeads(resolveHotels(allFixtureListings(), null), {}), ...seedLeads];
    for (const lead of leads) {
      const d = templateOutreach(lead, null, fullSender);
      for (const text of [d.subject, d.body, d.linkedinNote]) expect(toneProblem(text), `${lead.hotel.name}: ${text}`).toBeUndefined();
    }
  });
});

describe("tone rules", () => {
  const base = () => templateOutreach(netNew, gm, sender);
  const facts = JSON.stringify({ price: 89, window: "10am–4pm", facts: "6,100+ 41 60 2 to 12" });

  it.each([...BANNED_PHRASES, "Boost", "UNLOCK"])("rejects %s", (word) => {
    const d = base();
    expect(draftProblem({ ...d, body: d.body.replace("I saw that", `This could ${word} things. I saw that`) }, facts, netNew.hotel.name)).toMatch(/banned phrase/);
    expect(toneProblem(`A ${word} here.`)).toMatch(/banned phrase/);
  });

  it("rejects an exclamation mark in the body, subject or LinkedIn note", () => {
    const d = base();
    expect(draftProblem({ ...d, body: d.body.replace("I saw that", "Great news! I saw that") }, facts, netNew.hotel.name)).toBe("exclamation mark");
    expect(draftProblem({ ...d, subject: "Day rooms!" }, facts, netNew.hotel.name)).toBe("exclamation mark");
    expect(draftProblem({ ...d, linkedinNote: "Hi Rowan!" }, facts, netNew.hotel.name)).toBe("exclamation mark");
  });

  it.each([
    ["demand", "Daytime demand near Times Square is strong."],
    ["occupancy", "Your occupancy would rise."],
    ["earnings", "You would earn more from each room."],
    ["revenue", "It adds revenue."],
    ["empty rooms", "Rooms that sit empty cost money."],
    ["commission", "We take a 15% commission."],
    ["percent", "Our fee is 20 percent."],
    ...LABELS.flatMap((l) => [
      [`supplier ${l}`, `Nappr already sells your rooms through ${l}.`],
      [`supplier ${l}, other wording`, `Your Nappr listing is supplied by ${l}.`],
    ]),
  ])("rejects a claim: %s", (_label, sentence) => {
    expect(toneProblem(sentence)).toBeDefined();
  });

  it("allows plain listings facts that name sites without a supply relationship", () => {
    expect(toneProblem("Your rooms at X are for sale by day on Nappr, Dayuse and HotelsByDay between 10am and 5pm.")).toBeUndefined();
    expect(toneProblem("Your rooms are already bookable by the hour on Nappr. I would like to introduce Nappr to your team directly.")).toBeUndefined();
    for (const s of ["Today they reach Nappr through a third party.", "You are on Nappr via an aggregator.", "Your rooms reach us through a third-party reseller."]) {
      expect(toneProblem(s)).toBe("characterises how the hotel reaches Nappr");
    }
  });

  it.each([
    ...LABELS.flatMap((l) => [
      [`supplier with 'from' (${l})`, `Nappr gets your rooms from ${l}.`],
      [`supplier with 'from', a price later (${l})`, `Nappr gets your rooms from ${l} at $89.`],
      [`split over two sentences (${l})`, `Your rooms are already on Nappr. They come through ${l}.`],
      [`split, supplier first (${l})`, `Your rooms are on Nappr. ${l} supplies them.`],
      [`split, the other way round (${l})`, `We get your rooms through ${l}. Nappr would like to work with you directly.`],
    ]),
    ["split, 'from' before a supplier", "Your rooms are on Nappr. We get them from Day Use."],
    ["supplier with 'source'", "The source of your Nappr listing is Dayuse."],
    ["Resort Pass, spaced", "Nappr lists you through Resort Pass."],
    ["Day Break Hotels, spaced", "Your Nappr rooms come from Day Break Hotels."],
    ["By Hours, spaced", "Nappr sells your rooms via By Hours."],
    ["Day Use, spaced", "Nappr shows your rooms, supplied by Day Use."],
    ["bookings", "Guests booked 40 day rooms."],
    ["booking", "Booking by the hour is growing near Penn Station."],
    ["bookings, plural", "Nappr gets bookings near the airport."],
    ["fill", "Nappr could fill your empty afternoons."],
    ["fills", "This fills rooms between checkout and check-in."],
    ["vacant", "Vacant rooms between stays cost you."],
    ["empty rooms", "Your empty rooms could earn more."],
    ["popular", "Day rooms are popular near the airport."],
    ["busy", "Penn Station is busy all day."],
    ["sales", "This would bring more room sales."],
    ["thousands of", "Thousands of travelers pass the hotel."],
    ["twice as many", "Twice as many guests look for day rooms."],
    ["three times more", "Hotels see three times more interest."],
    ["doubled", "Hotels nearby doubled their daytime stays."],
    ["fee", "There is no fee to join."],
    ["fees", "Our fees are low."],
    ["margin", "A direct deal means better margin."],
    ["a cut", "Nappr takes a cut of each stay."],
    ["take rate", "Our take rate is small."],
    ["net rate", "You set the net rate."],
    ["markup", "We add a markup to your price."],
    ["payout", "Payouts arrive monthly."],
  ])("rejects: %s", (_label, sentence) => {
    expect(toneProblem(sentence)).toBeDefined();
  });

  it.each([
    "Your rooms are already bookable by the hour on Nappr. I would like to introduce Nappr to your team directly.",
    "I saw that the hotel sells day rooms on Dayuse (from $89, 10am–4pm). Your rooms could reach Nappr’s guests with little extra work.",
    "Your rooms at X are for sale by day on Nappr, Dayuse and HotelsByDay between 10am and 5pm.",
    "Nappr sells hotel rooms by the hour. I found your day use rooms on the hotel's own website.",
    "Nappr sells stays of 3 to 12 hours. Would you like to meet our team? I can call from 10am.",
    "Hi Jane, as director of sales you would decide which rooms we sell.",
    "We could fulfil requests your team sets. Facebook and Instagram are not involved.",
    "You would decide which rooms we sell, in which hours and at what price, with a double room or a suite.",
    // The hotel's own listings with a price or a time, next to Nappr: not a supply hint.
    "I saw your rooms listed on Dayuse from $79 and wondered whether you would also consider Nappr.",
    "Your day rooms are on ResortPass from $45. Nappr offers stays of 2 to 12 hours.",
    "Your rooms are on HotelsByDay from 10am to 4pm. Nappr would like to talk to your team.",
    "Nappr is a booking site for hotel rooms by the hour, and we run the booking page and payments.",
  ])("allows plain wording: %s", (sentence) => {
    expect(toneProblem(sentence)).toBeUndefined();
  });

  it.skipIf(!HAS_LISTING_PAGES)("gives the model facts, not the scoring rationale: no demand, priority zones, aggregators or margin", async () => {
    const leads = [...buildLeads(resolveHotels(allFixtureListings(), null), {}), ...seedLeads, convert, netNew, whitespace];
    for (const lead of leads) {
      const llm = fakeLlm(null);
      await draftOutreach(lead, gm, sender, { llm });
      const facts = llm.requests[0].prompt.slice("Facts (JSON):\n".length).split("\n\nA plain template")[0];
      expect(() => JSON.parse(facts)).not.toThrow();
      expect(facts, lead.hotel.name).not.toMatch(/demand|priority zone|aggregator|margin|between trains|layover|book by|whyThisHotel/i);
    }
  });

  it("checks body length by whether a sheet is used", () => {
    const lead = seedLeads[0];
    const sheet = sheetOf(lead);
    const d = templateOutreach(lead, gm, sender, { sheet });
    const words = wordCount(d.body);
    expect(words).toBeLessThan(BODY_MIN_WORDS);
    const factsText = `${JSON.stringify(sheet)} 15 6,100+ 41 60 2 to 12`;
    expect(draftProblem(d, factsText, lead.hotel.name, { sheet: true })).toBeUndefined();
    expect(draftProblem(d, factsText, lead.hotel.name)).toBe(`body has ${words} words; minimum ${BODY_MIN_WORDS}`);
    const long = { ...d, body: d.body.replace("Best,", `${"More words here. ".repeat(20)}Best,`) };
    expect(draftProblem(long, factsText, lead.hotel.name, { sheet: true })).toMatch(/^body has/);
  });

  it("requires the sheet link once, on its own line, when a URL is given", () => {
    const lead = seedLeads[0];
    const sheet = sheetOf(lead);
    const d = templateOutreach(lead, gm, sender, { sheet, sheetUrl: URL_ });
    const factsText = `${JSON.stringify(sheet)} ${URL_} 15 6,100+ 41 60 2 to 12`;
    const opts = { sheet: true, sheetUrl: URL_ };
    expect(draftProblem(d, factsText, lead.hotel.name, opts)).toBeUndefined();
    expect(draftProblem({ ...d, body: d.body.replace(`\n${URL_}`, ` ${URL_}`) }, factsText, lead.hotel.name, opts)).toMatch(/sheet link/);
    expect(draftProblem({ ...d, body: d.body.replace(`\n${URL_}`, "") }, factsText, lead.hotel.name, opts)).toMatch(/sheet link/);
    expect(draftProblem({ ...d, body: d.body.replace("Best,", `${URL_}\n\nBest,`) }, factsText, lead.hotel.name, opts)).toMatch(/sheet link/);
  });
});

describe("draftOutreach with a day sheet", () => {
  const lead = seedLeads.find((l) => sellingSpans(sheetOf(l).rows).length > 0)!;
  const sheet = sheetOf(lead);
  const template = () => templateOutreach(lead, gm, sender, { sheet, sheetUrl: URL_ });

  it("passes the sheet facts and URL to the model and accepts a valid draft", async () => {
    const t = template();
    const llm = fakeLlm({ subject: t.subject, body: t.body.replace("Which of those", "So, which of those"), linkedinNote: t.linkedinNote });
    const d = await draftOutreach(lead, gm, sender, { llm, sheet, sheetUrl: URL_ });
    expect(d.generatedBy).toBe("claude");
    const req = llm.requests[0];
    expect(req.prompt).toContain(URL_);
    expect(req.prompt).toContain(JSON.stringify(sheet.facts[0]));
    expect(req.prompt).toContain('"daySheet":{');
    expect(req.system).toContain("I put your daytime hours on one page:");
    expect(req.system).toContain("60 to 110 words");
    for (const p of BANNED_PHRASES) expect(req.system).toContain(p);
    expect(req.system).toMatch(/commission/);
  });

  it.each<readonly [string, (b: string) => string]>([
    ["a banned word", (b: string) => b.replace("Which of those", "To unlock value, which of those")],
    ["an exclamation mark", (b: string) => b.replace("Which of those", "Exciting! Which of those")],
    ["a missing link", (b: string) => b.replace(`\n${URL_}`, "")],
    ["a demand claim", (b: string) => b.replace("Which of those", "Demand is high. Which of those")],
    ...LABELS.map((l) => [`naming the supplier (${l})`, (b: string) => b.replace("Which of those", `Nappr gets you through ${l} today. Which of those`)] as const),
  ])("falls back to the sheet template on %s", async (_label, edit) => {
    const t = template();
    const llm = fakeLlm({ subject: t.subject, body: edit(t.body), linkedinNote: t.linkedinNote });
    const d = await draftOutreach(lead, gm, sender, { llm, sheet, sheetUrl: URL_ });
    expect(d.generatedBy).toBe("template");
    expect(d.body).toBe(t.body);
  });

  it("gives the model the writing tips, with or without a sheet, after the rules", async () => {
    for (const extra of [{}, { sheet, sheetUrl: URL_ }]) {
      const llm = fakeLlm(null);
      await draftOutreach(lead, gm, sender, { llm, ...extra });
      const { system } = llm.requests[0];
      expect(system.endsWith(WRITING_TIPS)).toBe(true);
      expect(system.indexOf("Rules:")).toBeLessThan(system.indexOf(WRITING_TIPS));
    }
  });

  it("every template follows the layout the tips ask for: greeting alone, Best, then the signature", () => {
    for (const lead of seedLeads.slice(0, 40)) {
      for (const extra of [{}, { sheet: sheetOf(lead) }]) {
        const d = templateOutreach(lead, gm, fullSender, extra);
        const paragraphs = d.body.split("\n\n");
        expect(paragraphs[0]).toBe("Hi Rowan,");
        expect(paragraphs.at(-1)!.startsWith("Best,\nJared Lerner\n")).toBe(true);
        expect(d.body).not.toMatch(/\b(today|currently|right now)\b/i);
      }
    }
  });

  it("without a sheet the prompt carries no day sheet and keeps the old limits", async () => {
    const llm = fakeLlm(null);
    await draftOutreach(netNew, gm, sender, { llm });
    expect(llm.requests[0].prompt).toContain('"daySheet":null');
    expect(llm.requests[0].system).toContain(`${BODY_MIN_WORDS} to ${BODY_MAX_WORDS} words`);
    // The lead is on Dayuse only: no other site's name has any reason to be in the prompt.
    for (const label of LABELS.filter((l) => l !== PLATFORMS.dayuse.label)) expect(llm.requests[0].prompt).not.toContain(label);
  });
});

describe("tonight's rate as a public price fact", () => {
  const night = { date: "2026-12-11", lowest: 356, lowestSite: "Vio.com", currency: "USD", sites: 9, url: "https://www.google.com/travel/hotels/entity/x", capturedAt: AT };
  const [priced] = leadsFor([{ ...netNew.hotel, overnight: night }]);

  it("states two dated dollar prices, never a percentage, and passes the tone rules", () => {
    const sentence = tonightSentence(dayRatio(priced.hotel)!);
    expect(sentence).toBe(
      "Dayuse lists your 10am to 4pm day room at $89 on December 11; the lowest nightly rate Google Hotels showed for that night was $356 before taxes.",
    );
    expect(toneProblem(sentence)).toBeUndefined();
  });

  it("is given to the model only when both prices exist, with the rule to keep it in dollars", async () => {
    const llm = fakeLlm(null);
    await draftOutreach(priced, gm, sender, { llm });
    expect(llm.requests[0].prompt).toContain('"tonightsRate":{"sentence":"Dayuse lists your 10am to 4pm day room at $89');
    expect(llm.requests[0].system).toMatch(/tonightsRate.*Never turn it into a percentage/);
    const plain = fakeLlm(null);
    await draftOutreach(netNew, gm, sender, { llm: plain });
    expect(plain.requests[0].prompt).toContain('"tonightsRate":null');
  });

  it("a draft that uses it passes the checker; the same fact as a percentage does not", async () => {
    const sentence = tonightSentence(dayRatio(priced.hotel)!);
    const base = claudeDraft(priced);
    // In place of the benefit line, so the body stays inside the word range.
    const body = base.body.replace(/You would decide[^\n]*single point of contact\./, sentence);
    expect(body).toContain(sentence);
    const llm = fakeLlm({ ...base, body });
    const d = await draftOutreach(priced, gm, sender, { llm });
    expect(d.generatedBy).toBe("claude");
    expect(d.body).toContain("$356 before taxes");

    const asShare = body.replace(sentence, "Your day room on Dayuse is priced at 25% of your overnight rate.");
    const factsText = llm.requests[0].prompt;
    expect(draftProblem({ ...base, body: asShare }, factsText, priced.hotel.name)).toBe("commission terms");
  });
});
