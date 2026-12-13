import { describe, expect, it } from "vitest";
import { axisFraction, describeStrip, formatDuration, formatMinutes, formatWindow, mergeOverlapping, packBars, parseHHMM, slotBar, windowHours } from "./time";

describe("parseHHMM", () => {
  it("reads padded, unpadded and end-of-day times", () => {
    expect(parseHHMM("10:00")).toBe(600);
    expect(parseHHMM("10:0")).toBe(600);
    expect(parseHHMM("9")).toBe(540);
    expect(parseHHMM("24:00")).toBe(1440);
  });
  it("rejects nonsense", () => {
    expect(parseHHMM("25:00")).toBeNaN();
    expect(parseHHMM("24:30")).toBeNaN();
    expect(parseHHMM("10am")).toBeNaN();
    expect(parseHHMM(undefined)).toBeNaN();
  });
});

describe("day strip geometry (6am to midnight)", () => {
  it("maps the axis ends to 0 and 1", () => {
    expect(axisFraction(360)).toBe(0);
    expect(axisFraction(1440)).toBe(1);
    expect(axisFraction(900)).toBe(0.5); // 3pm is the middle of 6am..midnight
  });
  it("clamps before 6am and after midnight", () => {
    expect(axisFraction(0)).toBe(0);
    expect(axisFraction(2000)).toBe(1);
  });
  it("places a 10am–4pm window", () => {
    const b = slotBar("10:00", "16:00")!;
    expect(b.left).toBeCloseTo((240 / 1080) * 100, 2);
    expect(b.width).toBeCloseTo((360 / 1080) * 100, 2);
    expect(b.clipped).toBe(false);
  });
  it("clips windows that start before 6am", () => {
    const b = slotBar("05:00", "09:00")!;
    expect(b.left).toBe(0);
    expect(b.width).toBeCloseTo((180 / 1080) * 100, 2);
    expect(b.clipped).toBe(true);
  });
  it("draws overnight windows to midnight", () => {
    const b = slotBar("20:00", "02:00")!;
    expect(b.left + b.width).toBeCloseTo(100, 2);
  });
  it("returns null for windows fully off the axis or unparseable", () => {
    expect(slotBar("01:00", "05:00")).toBeNull();
    expect(slotBar("x", "16:00")).toBeNull();
  });
  it("packs overlapping windows into separate lanes", () => {
    const { bars, lanes } = packBars([
      { start: "10:00", end: "16:00" },
      { start: "09:00", end: "14:00" },
      { start: "16:00", end: "20:00" },
    ]);
    expect(lanes).toBe(2);
    expect(bars.map((b) => [b.start, b.lane])).toEqual([
      ["09:00", 0],
      ["10:00", 1],
      ["16:00", 0],
    ]);
  });
});

describe("mergeOverlapping", () => {
  it("makes overlapping windows one, keeps touching ones apart and leaves unreadable ones alone", () => {
    expect(mergeOverlapping([{ start: "12:00", end: "18:00" }, { start: "11:30", end: "14:30" }])).toEqual([{ start: "11:30", end: "18:00" }]);
    expect(mergeOverlapping([{ start: "10:00", end: "12:00" }, { start: "12:00", end: "14:00" }])).toHaveLength(2);
    expect(mergeOverlapping([{ start: "10:00", end: "16:00" }, { start: "11:00", end: "12:00" }])).toEqual([{ start: "10:00", end: "16:00" }]);
    expect(mergeOverlapping([{ start: "x", end: "16:00" }])).toEqual([{ start: "x", end: "16:00" }]);
  });
});

describe("formatting", () => {
  it("formats times of day the way people say them", () => {
    expect(formatMinutes(600)).toBe("10am");
    expect(formatMinutes(870)).toBe("2:30pm");
    expect(formatMinutes(720)).toBe("noon");
    expect(formatMinutes(1440)).toBe("midnight");
    expect(formatMinutes(0, { words: false })).toBe("12am");
    expect(formatWindow("10:00", "16:00")).toBe("10am–4pm");
  });
  it("measures windows in hours", () => {
    expect(windowHours("11:30", "14:30")).toBe(3);
    expect(windowHours("22:00", "02:00")).toBe(4);
  });
  it("writes a text alternative for screen readers", () => {
    expect(
      describeStrip([
        { platform: "dayuse", slots: [{ start: "10:00", end: "16:00" }] },
        { platform: "nappr", slots: [{ start: "09:00", end: "17:00" }] },
        { platform: "byhours", slots: [] },
      ]),
    ).toBe("Dayuse 10am–4pm; Nappr 9am–5pm");
    expect(describeStrip([])).toBe("No time windows listed");
  });
  it("formats durations", () => {
    expect(formatDuration(420)).toBe("420\u00A0ms");
    expect(formatDuration(2140)).toBe("2.1\u00A0s");
    expect(formatDuration(397000)).toBe("6\u00A0min 37\u00A0s");
    expect(formatDuration(5_000_000)).toBe("1\u00A0h 23\u00A0min");
  });
});
