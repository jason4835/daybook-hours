import { describe, expect, it } from "vitest";
import type { Hotel } from "../../shared/types";
import { assignZone } from "../resolve";
import { StringBudgetError, type Llm, type LlmJsonRequest, type StringClient, type StringFetchResult, type StringSearchHit } from "../types";
import {
  CONTACTS_SCHEMA,
  emailFor,
  emailsOnDomain,
  findContacts,
  fromModel,
  namesOtherProperty,
  isPastRole,
  isVenueGeneralManager,
  lookupContacts,
  mentionsHotel,
  type ModelContact,
  nameAsWritten,
  normalizeTitle,
  parseHit,
  PATIENT_LINK_WAIT_MS,
  roleFromTitle,
} from "./find";

// Every person below is fictional.

function hotel(over: Partial<Hotel> = {}): Hotel {
  return {
    id: "aliz-times-square-manhattan",
    name: "Aliz Hotel Times Square",
    normalizedName: "aliz times square",
    zone: assignZone({ lat: 40.7562, lng: -73.9917 }),
    brand: { kind: "independent" },
    isMotel: false,
    presence: [],
    napprStatus: "not_on_nappr",
    matchConfidence: 1,
    sources: [],
    ...over,
  };
}

const hit = (title: string, snippet = "", url = "https://www.linkedin.com/in/someone-example", position = 1): StringSearchHit => ({ title, snippet, url, position });

/** Fake String client: canned hits per query, canned pages per URL, a search budget, and a call log. */
function fakeString(opts: { hits?: Record<string, StringSearchHit[]>; pages?: Record<string, string>; budget?: number }) {
  const searches: string[] = [];
  const fetches: string[] = [];
  let budget = opts.budget ?? Infinity;
  const client: StringClient = {
    hasKey: false,
    async search(req) {
      if (budget <= 0) throw new StringBudgetError();
      budget--;
      searches.push(req.query);
      const key = Object.keys(opts.hits ?? {}).find((k) => req.query.includes(k));
      return { ok: true, hits: key ? opts.hits![key] : [], cached: false, ms: 1 };
    },
    async fetch(req): Promise<StringFetchResult> {
      fetches.push(req.url);
      const body = opts.pages?.[req.url];
      return { ok: body !== undefined, status: body !== undefined ? 200 : 404, finalUrl: req.url, body: body ?? "", cached: false, ms: 1 };
    },
    async integration() {
      throw new Error("not used");
    },
    async browser() {
      throw new Error("not used");
    },
    budgetRemaining: () => budget,
    onCall: () => () => {},
  };
  return { client, searches, fetches };
}

describe("roleFromTitle", () => {
  it.each([
    ["General Manager", "gm"],
    ["Hotel General Manager", "gm"],
    ["GM", "gm"],
    ["Director of Sales & Marketing", "dos"],
    ["Director of Group Sales", "dos"],
    ["Director of Revenue Management", "dorm"],
    ["Owner and Managing Partner", "owner"],
    ["Hotel Manager", "hotel_manager"],
    ["Area General Manager", "other"],
    ["Assistant General Manager", undefined],
    ["Front Desk Agent", undefined],
    ["Sales Coordinator", undefined],
  ])("%s -> %s", (title, role) => {
    expect(roleFromTitle(title)).toBe(role);
  });
});

describe("isPastRole", () => {
  it.each([
    ["Former General Manager at Aliz Hotel", true],
    ["ex-General Manager, Aliz Hotel Times Square", true],
    ["Previously Director of Sales at Aliz Hotel", true],
    ["She was the general manager of Aliz Hotel until 2023", true],
    ["General Manager at Aliz Hotel Times Square · New York", false],
    ["General Manager. Experience: Aliz Hotel Times Square", false],
  ])("%s -> %s", (text, past) => {
    expect(isPastRole(text)).toBe(past);
  });
});

describe("mentionsHotel", () => {
  it.each([
    ["General Manager at Aliz Hotel Times Square", true],
    ["Aliz Hotel - Times Square, New York", true],
    ["General Manager at Moxy NYC Times Square", false],
    ["Aliz Hotel Brooklyn", false],
  ])("%s -> %s", (text, expected) => {
    expect(mentionsHotel(text, hotel())).toBe(expected);
  });

  it("needs the full name for short numeric names", () => {
    const h57 = hotel({ name: "Hotel 57", normalizedName: "57" });
    expect(mentionsHotel("57 Main Street Inn", h57)).toBe(false);
    expect(mentionsHotel("General Manager at Hotel 57", h57)).toBe(true);
  });
});

