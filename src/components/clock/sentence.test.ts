import { describe, expect, it } from "vitest";
import { brushedHotelLine, cellReadout, fillActionText, hoursInWords, offeredText } from "./sentence";
import { rangeMask } from "@shared/hours";

describe("the clock's words", () => {
  it("words the action by count", () => {
    expect(fillActionText(78)).toBe("See the 78 hotels that would fill it");
    expect(fillActionText(1)).toBe("See the 1 hotel that would fill it");
    expect(fillActionText(1250)).toBe("See the 1,250 hotels that would fill it");
    expect(fillActionText(0)).toBeNull();
    expect(fillActionText(null)).toBeNull();
    expect(fillActionText(undefined)).toBeNull();
  });
  it("prints one line of exact numbers for an hour", () => {
    expect(cellReadout({ hour: 18, market: 15, nappr: 2 }, "Midtown", "demo")).toBe(
      "6pm to 7pm in Midtown: 15 hotels on the market, 2 on Nappr’s public page",
    );
    expect(cellReadout({ hour: 23, market: 1, nappr: 0 }, "New York", "private")).toBe("11pm to midnight in New York: 1 hotel on the market, 0 on Nappr");
  });
});

describe("the brushed line under a lead's day strip", () => {
  const evening = { fromHour: 18, toHour: 22 };
  const presence = [
    { platform: "dayuse" as const, slots: [{ start: "16:00", end: "21:00" }] },
    { platform: "byhours" as const, slots: [{ start: "09:00", end: "13:00" }] },
  ];
  it("says what of the stretch the hotel sells, where, and that Nappr has none of it", () => {
    expect(brushedHotelLine({ market: rangeMask(16, 21), nappr: 0 }, presence, evening, "demo")).toBe(
      "Sells 6pm to 9pm of your 6pm to 10pm on Dayuse; Nappr’s public page shows none of it.",
    );
    expect(brushedHotelLine({ market: rangeMask(16, 21), nappr: 0 }, presence, evening, "private")).toBe(
      "Sells 6pm to 9pm of your 6pm to 10pm on Dayuse; Nappr sells none of it.",
    );
  });
  it("names the part Nappr has", () => {
    expect(brushedHotelLine({ market: rangeMask(16, 21), nappr: rangeMask(18, 19) }, presence, evening, "demo")).toBe(
      "Sells 6pm to 9pm of your 6pm to 10pm on Dayuse; Nappr’s public page shows 6pm to 7pm of it.",
    );
  });
  it("says nothing when the hotel fills none of the stretch", () => {
    // sold only in the morning
    expect(brushedHotelLine({ market: rangeMask(9, 13), nappr: 0 }, presence, evening, "demo")).toBeNull();
    // Nappr already sells every hour the market does
    expect(brushedHotelLine({ market: rangeMask(18, 21), nappr: rangeMask(18, 21) }, presence, evening, "demo")).toBeNull();
  });
  it("says nothing when the masks are missing", () => {
    expect(brushedHotelLine(undefined, presence, evening, "demo")).toBeNull();
  });
});

describe("reply hours in words", () => {
  it("joins runs of hours", () => {
    expect(hoursInWords(rangeMask(7, 10) | rangeMask(18, 21))).toBe("7am to 10am and 6pm to 9pm");
    expect(offeredText(rangeMask(7, 10))).toBe("would open 7am to 10am");
    expect(offeredText(0)).toBe("sent no hours");
  });
});
