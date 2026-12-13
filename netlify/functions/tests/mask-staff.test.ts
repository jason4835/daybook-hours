import { describe, expect, it } from "vitest";
import type { Contact, Lead } from "../../../shared/types";
import { maskedName, maskStaff, opaqueContactId, type View } from "../lib/data";
import { contact, contactIdFor } from "./builders";

const PROFILE = "https://www.linkedin.com/in/jordan-example-000";
const SEARCH = "https://request.usestring.ai/v1/search/link/v1.opaque-token";
const HOTEL_PAGE = "https://romer.example/contact";

function viewWith(contacts: Contact[], reasons: { reason: string; sourceUrl?: string }[] = []): View {
  const lead = { id: "romer", contacts, score: { reasons } } as unknown as Lead;
  return { leads: [lead] } as unknown as View;
}

describe("maskedName", () => {
  it("keeps the first name and the last name's initial", () => {
    expect(maskedName(" Avery Sample Jr. ")).toBe("Avery J.");
    expect(maskedName("Quinn")).toBe("Quinn");
    expect(maskedName("   ")).toBe("");
  });
});

describe("maskStaff", () => {
  it("returns the view unchanged when no lead has a contact", () => {
    const view = viewWith([]);
    expect(maskStaff(view)).toBe(view);
  });

  it("blanks a person's profile and search links everywhere, score reasons included", () => {
    const jordan: Contact = {
      ...contact,
      name: "Jordan Example",
      linkedinUrl: PROFILE,
      sources: [
        { label: "LinkedIn", url: PROFILE, kind: "linkedin" } as Contact["sources"][number],
        { label: "Search", url: SEARCH, kind: "search" } as Contact["sources"][number],
      ],
    };
    const masked = maskStaff(viewWith([jordan], [{ reason: "Decision-maker identified: Jordan Example, GM", sourceUrl: PROFILE }]));
    const text = JSON.stringify(masked.leads);
    expect(text).not.toContain("Example");
    expect(text).not.toContain("jordan-example");
    expect(text).not.toContain(SEARCH);
    expect(text).toContain("Jordan E.");
    const [lead] = masked.leads;
    expect(lead.contacts[0]).toMatchObject({ sources: [], emailStatus: "none" });
    expect(lead.contacts[0]).not.toHaveProperty("email");
    expect(lead.contacts[0]).not.toHaveProperty("linkedinUrl");
    expect(lead.score.reasons[0]).toMatchObject({ reason: "Decision-maker identified: Jordan E., GM", sourceUrl: "" });
  });

  it("blanks a nameless contact's profile but keeps the hotel's own pages whole", () => {
    const nameless: Contact = {
      ...contact,
      name: " ",
      linkedinUrl: PROFILE,
      sources: [{ label: "Hotel website", url: HOTEL_PAGE, kind: "hotel_site" } as Contact["sources"][number]],
    };
    const listing = `${HOTEL_PAGE}/day-use`;
    const masked = maskStaff(viewWith([nameless], [
      { reason: "Business email published on the hotel’s site", sourceUrl: HOTEL_PAGE },
      { reason: "Sells day rooms on its own site", sourceUrl: listing },
      { reason: "Profile", sourceUrl: PROFILE },
    ]));
    // A personal link is blanked only as a whole value, so a longer URL on the hotel's site is never cut.
    expect(masked.leads[0].score.reasons.map((r) => r.sourceUrl)).toEqual([HOTEL_PAGE, listing, ""]);
    expect(masked.leads[0].contacts[0].sources).toEqual([]);
  });

  it("blanks any link that spells the name, the hotel's own pages included, however the slug is written", () => {
    const jordan: Contact = {
      ...contact,
      name: "Jordan Lee Example",
      sources: [{ label: "Team", url: "https://romer.example/team/jordan-example", kind: "hotel_site" } as Contact["sources"][number]],
    };
    const personal = [
      "https://romer.example/team/jordan-example",
      "https://romer.example/team/jordan_example",
      "https://romer.example/team/jordanexample",
      "https://romer.example/team/Jordan.Lee.Example.html",
      "https://romer.example/team/jordan-lee-example?ref=1",
      "https://romer.example/search?q=Jordan%20Example",
      "https://romer.example/search?q=jordan+lee+example",
      "https://romer.example/staff/JORDAN-EXAMPLE",
    ];
    const kept = [HOTEL_PAGE, "https://romer.example/jordan-hotel", "https://romer.example/examples", "https://romer.example/jordanexamples"];
    const masked = maskStaff(viewWith([jordan], [...personal, ...kept].map((sourceUrl) => ({ reason: "Source", sourceUrl }))));
    expect(masked.leads[0].score.reasons.map((r) => r.sourceUrl)).toEqual([...personal.map(() => ""), ...kept]);
  });

  it("drops a personal link or address from inside longer text and shortens the name, keeping the rest", () => {
    const jordan: Contact = { ...contact, name: "Jordan Example", email: "jordan@romer.example", sources: [] };
    const reason = "Jordan Example (jordan@romer.example, j.example@other.example) runs it: https://romer.example/team/jordan-example. See https://romer.example/day-use";
    const masked = maskStaff(viewWith([jordan], [{ reason }]));
    expect(masked.leads[0].score.reasons[0].reason).toBe("Jordan E. (, j.example@other.example) runs it:  See https://romer.example/day-use");
  });

  it("shortens a name only where it stands as words, never inside a longer word", () => {
    // Masking now reaches alerts, the brief, run logs, drafts and Lucy, so a short name must not bite into other words.
    const ann: Contact = { ...contact, name: "Ann Lee", sources: [] };
    const reason = "Ann Lee runs it; JoAnn Leeds, Ann Leeway and the Ann Lee2 page are someone else. Ann+Lee, Ann%20Lee.";
    const masked = maskStaff(viewWith([ann], [{ reason }]));
    expect(masked.leads[0].score.reasons[0].reason).toBe(
      "Ann L. runs it; JoAnn Leeds, Ann Leeway and the Ann Lee2 page are someone else. Ann+L., Ann%20L..",
    );
  });

  it("masks names and links holding apostrophes, quotes or backslashes without breaking the lead", () => {
    const odd: Contact = {
      ...contact,
      name: 'Robin "Jr" O\'Example\\Sample',
      linkedinUrl: 'https://www.linkedin.com/in/robin-example-"x"\\oexample-000',
      sources: [],
    };
    const masked = maskStaff(viewWith([odd], [{ reason: 'Decision-maker identified: Robin "Jr" O\'Example\\Sample', sourceUrl: odd.linkedinUrl }]));
    expect(masked.leads[0].score.reasons[0]).toMatchObject({ reason: "Decision-maker identified: Robin O.", sourceUrl: "" });
    expect(JSON.stringify(masked.leads)).not.toContain("Example");
    expect(JSON.stringify(masked.leads)).not.toContain("Sample");
  });

  it("replaces contact ids, which spell the name, with opaque ones, primaryContactId included", () => {
    const people = ["Jordan Example", "Casey Placeholder"].map(
      (name): Contact => ({ ...contact, name, id: contactIdFor("romer", name), sources: [] }),
    );
    const view = viewWith(people);
    view.leads[0].primaryContactId = people[1].id;
    const masked = maskStaff(view, "secret");
    const ids = [...masked.leads[0].contacts.map((c) => c.id), masked.leads[0].primaryContactId!];
    for (const id of ids) {
      expect(id).toMatch(/^c_[0-9a-f]{16}$/);
      for (const part of ["jordan", "example", "casey", "placeholder"]) expect(id).not.toContain(part);
    }
    expect(masked.leads[0].primaryContactId).toBe(masked.leads[0].contacts[1].id);
    expect(masked.leads[0].contacts[0].id).toBe(opaqueContactId(people[0].id, "secret"));
    // Keyed: without the secret a guessed name does not reproduce the id. Idempotent: an opaque id stays as it is.
    expect(opaqueContactId(people[0].id)).not.toBe(opaqueContactId(people[0].id, "secret"));
    expect(opaqueContactId(ids[0], "secret")).toBe(ids[0]);
  });
});
