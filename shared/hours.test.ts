import { describe, expect, it } from "vitest";
import {
  DAY_HOURS,
  DAY_MASK,
  countHours,
  formatHour,
  formatHourRange,
  hasHour,
  hoursParam,
  maskRanges,
  openHours,
  parseHoursParam,
  rangeMask,
  slotMask,
  slotsMask, brushCounts } from "./hours";

describe("hour masks", () => {
  it("covers only whole hours inside a window", () => {
    expect(maskRanges(slotMask({ start: "09:00", end: "15:00" }))).toEqual([{ fromHour: 9, toHour: 15 }]);
    expect(maskRanges(slotMask({ start: "09:30", end: "15:00" }))).toEqual([{ fromHour: 10, toHour: 15 }]);
    expect(maskRanges(slotMask({ start: "09:00", end: "14:30" }))).toEqual([{ fromHour: 9, toHour: 14 }]);
    expect(slotMask({ start: "10:15", end: "10:45" })).toBe(0);
  });

  it("cuts a window that runs past midnight at midnight", () => {
    expect(maskRanges(slotMask({ start: "22:00", end: "02:00" }))).toEqual([{ fromHour: 22, toHour: 24 }]);
    expect(maskRanges(slotMask({ start: "18:00", end: "24:00" }))).toEqual([{ fromHour: 18, toHour: 24 }]);
  });

  it("treats unparseable times as covering nothing", () => {
    expect(slotMask({ start: "", end: "15:00" })).toBe(0);
    expect(slotMask({ start: "9am", end: "3pm" })).toBe(0);
  });

  it("unions windows and finds the gaps between them", () => {
    const mask = slotsMask([
      { start: "08:00", end: "12:00" },
      { start: "11:00", end: "14:00" },
      { start: "18:00", end: "21:00" },
    ]);
    expect(maskRanges(mask)).toEqual([
      { fromHour: 8, toHour: 14 },
      { fromHour: 18, toHour: 21 },
    ]);
    expect(countHours(mask)).toBe(9);
    expect(maskRanges(DAY_MASK & ~mask)).toEqual([
      { fromHour: 6, toHour: 8 },
      { fromHour: 14, toHour: 18 },
      { fromHour: 21, toHour: 24 },
    ]);
  });

  it("knows the shown day", () => {
    expect(DAY_HOURS[0]).toBe(6);
    expect(DAY_HOURS.at(-1)).toBe(23);
    expect(countHours(DAY_MASK)).toBe(18);
    expect(hasHour(DAY_MASK, 5)).toBe(false);
    expect(hasHour(DAY_MASK, 23)).toBe(true);
    expect(hasHour(DAY_MASK, 24)).toBe(false);
  });

  it("computes what a hotel would add to Nappr, inside the shown day only", () => {
    const market = rangeMask(5, 20);
    const nappr = rangeMask(10, 16);
    expect(maskRanges(openHours({ market, nappr }))).toEqual([
      { fromHour: 6, toHour: 10 },
      { fromHour: 16, toHour: 20 },
    ]);
    expect(openHours({ market: 0, nappr })).toBe(0);
  });
});

describe("hour text", () => {
  it("formats hours the way the day strip does", () => {
    expect([6, 11, 12, 13, 18, 23, 24, 0].map(formatHour)).toEqual([
      "6am", "11am", "noon", "1pm", "6pm", "11pm", "midnight", "midnight",
    ]);
    expect(formatHourRange({ fromHour: 18, toHour: 22 })).toBe("6pm to 10pm");
  });

  it("round-trips the hours query value and rejects anything else", () => {
    expect(parseHoursParam("18-22")).toEqual({ fromHour: 18, toHour: 22 });
    expect(parseHoursParam(hoursParam({ fromHour: 6, toHour: 24 }))).toEqual({ fromHour: 6, toHour: 24 });
    for (const bad of ["", "18", "22-18", "18-18", "18-25", "-1-4", "a-b", "18-22-23", null, undefined]) {
      expect(parseHoursParam(bad)).toBeNull();
    }
  });
});

describe("brushCounts", () => {
  it("counts distinct hotels over a stretch, with Nappr always inside the market", () => {
    const evening = { fromHour: 18, toHour: 22 };
    const hotels = [
      { market: rangeMask(10, 20), nappr: rangeMask(10, 16) }, // sells 6pm-8pm elsewhere only: would fill
      { market: rangeMask(8, 12), nappr: 0 }, // morning only: outside the stretch
      { market: rangeMask(17, 22), nappr: rangeMask(17, 22) }, // on Nappr all evening: nothing to add
      { market: 0, nappr: rangeMask(19, 21) }, // only Nappr sells it: still part of the market
    ];
    expect(brushCounts(hotels, evening)).toEqual({ market: 3, nappr: 2, wouldFill: 1 });
  });
});