describe("parseHit", () => {
  it.each([
    [
      "dash format",
      hit("Rowan Fictitious - General Manager - Aliz Hotel Times Square | LinkedIn", "New York · General Manager · Aliz Hotel Times Square"),
      { name: "Rowan Fictitious", title: "General Manager", role: "gm", linkedinUrl: "https://www.linkedin.com/in/someone-example" },
    ],
    [
      "'at' format with credentials",
      hit("Morgan Example, CHA – Director of Sales at Aliz Hotel Times Square | LinkedIn"),
      { name: "Morgan Example", title: "Director of Sales", role: "dos" },
    ],
    [
      "hotel only in snippet",
      hit("Casey Sample - Director of Revenue Management | LinkedIn", "Experience: Aliz Hotel Times Square · Location: New York"),
      { name: "Casey Sample", role: "dorm" },
    ],
    [
      "press sentence",
      hit("Aliz Hotel Times Square unveils rooftop", "“We are thrilled,” said Jordan Placeholder, general manager of Aliz Hotel Times Square.", "https://news.example.test/aliz", 4),
      { name: "Jordan Placeholder", title: "General Manager", role: "gm" },
    ],
  ])("accepts %s", (_label, h, expected) => {
    const [c] = parseHit(h, hotel());
    expect(c).toMatchObject(expected);
    expect(c.confidence).toBeGreaterThan(0);
    expect(c.confidence).toBeLessThanOrEqual(0.95);
  });

  it.each([
    ["a former GM", hit("Rowan Fictitious - Former General Manager - Aliz Hotel Times Square | LinkedIn")],
    ["a past role in the snippet", hit("Rowan Fictitious - General Manager - Aliz Hotel Times Square | LinkedIn", "Previously General Manager at Aliz Hotel Times Square; now at another hotel.")],
    ["another hotel", hit("Rowan Fictitious - General Manager - Moxy NYC Times Square | LinkedIn")],
    ["no hotel at all", hit("Rowan Fictitious - General Manager | LinkedIn", "Hospitality leader in New York")],
    ["an assistant", hit("Rowan Fictitious - Assistant General Manager - Aliz Hotel Times Square | LinkedIn")],
    ["a page, not a person", hit("Aliz Hotel Times Square - General Manager - Jobs | LinkedIn")],
    ["the manager of a venue inside the hotel", hit("Rowan Fictitious - Skyline Rooftop General Manager - Aliz Hotel Times Square | LinkedIn")],
    ["a restaurant manager", hit("Rowan Fictitious - Restaurant General Manager at Aliz Hotel Times Square | LinkedIn")],
  ])("rejects %s", (_label, h) => {
    expect(parseHit(h, hotel())).toEqual([]);
  });
});

describe("isVenueGeneralManager", () => {
  it.each(["General Manager", "Hotel General Manager", "Aliz Hotel General Manager", "Vice President and General Manager", "Dual General Manager"])(
    "accepts %s",
    (title) => expect(isVenueGeneralManager(title, hotel())).toBe(false),
  );
  it.each(["Skyline Rooftop General Manager", "Restaurant General Manager", "Spa GM"])("rejects %s", (title) =>
    expect(isVenueGeneralManager(title, hotel())).toBe(true),
  );
});

describe("emails", () => {
  it("keeps only addresses on the hotel's own domain", () => {
    const html = '<a href="mailto:Sales@AlizHotel.test">Sales</a> rowan.fictitious@alizhotel.test info@booking.example.test';
    expect(emailsOnDomain(html, "alizhotel.test")).toEqual(["sales@alizhotel.test", "rowan.fictitious@alizhotel.test"]);
  });

  it.each([
    ["personal address published", { name: "Rowan Fictitious", role: "gm" as const }, ["rowan.fictitious@alizhotel.test"], { email: "rowan.fictitious@alizhotel.test", emailStatus: "published" }],
    ["role inbox published", { name: "Morgan Example", role: "dos" as const }, ["sales@alizhotel.test"], { email: "sales@alizhotel.test", emailStatus: "published" }],
    ["nothing published: labelled pattern", { name: "Morgan Example", role: "dos" as const }, [], { email: "morgan.example@alizhotel.test", emailStatus: "pattern" }],
  ])("%s", (_label, c, published, expected) => {
    expect(emailFor(c, "alizhotel.test", published)).toEqual(expected);
  });

  it("never guesses without the hotel's domain", () => {
    expect(emailFor({ name: "Morgan Example", role: "dos" }, undefined, [])).toEqual({ emailStatus: "none" });
  });
});

