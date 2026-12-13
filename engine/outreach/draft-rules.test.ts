/**
 * The checker every model-written draft must pass before anyone sees it, one rule at a time, and the template's
 * less common openings. Each case starts from a draft that passes and breaks exactly one rule.
 */
import { describe, expect, it } from "vitest";
import { PLATFORMS } from "../../shared/constants";
import type { Contact, Hotel, Lead, PlatformId, SenderProfile } from "../../shared/types";
import { assignZone } from "../resolve";
import { buildLeads } from "../score/score";
import type { Llm } from "../types";
import { draftOutreach, draftProblem, LINKEDIN_MAX, SUBJECT_MAX, templateOutreach, toneProblem, wordCount } from "./draft";

const AT = "2026-12-11T12:00:00.000Z";
/** Every platform label but Nappr's and the hotels' own sites: supplier wording is tested for each. */
const SUPPLIER_LABELS = (Object.keys(PLATFORMS) as PlatformId[]).filter((p) => p !== "nappr" && p !== "direct").map((p) => PLATFORMS[p].label);
const sender: SenderProfile = { name: "Jared Lerner", title: "Founder", company: "Nappr" };
const gm: Contact = { id: "c1", name: "Rowan Fictitious", title: "General Manager", role: "gm", emailStatus: "none", confidence: 0.8, sources: [], foundAt: AT };
const slot = { start: "10:00", end: "16:00", durationMin: 360 };

function hotel(over: Partial<Hotel> = {}): Hotel {
  return {
    id: "fictional",
    name: "Fictional Harbor Hotel",
    normalizedName: "fictional harbor",
    zone: assignZone({ lat: 40.7555, lng: -73.9863 }),
    rating: 4.3,
    brand: { kind: "independent" },
    isMotel: false,
    presence: [{ platform: "dayuse", url: "https://www.dayuse.com/hotels/fictional", fromPrice: 89, slots: [slot], offers: [], capturedAt: AT }],
    napprStatus: "not_on_nappr",
    matchConfidence: 1,
    sources: [],
    ...over,
  };
}
const leadOf = (h: Hotel): Lead => buildLeads([h], {})[0];

const lead = leadOf(hotel());
const base = templateOutreach(lead, gm, sender);
const FACTS = JSON.stringify({ price: 89, window: "10am–4pm", facts: "6,100+ 41 60 2 to 12" });
const check = (over: Partial<typeof base>, opts?: { sheet?: boolean; sheetUrl?: string }) =>
  draftProblem({ subject: base.subject, body: base.body, linkedinNote: base.linkedinNote, ...over }, FACTS, lead.hotel.name, opts);
const pad = (body: string, words: number) => `${body}\n\n${Array.from({ length: words }, () => "word").join(" ")}`;

