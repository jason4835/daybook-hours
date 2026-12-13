import { describe, expect, it } from "vitest";
import { makeSlot, normalizeSlots, parseClock, parseMoney, parseRunTogetherSlots, parseSlotRange, stateCode } from "./common";

describe("parseClock", () => {
  it.each([
    ["10AM", 600],
    ["12AM", 0],
    ["12PM", 720],
    ["9 AM", 540],
    ["10:30 AM", 630],
    ["1030AM", 630],
    ["330PM", 930],
    ["1230PM", 750],
    ["14:30", 870],
    ["7:0", 420],
    ["24:00", 1440],
  ])("%s is %i minutes", (text, minutes) => {
    expect(parseClock(text)).toBe(minutes);
  });

  it.each(["Show More", "13PM", "10:75", "", "25:00"])("%s is not a time", (text) => {
    expect(parseClock(text)).toBeUndefined();
  });
});

describe("slots", () => {
  it("builds a slot with its duration, and treats a midnight end as 24:00", () => {
    expect(makeSlot("10AM", "4PM")).toEqual({ start: "10:00", end: "16:00", durationMin: 360 });
    expect(makeSlot("6PM", "12AM")).toEqual({ start: "18:00", end: "24:00", durationMin: 360 });
  });

  it("rejects overnight windows", () => {
    expect(makeSlot("15:00", "12:00")).toBeUndefined();
  });

  it.each([
    ["11AM - 3PM", "11:00", "15:00"],
    ["9 AM – 5 PM", "09:00", "17:00"],
    ["11:30 → 14:30", "11:30", "14:30"],
    ["7:00 AM - 3:00 PM", "07:00", "15:00"],
    ["11AM - 330PM", "11:00", "15:30"],
  ])("parses %s", (text, start, end) => {
    expect(parseSlotRange(text)).toMatchObject({ start, end });
  });

  it("splits windows that run together", () => {
    expect(parseRunTogetherSlots("10AM-2:30PM12PM-4:30PM9AM-5PM").map((s) => `${s.start}-${s.end}`)).toEqual([
      "10:00-14:30",
      "12:00-16:30",
      "09:00-17:00",
    ]);
  });

  it("de-duplicates and orders slots", () => {
    const a = makeSlot("10AM", "4PM")!;
    const b = makeSlot("9AM", "2PM")!;
    expect(normalizeSlots([a, b, a])).toEqual([b, a]);
  });
});

describe("small parsers", () => {
  it("reads money and states", () => {
    expect(parseMoney("$1,019")).toBe(1019);
    expect(parseMoney("229 USD")).toBe(229);
    expect(parseMoney("From $79.05")).toBe(79.05);
    expect(parseMoney("???")).toBeUndefined();
    expect(stateCode("New Jersey")).toBe("NJ");
    expect(stateCode("NY")).toBe("NY");
  });
});
