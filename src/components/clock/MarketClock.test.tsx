import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { emptyClock, sampleClock } from "@/dev/samples.clock";
import { BrushChip, ClockTable, coverageText, gridValues, MarketClock, stepArea, stepEdge, type MarketClockProps } from "./MarketClock";

const render = (props: Partial<MarketClockProps> = {}, url = "/") =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[url]}>
      <MarketClock clock={sampleClock} {...props} />
    </MemoryRouter>,
  );

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

describe("the clock's text alternative", () => {
  it("has every hour's numbers for every row shown", () => {
    const html = renderToStaticMarkup(<ClockTable rows={[sampleClock.all, sampleClock.zones[0]]} mode="demo" />);
    const t = text(html);
    expect(t).toContain("|6pm to 7pm|");
    expect(t).toContain("|New York area (271 hotels)|");
    // 1pm: 257 on the market, 69 on Nappr's public page (the city's peak)
    expect(t).toContain("|257 on any site, 69 on Nappr’s public page|");
    // Midtown 6pm: 15 and 2
    expect(t).toContain("|Midtown (52 hotels)|");
    expect(t).toContain("|15 on any site, 2 on Nappr’s public page|");
    expect(html.match(/<tr>/g)).toHaveLength(3);
    expect(html.match(/<td>/g)).toHaveLength(36);
  });
  it("names the Nappr side by mode", () => {
    expect(renderToStaticMarkup(<ClockTable rows={[sampleClock.all]} mode="private" />)).toContain("10 on any site, 2 on Nappr<");
  });
});

describe("MarketClock", () => {
  it("is one tab stop described by its instructions only; the numbers sit behind a visible toggle", () => {
    const html = render();
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toContain('aria-roledescription="hour clock"');
    expect(html).toMatch(/aria-describedby="mc-help-[^" ]+"/);
    expect(html).toContain("Shift with an arrow selects several hours");
    expect(html).toContain("Show as table");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("<table");
  });
  it("reads the brushed line with its spaces, and hides it below 640 px in favour of the chip", () => {
    const html = render({}, "/?hours=18-22");
    expect(text(html).replace(/\|/g, "")).toContain("Brushed 6pm to 10pm. Drag again to change it");
    expect(html).toMatch(/class="mc-readout hidden[^"]*sm:block/);
  });
  it("gives the compact clock, which has no table toggle, a screen-reader-only table", () => {
    const html = render({ size: "sm" });
    expect(html).not.toContain("Show as table");
    expect(html).toContain('<div class="sr-only"><table>');
    expect(text(html)).toContain("|New York area (271 hotels)|");
  });
  it("keeps the compact clock's sub-label to the hotel count, so it fits its narrow label column", () => {
    const t = text(render({ size: "sm" }));
    expect(t).toContain("|271 hotels|");
    expect(t).not.toContain(", peak");
  });
  it("starts the header on the chart's column from 640 px up", () => {
    const html = render({}, "/?hours=18-22");
    expect(html).toMatch(/class="mc-head mb-3 [^"]*sm:grid-cols-\[var\(--mc-label\)_minmax\(0,1fr\)\] sm:gap-x-3/);
  });
  it("keeps the scale and the denominators behind one closed info button, from the data", () => {
    const html = render();
    expect(html.match(/aria-label="About these numbers"/g)).toHaveLength(1);
    expect(html).toMatch(/<button type="button" aria-haspopup="dialog" aria-expanded="false"[^>]*aria-label="About these numbers"/);
    expect(text(html)).not.toContain("hotels list hours");
    expect(text(html)).not.toContain("Scale: city to");
    expect(render({ size: "sm" })).not.toContain("About these numbers");
    expect(coverageText({ ...sampleClock, hotelsTotal: 272, hotelsWithoutHours: 1 })).toBe("271 of 272 hotels list hours. 1 sells a day room on ResortPass, whose page shows no hours.");
    expect(coverageText({ ...sampleClock, hotelsTotal: undefined })).toBeNull();
  });
  it("prints the market's peak with its hour and Nappr's peak on the hero row, and no gridlines", () => {
    const html = render();
    expect(html).toContain('data-peak="market"');
    expect(text(html)).toContain("|257 hotels at 1pm|");
    expect(text(html)).toContain("on Nappr|");
    expect(html).toContain('data-peak="nappr"');
    expect(html).not.toContain("mc-gridline");
  });
  it("says what it compares before the chart: any site against Nappr, and what a gap means", () => {
    const t = text(render());
    expect(t).toContain("Hotels with a day room for sale, hour by hour");
    expect(t).toContain("any site we checked");
    expect(t).toContain("Where the hatching shows above the blue, competitors sell hours Nappr doesn’t");
    expect(text(render({ size: "sm" }))).not.toContain("hour by hour");
  });
  it("shows the city first, priority zones marked, and each zone's hotels and peak", () => {
    const t = text(render());
    expect(t.indexOf("New York")).toBeLessThan(t.indexOf("Midtown"));
    expect(t).toContain("52 hotels, up to 49 at once");
    expect(t).toContain("Priority zones");
    expect(t).toContain("Other zones");
    expect(render()).toContain("priority zone");
  });
  it("limits to priority zones, or to the city in the compact size", () => {
    expect(text(render({ zones: "priority" }))).not.toContain("|Brooklyn|");
    const sm = text(render({ size: "sm" }));
    expect(sm).not.toContain("|Midtown|");
    expect(sm).toContain("New York");
  });
  it("draws a band and a clear chip while hours are brushed", () => {
    const html = render({}, "/?hours=18-22");
    expect(html).toContain("mc-band");
    expect(html).toContain('aria-label="Clear the hour brush, 6pm to 10pm"');
    // left = (18 - 6) / 18 = 66.67%, width = 4 / 18 = 22.2%
    expect(html).toMatch(/left:66\.66+\d*%;width:22\.22+\d*%/);
    expect(render()).not.toContain("mc-band");
  });
  it("captions both marks inline, with the sites counted as the market", () => {
    const t = text(render());
    expect(t).toContain("Any site we checked");
    expect(t).toContain("On Nappr’s public page");
  });
  it("links row labels when asked", () => {
    expect(render({ rowHref: (r) => `/leads?zone=${r.zone}` }, "/")).toContain('href="/leads?zone=penn"');
  });
  it("has a designed empty state", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <MarketClock clock={emptyClock} />
      </MemoryRouter>,
    );
    expect(html).toContain("No hours read yet");
    expect(html).not.toContain("<svg");
  });
});