describe("draftProblem", () => {
  it("passes the template", () => {
    expect(check({})).toBeUndefined();
  });

  it.each([
    ["no draft at all", null],
    ["a missing body", { subject: "s", linkedinNote: "n" }],
    ["a body that is not text", { subject: "s", body: 5, linkedinNote: "n" }],
  ])("rejects %s as missing fields", (_label, d) => {
    expect(draftProblem(d as never, FACTS, lead.hotel.name)).toBe("missing fields");
  });

  it("rejects an empty or long subject", () => {
    expect(check({ subject: "   " })).toBe(`subject has 0 characters; limit ${SUBJECT_MAX}`);
    expect(check({ subject: "x".repeat(SUBJECT_MAX + 1) })).toBe(`subject has ${SUBJECT_MAX + 1} characters; limit ${SUBJECT_MAX}`);
  });

  it("rejects a body under or over its word range, which is narrower with a day sheet", () => {
    expect(check({ body: "Hi Rowan, Fictional Harbor Hotel." })).toMatch(/^body has 5 words; minimum 90$/);
    expect(check({ body: pad(base.body, 200) })).toMatch(/limit 130$/);
    // The template body sits inside the plain range but above the sheet range's maximum once padded a little.
    const words = wordCount(base.body);
    expect(check({ body: pad(base.body, 110 - words + 1) }, { sheet: true })).toMatch(/limit 110$/);
  });

  it("rejects a sheet link that is missing, repeated or inside a sentence", () => {
    const url = "https://daybook.example/d/abc";
    const withLink = base.body.replace("\n\nBest,", `\n\n${url}\n\nBest,`);
    expect(check({ body: withLink }, { sheetUrl: url })).toBeUndefined();
    expect(check({}, { sheetUrl: url })).toBe("sheet link not on its own line exactly once");
    expect(check({ body: withLink.replace("Best,", `See ${url} too. Best,`) }, { sheetUrl: url })).toBe("sheet link not on its own line exactly once");
    expect(check({ body: withLink.replace(`\n${url}\n`, `\nOpen ${url} here.\n`) }, { sheetUrl: url })).toBe("sheet link not on its own line exactly once");
  });

  it("rejects an empty or long LinkedIn note", () => {
    expect(check({ linkedinNote: "  " })).toBe("LinkedIn note has 2 characters; limit 299");
    expect(check({ linkedinNote: "a ".repeat(LINKEDIN_MAX) })).toMatch(/^LinkedIn note has 598 characters/);
  });

  it("rejects a pleasantry opener", () => {
    expect(check({ body: base.body.replace("Hi Rowan,", "Hi Rowan, I hope this email finds you well.") })).toBe("pleasantry opener");
  });

  it.each([["**bold**"], ["# Heading"], ["- a bullet"], ["* a bullet"]])("rejects markdown: %s", (md) => {
    expect(check({ body: base.body.replace("Best,", `${md}\n\nBest,`) })).toBe("markdown");
  });

  it("rejects a body that does not name the hotel", () => {
    expect(check({ body: base.body.replaceAll("Fictional Harbor Hotel", "your hotel") })).toBe('hotel not named: the body must contain "Fictional Harbor Hotel"');
  });

  it("rejects a number the facts do not give, in any field, and allows 15 (the call length)", () => {
    expect(check({ body: base.body.replace("Best,", "We have 37 partners nearby.\n\nBest,") })).toMatch(/^unsourced number 37/);
    expect(check({ subject: "Daytime rooms at Fictional Harbor Hotel in 2027" })).toMatch(/^unsourced number 2027/);
    expect(check({ linkedinNote: "Hi Rowan, 99 rooms? Jared" })).toMatch(/^unsourced number 99/);
    expect(check({ linkedinNote: "Hi Rowan, a 15-minute call? Jared" })).toBeUndefined();
  });
});

describe("toneProblem", () => {
  it.each<[string, string | RegExp]>([
    ["Rooms that sit empty in the afternoon.", /claim about "sit empty"/],
    ["There is strong demand nearby.", /claim about "demand"/],
    ["Extra revenue for your team.", /claim about "revenue"/],
    ["Your earnings would grow.", /claim about "earnings"/],
    ["We take a 15% cut.", "commission terms"],
    ["Our commission is small.", "commission terms"],
    ["A simple rev-share.", /claim about "rev"|commission terms/],
    ["We work with a third-party partner.", "characterises how the hotel reaches Nappr"],
    ["Through an aggregator today.", "characterises how the hotel reaches Nappr"],
    ["We are a reseller.", "characterises how the hotel reaches Nappr"],
    ...SUPPLIER_LABELS.flatMap((l): [string, string][] => [
      [`Nappr gets your rooms through ${l}.`, "names Nappr's supplier"],
      [`Nappr is powered by ${l}.`, "names Nappr's supplier"],
    ]),
  ])("rejects %j", (text, problem) => {
    const found = toneProblem(text);
    if (typeof problem === "string") expect(found).toBe(problem);
    else expect(found).toMatch(problem);
  });

  it.each([
    ["Your rooms are listed on HotelsByDay."],
    ["Nappr sells rooms by the hour. HotelsByDay lists you too."],
    ["Nappr would love to talk."],
  ])("accepts %j (a platform named, but not as Nappr's supplier)", (text) => {
    expect(toneProblem(text)).toBeUndefined();
  });
});