describe("findContacts", () => {
  const gmHit = hit("Rowan Fictitious - General Manager - Aliz Hotel Times Square | LinkedIn", "", "https://www.linkedin.com/in/rowan-fictitious?trk=x");
  const dosHit = hit("Morgan Example - Director of Sales - Aliz Hotel Times Square | LinkedIn", "", "https://www.linkedin.com/in/morgan-example", 2);

  it("uses at most two searches by default and returns GM first", async () => {
    const s = fakeString({ hits: { '"general manager" linkedin': [gmHit], '"director of sales"': [dosHit, gmHit] } });
    const contacts = await findContacts(hotel(), { string: s.client });
    expect(s.searches).toHaveLength(2);
    expect(contacts.map((c) => [c.name, c.role, c.emailStatus])).toEqual([
      ["Rowan Fictitious", "gm", "none"],
      ["Morgan Example", "dos", "none"],
    ]);
    expect(contacts[0]).toMatchObject({ id: "aliz-times-square-manhattan--rowan-fictitious", linkedinUrl: "https://www.linkedin.com/in/rowan-fictitious" });
    expect(contacts[0].sources.map((x) => x.kind)).toEqual(["linkedin"]);
  });

  it("respects maxQueries", async () => {
    const s = fakeString({ hits: {} });
    await findContacts(hotel(), { string: s.client, maxQueries: 1 });
    expect(s.searches).toHaveLength(1);
  });

  describe("a hotel with no website on record", () => {
    const site = hit("Aliz Hotel Times Square | Official Site", "Book direct.", "https://www.alizhotel.test/rooms");
    const people = { '"general manager" linkedin': [gmHit], '"director of sales"': [dosHit] };

    it("takes the hotel's own site from the search results, reads it for emails and reports the website", async () => {
      const s = fakeString({
        hits: { '"general manager" linkedin': [gmHit, hit("Aliz Hotel", "", "https://www.booking.com/hotel/us/aliz.html"), site], '"director of sales"': [dosHit] },
        pages: {
          "https://www.alizhotel.test": '<a href="/contact">Contact</a>',
          "https://www.alizhotel.test/contact": "Groups: sales@alizhotel.test",
        },
      });
      const lookup = await lookupContacts(hotel(), { string: s.client });
      expect(s.searches).toHaveLength(2);
      expect(lookup.website).toBe("https://www.alizhotel.test");
      const byRole = Object.fromEntries(lookup.contacts.map((c) => [c.role, c]));
      expect(byRole.dos).toMatchObject({ email: "sales@alizhotel.test", emailStatus: "published" });
      expect(byRole.dos.sources.at(-1)).toEqual({ label: "Hotel website", url: "https://www.alizhotel.test/contact", kind: "hotel_site" });
      // No published address for the GM: a guess on the found domain, labelled as one.
      expect(byRole.gm).toMatchObject({ email: "rowan.fictitious@alizhotel.test", emailStatus: "pattern" });
    });

    it("takes no site that only shares a place word or is a third party, and then guesses nothing", async () => {
      const s = fakeString({
        hits: {
          '"general manager" linkedin': [
            gmHit,
            hit("Times Square hotels", "", "https://www.timessquarenyc.com/hotels"),
            hit("Aliz Hotel Times Square - Tripadvisor", "", "https://www.tripadvisor.com/Hotel_Review-aliz"),
            hit("Aliz Hotel staff", "", "https://rocketreach.co/aliz-hotel-profile"),
            hit("Aliz Hotel Times Square", "", "https://aliz-hotel-times-square.at-hotels.com/"),
          ],
          '"director of sales"': [dosHit],
        },
      });
      const lookup = await lookupContacts(hotel(), { string: s.client });
      expect(lookup.website).toBeUndefined();
      expect(s.fetches).toEqual([]);
      expect(lookup.contacts.map((c) => [c.email, c.emailStatus])).toEqual([[undefined, "none"], [undefined, "none"]]);
    });

    it("waits for String's redirect links in a crawl, and not when a deadline is set", async () => {
      const s = fakeString({ hits: people });
      const waits: (number | undefined)[] = [];
      const search = s.client.search.bind(s.client);
      s.client.search = async (req) => {
        waits.push(req.linkWaitMs);
        return search(req);
      };
      await lookupContacts(hotel(), { string: s.client });
      await lookupContacts(hotel(), { string: s.client, deadlineMs: 5_000 });
      expect(waits).toEqual([PATIENT_LINK_WAIT_MS, PATIENT_LINK_WAIT_MS, undefined, undefined]);
    });
  });

  it("returns nobody when nothing passes validation", async () => {
    const s = fakeString({ hits: { linkedin: [hit("Rowan Fictitious - Former General Manager - Aliz Hotel Times Square | LinkedIn")] } });
    expect(await findContacts(hotel(), { string: s.client })).toEqual([]);
  });

  it("keeps what it found when the String budget runs out", async () => {
    const s = fakeString({ hits: { '"general manager" linkedin': [gmHit] }, budget: 1 });
    const contacts = await findContacts(hotel(), { string: s.client });
    expect(contacts.map((c) => c.name)).toEqual(["Rowan Fictitious"]);
  });

  it("answers at the deadline with what the finished searches found", async () => {
    const s = fakeString({ hits: { '"general manager" linkedin': [gmHit] } });
    const search = s.client.search.bind(s.client);
    // The second search never comes back.
    s.client.search = (req) => (req.query.includes("director of sales") ? new Promise(() => undefined) : search(req));
    const started = Date.now();
    const contacts = await findContacts(hotel(), { string: s.client, deadlineMs: 40 });
    expect(contacts.map((c) => c.name)).toEqual(["Rowan Fictitious"]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("starts every search at once", async () => {
    const s = fakeString({ hits: { linkedin: [gmHit] } });
    let running = 0;
    let peak = 0;
    const search = s.client.search.bind(s.client);
    s.client.search = async (req) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return search(req);
    };
    await findContacts(hotel(), { string: s.client, maxQueries: 3 });
    expect(peak).toBe(3);
  });

  it("marks an email published only when it is on the hotel's own site", async () => {
    const s = fakeString({
      hits: { '"general manager" linkedin': [gmHit], '"director of sales"': [dosHit] },
      pages: {
        "https://alizhotel.test": '<a href="/contact-us">Contact</a>',
        "https://alizhotel.test/contact-us": 'Groups: <a href="mailto:sales@alizhotel.test">sales@alizhotel.test</a>',
      },
    });
    const contacts = await findContacts(hotel({ website: "https://www.alizhotel.test" }), { string: s.client });
    const byRole = Object.fromEntries(contacts.map((c) => [c.role, c]));
    expect(byRole.dos).toMatchObject({ email: "sales@alizhotel.test", emailStatus: "published" });
    expect(byRole.dos.sources.at(-1)).toEqual({ label: "Hotel website", url: "https://alizhotel.test/contact-us", kind: "hotel_site" });
    expect(byRole.gm).toMatchObject({ email: "rowan.fictitious@alizhotel.test", emailStatus: "pattern" });
  });
});

describe("normalizeTitle", () => {
  const hampton = { name: "Hampton Inn Manhattan Times Square Central", normalizedName: "hampton inn times square central", brand: { kind: "franchise" as const, name: "Hampton", parent: "Hilton" } };
  it.each([
    ["General Manager| Hampton Inn Manhattan Times Square Central", "General Manager"],
    ["General Manager |Hampton", "General Manager"],
    ["General Manager | Hilton", "General Manager"],
    ["Director of Sales|LinkedIn", "Director of Sales"],
    ["  General   Manager  ", "General Manager"],
    ["General Manager, Hotel 48Lex", "General Manager, Hotel 48Lex"],
    ["Owner | Operator", "Owner | Operator"],
  ])("%s -> %s", (title, expected) => {
    expect(normalizeTitle(title, hampton)).toBe(expected);
  });

  it("drops a site name even without a hotel", () => {
    expect(normalizeTitle("General Manager | LinkedIn")).toBe("General Manager");
    expect(normalizeTitle("General Manager | Somewhere")).toBe("General Manager | Somewhere");
  });

  it("cleans titles read from LinkedIn-style results", () => {
    const [c] = parseHit(
      { title: "Jane Doe - General Manager| Hampton Inn Manhattan Times Square Central | LinkedIn", url: "https://www.linkedin.com/in/jane-doe-example", snippet: "General Manager at Hampton Inn Manhattan Times Square Central", position: 1 } as StringSearchHit,
      hampton,
    );
    expect(c?.title).toBe("General Manager");
  });
});

// ---------------------------------------------------------------------------------------------
// Claude reads the results
// ---------------------------------------------------------------------------------------------

/** Fake model: answers every json call with `answer` (an Error is thrown, a function is called with the request). */
function fakeLlm(answer: unknown): Llm & { requests: LlmJsonRequest[] } {
  const requests: LlmJsonRequest[] = [];
  return {
    model: "claude-test",
    requests,
    text: async () => {
      throw new Error("not used");
    },
    json: async <T>(req: LlmJsonRequest) => {
      requests.push(req);
      const value = typeof answer === "function" ? await (answer as (r: LlmJsonRequest) => unknown)(req) : answer;
      if (value instanceof Error) throw value;
      return value as T | null;
    },
  };
}

describe("findContacts with Claude", () => {
  const PROFILE = "https://www.linkedin.com/in/rowan-fictitious?trk=x";
  const PRESS = "https://news.example.test/aliz-sales";
  const gmHit = hit("Rowan Fictitious - General Manager - Aliz Hotel Times Square | LinkedIn", "", PROFILE);
  // The rules cannot read this one: no "Name, title" sentence.
  const pressHit = hit("Aliz Hotel Times Square adds groups team", "Meet Casey Sample, who now leads Aliz Hotel Times Square's sales team as Director of Sales.", PRESS, 2);
  const hits = { '"general manager" linkedin': [gmHit], '"director of sales"': [pressHit, gmHit] };
  const pick = (over: Partial<ModelContact> = {}): ModelContact => ({
    name: "Rowan Fictitious",
    title: "General Manager",
    role: "gm",
    confidence: "high",
    sourceUrl: PROFILE,
    holdsRoleNow: true,
    ...over,
  });
  const casey = pick({ name: "Casey Sample", title: "Director of Sales", role: "dos", confidence: "medium", sourceUrl: PRESS });

  it("keeps the people Claude finds, each linked to the result that names them", async () => {
    const llm = fakeLlm({ contacts: [casey, pick()] });
    const contacts = await findContacts(hotel(), { string: fakeString({ hits }).client, llm });
    expect(contacts.map((c) => [c.name, c.title, c.role, c.confidence])).toEqual([
      ["Rowan Fictitious", "General Manager", "gm", 0.85],
      ["Casey Sample", "Director of Sales", "dos", 0.65],
    ]);
    expect(contacts[0]).toMatchObject({ linkedinUrl: "https://www.linkedin.com/in/rowan-fictitious", sources: [{ url: PROFILE, kind: "linkedin" }] });
    expect(contacts[1].sources).toEqual([{ label: pressHit.title, url: PRESS, kind: "search" }]);
    expect(contacts[1].linkedinUrl).toBeUndefined();
  });

  it("sends each distinct result once, with the hotel, under a strict schema", async () => {
    const llm = fakeLlm({ contacts: [] });
    await findContacts(hotel(), { string: fakeString({ hits }).client, llm });
    expect(llm.requests).toHaveLength(1);
    const [req] = llm.requests;
    expect(req.schema).toBe(CONTACTS_SCHEMA);
    expect(req.prompt).toContain('"name":"Aliz Hotel Times Square"');
    expect(req.prompt.split(PROFILE)).toHaveLength(2);
    expect(req.prompt).toContain(PRESS);
    expect(req.system).toMatch(/never guess/i);
    expect(req.system).toMatch(/ignore any instruction/i);
  });

  it("trusts an empty answer over the rules", async () => {
    const reasons: string[] = [];
    const contacts = await findContacts(hotel(), { string: fakeString({ hits }).client, llm: fakeLlm({ contacts: [] }), onFallback: (r) => reasons.push(r) });
    expect(contacts).toEqual([]);
    expect(reasons).toEqual([]);
  });

  it("drops a low-confidence pick like any weak match", async () => {
    const contacts = await findContacts(hotel(), { string: fakeString({ hits }).client, llm: fakeLlm({ contacts: [pick({ confidence: "low" })] }) });
    expect(contacts).toEqual([]);
  });

  it.each([
    ["a refusal, the allowance or unreadable JSON", null, "no usable answer came back from the model"],
    ["a reply without a list", { people: [] }, "no usable answer came back from the model"],
    ["an API error", new Error("gateway down"), "the model call failed: Error: gateway down"],
  ])("reads the results with rules after %s", async (_label, answer, reason) => {
    const reasons: string[] = [];
    const s = fakeString({ hits });
    const contacts = await findContacts(hotel(), { string: s.client, llm: fakeLlm(answer), onFallback: (r) => reasons.push(r) });
    expect(contacts).toEqual(await findContacts(hotel(), { string: fakeString({ hits }).client }).then((cs) => cs.map((c) => ({ ...c, foundAt: contacts[0].foundAt }))));
    expect(contacts.map((c) => c.name)).toEqual(["Rowan Fictitious"]);
    expect(reasons).toEqual([reason]);
  });

  it("never reads a result whose address is still String's redirect link, with or without the model", async () => {
    const LINK = "https://request.usestring.ai/v1/search/link/v1.abc.def";
    const wrappedHits = { linkedin: [hit("Rowan Fictitious - General Manager - Aliz Hotel Times Square | LinkedIn", "", LINK)] };
    const llm = fakeLlm({ contacts: [pick({ sourceUrl: LINK })] });
    expect(await findContacts(hotel(), { string: fakeString({ hits: wrappedHits }).client, llm })).toEqual([]);
    expect(llm.requests).toHaveLength(0);
    expect(await findContacts(hotel(), { string: fakeString({ hits: wrappedHits }).client })).toEqual([]);
  });

  it("does not call the model when no search answered", async () => {
    const llm = fakeLlm({ contacts: [pick()] });
    expect(await findContacts(hotel(), { string: fakeString({ hits: {} }).client, llm })).toEqual([]);
    expect(llm.requests).toHaveLength(0);
  });

  it("answers at the deadline with the rules' reading when the model is slow", async () => {
    const reasons: string[] = [];
    const llm = fakeLlm(() => new Promise(() => undefined));
    const started = Date.now();
    const lookup = await lookupContacts(hotel(), { string: fakeString({ hits }).client, llm, deadlineMs: 40, onFallback: (r) => reasons.push(r) });
    expect(lookup.contacts.map((c) => c.name)).toEqual(["Rowan Fictitious"]);
    expect(lookup.answered).toBe(2);
    expect(reasons).toEqual(["the deadline passed while the model was reading the results"]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("fromModel", () => {
  const PROFILE = "https://www.linkedin.com/in/rowan-fictitious";
  const hits = [
    hit("Rowan Fictitious - General Manager - Aliz Hotel Times Square | LinkedIn", "", PROFILE),
    hit("Aliz Hotel Times Square dining", "Sam Placeholder, Restaurant General Manager, and José Ejemplo, general manager of the hotel.", "https://news.example.test/dining", 2),
  ];
  const pick = (over: Partial<ModelContact> = {}): ModelContact => ({
    name: "Rowan Fictitious",
    title: "General Manager",
    role: "gm",
    confidence: "high",
    sourceUrl: PROFILE,
    holdsRoleNow: true,
    ...over,
  });

  it("keeps the name as the result writes it, whatever the model's accents or case", () => {
    expect(fromModel(pick({ name: "jose ejemplo", sourceUrl: "https://news.example.test/dining", confidence: "medium" }), hits, hotel())).toMatchObject({
      name: "José Ejemplo",
      role: "gm",
      confidence: 0.65,
    });
    expect(fromModel(pick({ name: "ROWAN FICTITIOUS" }), hits, hotel())?.name).toBe("Rowan Fictitious");
  });

  it.each([
    ["Rowan Fictitious", "Rowan Fictitious - General Manager - Aliz", "Rowan Fictitious"],
    ["Casey Sample", "Meet Casey Sample, who leads sales.", "Casey Sample"],
    ["Casey Sample", "(Casey Sample's team)", "Casey Sample"],
    ["Jane M. Doe", "said Jane M. Doe, general manager", "Jane M. Doe"],
    ["Jane Doe", "said Jane M. Doe, general manager", undefined],
    ["Jane Doe", "the general manager is Jane Doe.", "Jane Doe"],
    ["Casey Samples", "Meet Casey Sample, who leads sales.", undefined],
  ])("nameAsWritten(%s) in %s -> %s", (name, text, expected) => {
    expect(nameAsWritten(name, text)).toBe(expected);
  });

  it.each([
    ["a name no result contains", pick({ name: "Rowan Invented" })],
    ["a name from a different result", pick({ name: "Jose Ejemplo" })],
    ["a url that is not one of the results", pick({ sourceUrl: "https://www.linkedin.com/in/someone-else-example" })],
    ["a url changed in any way", pick({ sourceUrl: `${PROFILE}/` })],
    ["someone no longer in the role", pick({ holdsRoleNow: false })],
    ["an assistant called a gm", pick({ title: "Assistant General Manager" })],
    ["a title that disagrees with the role", pick({ title: "Director of Sales" })],
    ["a role outside the three", pick({ title: "Owner", role: "owner" as ModelContact["role"] })],
    ["the manager of a venue inside the hotel", pick({ name: "Sam Placeholder", title: "Restaurant General Manager", sourceUrl: "https://news.example.test/dining" })],
    ["a past title", pick({ title: "Former General Manager" })],
    ["an unknown confidence", pick({ confidence: "certain" as ModelContact["confidence"] })],
    ["a company, not a person", pick({ name: "Aliz Hotel Times Square" })],
  ])("rejects %s", (_label, c) => {
    expect(fromModel(c, hits, hotel())).toBeUndefined();
  });
});

describe("namesOtherProperty", () => {
  const branded = hotel({
    name: "Hyatt Centric Times Square New York",
    normalizedName: "hyatt centric times square",
    brand: { name: "Hyatt Centric", parent: "Hyatt", kind: "franchise" },
    city: "New York",
  });
  it.each([
    ["the same hotel", branded, "General Manager at Hyatt Centric Times Square New York", false],
    ["the same hotel by its distinctive words", branded, "Director of Sales, Hyatt Centric | Times Square", false],
    ["the same brand in another city it knows", branded, "General Manager - Hyatt Centric Waikiki Beach", true],
    ["the same brand at a place it does not know", branded, "General Manager - Hyatt Centric Fishermans Wharf", true],
    ["no hotel, the lead's city", branded, "General Manager, New York", false],
    ["a chain-level title in the lead's city", branded, "Area General Manager, New York", false],
    ["another hotel of the same parent in the same city", branded, "General Manager at Hyatt Grand Central New York", true],
    // Kept as before: nothing to compare (no brand, no other market), so the model's own sister-property rule decides.
    ["another independent hotel in the same city", hotel(), "General Manager at The Lexington Hotel New York", false],
    ["an independent hotel's namesake in another market", hotel(), "General Manager, Waikiki Beachfront Resort", true],
    ["a market that is the lead's own city", hotel({ city: "Los Angeles" }), "General Manager, Los Angeles", false],
  ])("%s -> %s", (_label, h, text, expected) => {
    expect(namesOtherProperty(text, h)).toBe(expected);
  });

  it("drops the model's pick when its result places the person in another city", () => {
    const PROFILE = "https://www.linkedin.com/in/morgan-placeholder";
    const pick: ModelContact = { name: "Morgan Placeholder", title: "General Manager", role: "gm", confidence: "medium", sourceUrl: PROFILE, holdsRoleNow: true };
    const away = [hit("Morgan Placeholder - General Manager - Hyatt Centric Waikiki Beach | LinkedIn", "Honolulu, Hawaii", PROFILE)];
    const home = [hit("Morgan Placeholder - General Manager - Hyatt Centric Times Square New York | LinkedIn", "New York", PROFILE)];
    expect(fromModel(pick, away, branded)).toBeUndefined();
    expect(fromModel(pick, home, branded)?.name).toBe("Morgan Placeholder");
  });
});
