import { describe, expect, it } from "vitest";
import type { Contact, Hotel } from "../../shared/types";
import { pickWebsite } from "../adapters/direct";
import { assignZone } from "../resolve";
import { createEmailFinder, EmailFinderStop, fillEmails, finderName, onHotelDomain, STRING_ENRICH_URL, stringEnrichFinder, type EmailFinder, type FoundEmail } from "./finder";

const KEY = "enrich-test-key";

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
    sources: [],
    ...over,
  } as Hotel;
}

function contact(name: string, over: Partial<Contact> = {}): Contact {
  return {
    id: `aliz--${name.toLowerCase().replace(/\s+/g, "-")}`,
    name,
    title: "General Manager",
    role: "gm",
    emailStatus: "none",
    confidence: 0.85,
    sources: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/someone-example", kind: "linkedin" }],
    foundAt: "2026-12-12T00:00:00.000Z",
    ...over,
  };
}

/** A finder with canned answers by last name, and a log of what it was asked. */
function fakeFinder(answers: Record<string, FoundEmail | null | Error>): EmailFinder & { asked: Parameters<EmailFinder["find"]>[0][] } {
  const asked: Parameters<EmailFinder["find"]>[0][] = [];
  return {
    name: "String Enrich",
    asked,
    async find(person) {
      asked.push(person);
      const answer = answers[person.lastName] ?? null;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

function fakeFetch(answer: Response | Error) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch;
  return { impl, sent };
}

function fakeFetchSeq(answers: (Response | Error)[]) {
  const sent: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} });
    const answer = answers[Math.min(sent.length - 1, answers.length - 1)];
    if (answer instanceof Error) throw answer;
    return answer.clone();
  }) as typeof fetch;
  return { impl, sent };
}

const enrichAnswer = (emails: unknown, status = 200) =>
  new Response(JSON.stringify(status === 200 ? { ok: true, data: { person: {}, emails, notes: [] }, meta: { cached: false } } : { ok: false, error: { code: "x" } }), {
    status,
    headers: { "content-type": "application/json" },
  });

const person = { firstName: "Rowan", lastName: "Fictitious", domain: "alizhotel.test", company: "Aliz Hotel" };