describe("templateOutreach openings", () => {
  it("opens on the hotel's own website when it sells day stays there and nowhere else", () => {
    const d = templateOutreach(leadOf(hotel({ presence: [{ platform: "direct", url: "https://fictional.example/day", slots: [], offers: [], capturedAt: AT }] })), gm, sender);
    expect(d.body).toContain("I saw that Fictional Harbor Hotel offers day stays on its own website.");
  });

  it.each([
    [80, "steps"],
    [420, "400 meters"],
    [1400, "1.4 km"],
  ])("gives a landmark %i m away as %s", (distanceM, text) => {
    const h = hotel({ presence: [] });
    const d = templateOutreach(leadOf({ ...h, zone: { ...h.zone, anchors: [{ kind: "tourist", name: "Bryant Park", distanceM }] } }), gm, sender);
    expect(d.body).toContain(`Fictional Harbor Hotel is ${text} from Bryant Park.`);
  });

  it("names only the zone when there is no landmark", () => {
    const h = hotel({ presence: [] });
    const d = templateOutreach(leadOf({ ...h, zone: { ...h.zone, anchors: [] } }), gm, sender);
    expect(d.body).toContain(`Fictional Harbor Hotel is in ${h.zone.label}.`);
  });

  it("greets the general manager's office when the contact's name does not start with a capital", () => {
    const d = templateOutreach(lead, { ...gm, name: "rowan f." }, sender);
    expect(d.body.startsWith("Hello,\n\nI’m writing to the general manager’s office. ")).toBe(true);
    expect(d.linkedinNote.startsWith("Hello, ")).toBe(true);
  });

  it("shortens a long hotel name in the subject and the ask", () => {
    const long = "The Very Long Fictional Harbor Hotel And Residences Of Midtown Manhattan, Tapestry Collection by Hilton";
    const d = templateOutreach(leadOf(hotel({ name: long })), gm, sender);
    expect(d.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
    expect(d.subject).not.toContain("Tapestry");
    expect(d.body).toContain("whether this fits The Very Long Fictional Harbor Hotel?");
  });

  it("cuts a LinkedIn note that would run over at a word boundary, with an ellipsis", () => {
    const d = templateOutreach(lead, gm, { ...sender, name: "J".repeat(200) });
    expect(d.linkedinNote.length).toBeLessThanOrEqual(LINKEDIN_MAX);
    expect(d.linkedinNote.endsWith("…")).toBe(true);
  });
});

describe("draftOutreach failures", () => {
  it("falls back to the template and says why when the call throws a non-Error", async () => {
    const reasons: string[] = [];
    const llm = { model: "m", json: async () => Promise.reject("socket closed"), text: async () => ({ text: "", stopReason: "end_turn", model: "m" }) } as unknown as Llm;
    const d = await draftOutreach(lead, gm, sender, { llm, onFallback: (r) => reasons.push(r) });
    expect(d.generatedBy).toBe("template");
    expect(reasons).toEqual(["the model call failed: socket closed"]);
  });

  it("gives the model a branded hotel's brand and parent in the facts", async () => {
    const prompts: string[] = [];
    const llm = { model: "m", json: async (req: { prompt: string }) => (prompts.push(req.prompt), null) } as unknown as Llm;
    const branded = leadOf(hotel({ brand: { kind: "soft_brand", name: "Tapestry Collection", parent: "Hilton" } }));
    await draftOutreach(branded, gm, sender, { llm });
    expect(prompts[0]).toContain('"brand":"Tapestry Collection (Hilton)"');
  });
});