describe("silhouette geometry", () => {
  const y = (v: number) => 100 - v;
  it("steps one flat top per hour and closes on the baseline", () => {
    expect(stepArea([10, 20], 40, 100, y)).toBe("M0 100 L0.00 90.00 L20.00 90.00 L20.00 80.00 L40.00 80.00 L40.00 100 Z");
    expect(stepEdge([10, 20], 40, y)).toBe("M0.00 90.00 L20.00 90.00 L20.00 80.00 L40.00 80.00");
  });
  it("picks round gridlines under the peak", () => {
    expect(gridValues(257)).toEqual([100, 200]);
    expect(gridValues(49)).toEqual([20, 40]);
    expect(gridValues(3)).toEqual([]);
  });
});

describe("BrushChip", () => {
  const chip = (props: Partial<Parameters<typeof BrushChip>[0]> = {}) =>
    renderToStaticMarkup(<BrushChip range={{ fromHour: 18, toHour: 22 }} onClear={() => {}} {...props} />);
  const heights = (html: string) => html.match(/class="mc-chip [^"]*"/)![0].match(/(?<=\s)h-[^\s"]+/g);
  it("emits exactly one height class", () => {
    expect(heights(chip())).toEqual(["h-7"]);
    expect(heights(chip({ size: "sm" }))).toEqual(["h-6"]);
    expect(heights(chip({ size: "lg" }))).toEqual(["h-8"]);
    // height comes from size only; a caller's className adds to it without changing the height
    expect(heights(chip({ size: "lg", className: "ml-auto" }))).toEqual(["h-8"]);
  });
  it("is 24 px in the market clock header", () => {
    expect(heights(render({}, "/?hours=18-22"))).toEqual(["h-6"]);
  });
});