describe("stringEnrichFinder", () => {
  it("asks by LinkedIn profile when one is known, work addresses only, with the key in a header and never in the URL or body", async () => {
    const { impl, sent } = fakeFetch(enrichAnswer([{ address: "Rowan.Fictitious@AlizHotel.test", kind: "work", source: "pattern", confidence: 0.91, verified: true }]));
    const found = await stringEnrichFinder(KEY, impl).find({ ...person, linkedinUrl: "https://www.linkedin.com/in/rowan-fictitious" });
    expect(found).toEqual({ email: "rowan.fictitious@alizhotel.test", verified: true, score: 91, seenAt: [] });
    expect(sent[0].url).toBe(STRING_ENRICH_URL);
    expect(sent[0].url).not.toContain(KEY);
    expect(sent[0].headers.Authorization).toBe(`Bearer ${KEY}`);
  });

  it("sends the profile URL when known, else the name and employer", async () => {
    const withUrl = fakeFetchSeq([enrichAnswer([])]);
    await stringEnrichFinder(KEY, withUrl.impl).find({ ...person, linkedinUrl: "https://www.linkedin.com/in/rowan-fictitious" });
    expect(JSON.parse(String(withUrl.sent[0].init.body))).toEqual({ linkedin_url: "https://www.linkedin.com/in/rowan-fictitious", personal: false });
    const byName = fakeFetchSeq([enrichAnswer([])]);
    expect(await stringEnrichFinder(KEY, byName.impl).find(person)).toBeNull();
    const body = String(byName.sent[0].init.body);
    expect(JSON.parse(body)).toEqual({ name: "Rowan Fictitious", company: "Aliz Hotel", personal: false });
    expect(body).not.toContain(KEY);
  });

  it("prefers the hotel's own domain, then a verified address, then String's confidence; skips personal and malformed ones", async () => {
    const { impl } = fakeFetch(
      enrichAnswer([
        { address: "rowan@mail.test", kind: "personal", verified: true, confidence: 0.99 },
        { address: "not an email", kind: "work", verified: true },
        { address: "rowan@otherfirm.test", kind: "work", verified: true, confidence: 0.98 },
        { address: "r.fictitious@alizhotel.test", kind: "work", verified: false, confidence: 0.9 },
        { address: "rowan.fictitious@alizhotel.test", kind: "work", verified: true, confidence: 0.6 },
      ]),
    );
    expect(await stringEnrichFinder(KEY, impl).find(person)).toEqual({ email: "rowan.fictitious@alizhotel.test", verified: true, score: 60, seenAt: [] });
  });

  it("an unverified address is returned as unverified; an empty answer is nothing", async () => {
    expect(await stringEnrichFinder(KEY, fakeFetch(enrichAnswer([{ address: "r@alizhotel.test", kind: "work", confidence: 0.5 }])).impl).find(person)).toEqual({
      email: "r@alizhotel.test",
      verified: false,
      score: 50,
      seenAt: [],
    });
    expect(await stringEnrichFinder(KEY, fakeFetch(enrichAnswer([])).impl).find(person)).toBeNull();
    for (const status of [400, 404, 422]) expect(await stringEnrichFinder(KEY, fakeFetch(enrichAnswer(null, status)).impl).find(person)).toBeNull();
  });

  it("reads an odd field as absent, and an answer that is not Enrich's shape as a reason to stop, never a crash", async () => {
    const ask = (body: string) => stringEnrichFinder(KEY, fakeFetch(new Response(body, { status: 200 })).impl).find(person);
    for (const body of ["null", "[]", "not json", "<html>Bad gateway</html>", JSON.stringify({ ok: false }), JSON.stringify({ ok: true })]) {
      expect(await ask(body).catch((e: unknown) => e)).toBeInstanceOf(EmailFinderStop);
    }
    expect(await ask(JSON.stringify({ ok: true, data: { emails: [null, { address: 7 }, { address: "r@alizhotel.test", confidence: "high", verified: "yes" }] } }))).toEqual({
      email: "r@alizhotel.test",
      verified: false,
      score: undefined,
      seenAt: [],
    });
  });

  it("retries once when the lookup failed, and stops if it fails again", async () => {
    const twice = fakeFetchSeq([enrichAnswer(null, 502), enrichAnswer([{ address: "r@alizhotel.test", kind: "work", verified: true }])]);
    expect((await stringEnrichFinder(KEY, twice.impl).find(person))?.verified).toBe(true);
    expect(twice.sent).toHaveLength(2);
    const failing = fakeFetchSeq([enrichAnswer(null, 502)]);
    expect(await stringEnrichFinder(KEY, failing.impl).find(person).catch((e: unknown) => e)).toBeInstanceOf(EmailFinderStop);
    expect(failing.sent).toHaveLength(2);
  });

  it.each([401, 403, 429, 503])("HTTP %s means stop asking", async (status) => {
    const error = await stringEnrichFinder(KEY, fakeFetch(enrichAnswer(null, status)).impl).find(person).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailFinderStop);
    expect(String((error as Error).message)).not.toContain(KEY);
  });

  it("is created only when a String Enrich key is set; a Hunter key alone does nothing", () => {
    expect(createEmailFinder({})).toBeNull();
    expect(createEmailFinder({ STRING_ENRICH_KEY: "  " })).toBeNull();
    expect(createEmailFinder({ HUNTER_API_KEY: "old" })).toBeNull();
    expect(createEmailFinder({ STRING_ENRICH_KEY: KEY })?.name).toBe("String Enrich");
  });
});

