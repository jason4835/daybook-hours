import { describe, expect, it } from "vitest";
import type { Contact, OutreachDraft } from "@shared/types";
import { canMove, greetingMismatch, greetingName, isGreetingStale, sentByDaybook, undoPath, wordGuide } from "./outreach";

const draft = (body: string, status: OutreachDraft["status"] = "draft"): OutreachDraft => ({
  hotelId: "h",
  subject: "s",
  body,
  linkedinNote: "",
  status,
  generatedBy: "template",
  createdAt: "2026-12-11T12:00:00Z",
});
const maria = { id: "c1", name: "Maria Lopez" } as Contact;

describe("outreach status moves", () => {
  it("allows only what the API allows", () => {
    expect(canMove("draft", "approved")).toBe(true);
    expect(canMove("approved", "skipped")).toBe(true);
    expect(canMove("sent", "approved")).toBe(true);
    expect(canMove("sent", "skipped")).toBe(false);
    expect(canMove("skipped", "approved")).toBe(false);
    expect(canMove("skipped", "draft")).toBe(true);
    expect(canMove("draft", "draft")).toBe(false);
  });
  it("undoes directly when it can, through draft when it must", () => {
    expect(undoPath("approved", "sent")).toEqual(["approved"]);
    expect(undoPath("draft", "approved")).toEqual(["draft"]);
    expect(undoPath("approved", "skipped")).toEqual(["draft", "approved"]);
    expect(undoPath("sent", "draft")).toEqual([]);
  });
});

describe("stale greeting", () => {
  it("flags a draft that names nobody once a contact is known", () => {
    expect(isGreetingStale(draft("Hello,\n\nI'm writing to the general manager's office"), [maria])).toBe(true);
  });
  it("is quiet when the draft addresses a contact, has no contacts, or is no longer a draft", () => {
    expect(isGreetingStale(draft("Hi Maria,\n\nI'm writing"), [maria])).toBe(false);
    expect(isGreetingStale(draft("Dear Ms. Lopez,"), [maria])).toBe(false);
    expect(isGreetingStale(draft("Hello,"), [])).toBe(false);
    expect(isGreetingStale(draft("Hello,", "approved"), [maria])).toBe(false);
  });
});

describe("an email Daybook sent", () => {
  const delivery = (status: NonNullable<OutreachDraft["delivery"]>["status"]) => ({ mode: "live" as const, status, at: "t", subject: "s", body: "b" });
  it("is final only when Daybook sent it, not when a person marked it sent", () => {
    expect(sentByDaybook({ ...draft("x", "sent"), delivery: delivery("sent") })).toBe(true);
    expect(sentByDaybook({ ...draft("x", "sent"), delivery: delivery("previewed") })).toBe(false);
    expect(sentByDaybook(draft("x", "sent"))).toBe(false);
    expect(sentByDaybook({ ...draft("x", "approved"), delivery: delivery("unknown") })).toBe(false);
  });
});

describe("greeting against the To line", () => {
  it("reads the name the greeting opens with", () => {
    expect(greetingName("Hi Maria,\n\nText.")).toBe("Maria");
    expect(greetingName("Dear Maria Lopez,\n\nText.")).toBe("Maria Lopez");
    expect(greetingName("Hello,\n\nText.")).toBeUndefined();
    expect(greetingName("Text without a greeting.")).toBeUndefined();
  });

  it("flags a greeting that names someone other than the recipient", () => {
    expect(greetingMismatch("Hi Maria,\n\nText.", maria)).toBeUndefined();
    expect(greetingMismatch("Hi Jane,\n\nText.", maria)).toBe("Jane");
    expect(greetingMismatch("Hello,\n\nText.", maria)).toBeUndefined();
    expect(greetingMismatch("Hi Jane,\n\nText.", undefined)).toBeUndefined();
  });
});

describe("wordGuide", () => {
  it("uses the range the server checked the draft against", () => {
    expect(wordGuide(88, { min: 60, max: 110 })).toEqual({ ok: true, hint: "aim for 60 to 110" });
    expect(wordGuide(112, { min: 60, max: 110 })).toEqual({ ok: false, hint: "aim for 60 to 110" });
    expect(wordGuide(59, { min: 60, max: 110 }).ok).toBe(false);
    expect(wordGuide(60, { min: 60, max: 110 }).ok).toBe(true);
    expect(wordGuide(110, { min: 60, max: 110 }).ok).toBe(true);
  });

  it("falls back to 90 to 130 for older drafts without a range", () => {
    expect(wordGuide(88, undefined)).toEqual({ ok: false, hint: "aim for 90 to 130" });
    expect(wordGuide(90, undefined).ok).toBe(true);
    expect(wordGuide(130, undefined).ok).toBe(true);
    expect(wordGuide(131, undefined).ok).toBe(false);
  });
});