describe("finderName", () => {
  it("takes the first and last name, without credentials or suffixes", () => {
    expect(finderName("Rowan Fictitious")).toEqual({ firstName: "Rowan", lastName: "Fictitious" });
    expect(finderName("Rowan Q. Fictitious, CHA")).toEqual({ firstName: "Rowan", lastName: "Fictitious" });
    expect(finderName("Rowan Fictitious Jr.")).toEqual({ firstName: "Rowan", lastName: "Fictitious" });
    expect(finderName("Rowan")).toBeUndefined();
    expect(finderName("R. Fictitious")).toBeUndefined();
  });
});

describe("onHotelDomain", () => {
  it("with a website on record, only that domain counts", () => {
    const h = hotel({ website: "https://www.marriott.test/en-us/hotels/nycox" });
    expect(onHotelDomain("p@marriott.test", h)).toBe(true);
    expect(onHotelDomain("p@alizhotel.test", h)).toBe(false);
  });

  it("with none, the domain must carry a distinctive word of the hotel's name", () => {
    expect(onHotelDomain("r@alizhotel.test", hotel())).toBe(true);
    expect(onHotelDomain("r@timessquare.test", hotel())).toBe(false);
    expect(onHotelDomain("r@mail.test", hotel())).toBe(false);
    // A listed third-party site (a magazine's domain) never counts, even when it carries a word of the name.
    expect(pickWebsite([{ position: 1, title: "", snippet: "", url: "https://newyorker.com" }], hotel({ name: "New Yorker by Lotte Hotels" }))).toBeUndefined();
    expect(onHotelDomain("nonsense", hotel())).toBe(false);
  });
});

describe("fillEmails", () => {
  const verified: FoundEmail = { email: "rowan.fictitious@alizhotel.test", verified: true, score: 96, seenAt: ["https://press.example/aliz", "https://b.example/1", "https://c.example/2"] };

  it("a verified answer becomes the contact's email, with where it was seen", async () => {
    const finder = fakeFinder({ Fictitious: verified });
    const res = await fillEmails(hotel(), [contact("Rowan Fictitious", { email: "r.f@guess.test", emailStatus: "pattern" })], finder, { max: 5 });
    expect(res).toMatchObject({ asked: 1, found: 1, verified: 1 });
    expect(res.contacts[0]).toMatchObject({ email: "rowan.fictitious@alizhotel.test", emailStatus: "verified", emailCheckedBy: "String Enrich", emailScore: 96 });
    expect(res.contacts[0].sources.map((s) => s.url)).toEqual(["https://www.linkedin.com/in/someone-example", "https://press.example/aliz", "https://b.example/1"]);
    expect(finder.asked[0]).toEqual({
      firstName: "Rowan",
      lastName: "Fictitious",
      domain: undefined,
      company: "Aliz Hotel Times Square",
      linkedinUrl: "https://www.linkedin.com/in/someone-example",
    });
  });

  it("an unconfirmed answer is kept as an unverified address, never as verified", async () => {
    const res = await fillEmails(hotel(), [contact("Rowan Fictitious")], fakeFinder({ Fictitious: { ...verified, verified: false } }), { max: 5 });
    expect(res).toMatchObject({ asked: 1, found: 1, verified: 0 });
    expect(res.contacts[0]).toMatchObject({ email: "rowan.fictitious@alizhotel.test", emailStatus: "pattern", emailCheckedBy: "String Enrich" });
  });

  it("an address on some other company's domain is not used, and what the contact had stays", async () => {
    const before = contact("Rowan Fictitious", { email: "rowan.fictitious@alizhotel.test", emailStatus: "pattern" });
    const res = await fillEmails(hotel(), [before], fakeFinder({ Fictitious: { ...verified, email: "rowan@otherfirm.test" } }), { max: 5 });
    expect(res).toMatchObject({ asked: 1, found: 0, verified: 0 });
    expect(res.contacts[0]).toEqual({ ...before, emailCheckedBy: "String Enrich" });
  });

  it("asks nobody twice, nobody who already has a sendable address, and passes the known domain", async () => {
    const finder = fakeFinder({ Example: null });
    const contacts = [
      contact("Rowan Fictitious", { email: "sales@alizhotel.test", emailStatus: "published" }),
      contact("Avery Checked", { emailCheckedBy: "String Enrich" }),
      contact("Mononym"),
      contact("Morgan Example"),
    ];
    const res = await fillEmails(hotel({ website: "https://www.alizhotel.test" }), contacts, finder, { max: 5 });
    expect(finder.asked).toEqual([
      { firstName: "Morgan", lastName: "Example", domain: "alizhotel.test", company: "Aliz Hotel Times Square", linkedinUrl: "https://www.linkedin.com/in/someone-example" },
    ]);
    expect(res.contacts[3]).toMatchObject({ emailStatus: "none", emailCheckedBy: "String Enrich" });
    expect(res.contacts.slice(0, 3)).toEqual(contacts.slice(0, 3));
  });

  it("asks a person another finder had nothing for, by name when there is no LinkedIn profile", async () => {
    const finder = fakeFinder({});
    await fillEmails(hotel(), [contact("Avery Hunted", { emailCheckedBy: "Hunter", sources: [] })], finder, { max: 5 });
    expect(finder.asked).toEqual([{ firstName: "Avery", lastName: "Hunted", domain: undefined, company: "Aliz Hotel Times Square" }]);
  });

  it("stops when its time is up, without recording a person whose answer never came", async () => {
    const slow: EmailFinder = { name: "String Enrich", find: () => new Promise((resolve) => setTimeout(() => resolve(verified), 200)) };
    const people = [contact("Rowan Fictitious"), contact("Morgan Example")];
    const res = await fillEmails(hotel(), people, slow, { max: 5, deadlineMs: 20 });
    expect(res).toMatchObject({ asked: 0, found: 0, stopped: "time ran out" });
    expect(res.contacts).toEqual(people);
    const quick = await fillEmails(hotel(), people, fakeFinder({ Fictitious: verified }), { max: 5, deadlineMs: 5_000 });
    expect(quick).toMatchObject({ asked: 2, verified: 1 });
    expect(quick.stopped).toBeUndefined();
  });

  it("stops at the limit, and when the finder says stop, leaving the rest to be asked next time", async () => {
    const people = [contact("Rowan Fictitious"), contact("Morgan Example"), contact("Avery Third")];
    const capped = fakeFinder({});
    expect((await fillEmails(hotel(), people, capped, { max: 2 })).asked).toBe(2);
    expect(capped.asked).toHaveLength(2);

    const res = await fillEmails(hotel(), people, fakeFinder({ Fictitious: verified, Example: new EmailFinderStop("String Enrich answered HTTP 429") }), { max: 5 });
    expect(res).toMatchObject({ asked: 1, verified: 1, stopped: "String Enrich answered HTTP 429" });
    expect(res.contacts[1].emailCheckedBy).toBeUndefined();
    expect(res.contacts[2].emailCheckedBy).toBeUndefined();
    await expect(fillEmails(hotel(), people, fakeFinder({ Fictitious: new Error("boom") }), { max: 5 })).rejects.toThrow("boom");
  });

  it("a garbled answer from String Enrich itself ends the batch without an error and without marking anyone as asked", async () => {
    const people = [contact("Rowan Fictitious"), contact("Morgan Example")];
    const garbled = stringEnrichFinder(KEY, fakeFetch(new Response("<html>Bad gateway</html>", { status: 200 })).impl);
    const res = await fillEmails(hotel(), people, garbled, { max: 5 });
    expect(res).toMatchObject({ asked: 0, found: 0, stopped: "String Enrich sent an answer that could not be read" });
    expect(res.contacts).toEqual(people);
  });
});
