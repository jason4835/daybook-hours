import { describe, expect, it } from "vitest";
import { activeFilterCount, defaultLeadId, filtersToQuery, hoursFilterRange, parseFilters, writeFilters } from "./filters";

describe("lead filters in the URL", () => {
  it("parses known values and drops unknown ones", () => {
    const f = parseFilters(new URLSearchParams("zone=midtown&segment=net_new&tier=Z&status=approved&q=%20moxy%20&junk=1"));
    expect(f).toEqual({ zone: "midtown", segment: "net_new", status: "approved", q: "moxy" });
  });
  it("treats empty search as no filter", () => {
    expect(parseFilters(new URLSearchParams("q=%20%20"))).toEqual({});
  });
  it("round-trips through the URL and keeps unrelated params", () => {
    const base = new URLSearchParams("view=week&zone=jfk");
    const next = writeFilters(base, { tier: "A", q: "hilton" });
    expect(next.get("view")).toBe("week");
    expect(next.get("zone")).toBeNull();
    expect(parseFilters(next)).toEqual({ tier: "A", q: "hilton" });
  });
  it("builds a stable API query", () => {
    expect(filtersToQuery({})).toBe("");
    expect(filtersToQuery({ q: "a b", zone: "penn", status: "none" })).toBe("?zone=penn&status=none&q=a+b");
  });
  it("counts active filters", () => {
    expect(activeFilterCount({ zone: "penn", q: "" })).toBe(1);
  });

  it("reads the hour brush as the hours filter and sends it to the API", () => {
    const f = parseFilters(new URLSearchParams("hours=18-22&zone=midtown"));
    expect(f).toEqual({ zone: "midtown", hours: "18-22" });
    expect(filtersToQuery(f)).toBe("?zone=midtown&hours=18-22");
    expect(hoursFilterRange(f)).toEqual({ fromHour: 18, toHour: 22 });
    expect(activeFilterCount(f)).toBe(2);
  });
  it("drops invalid hours and clamps them to the shown day", () => {
    expect(parseFilters(new URLSearchParams("hours=22-18"))).toEqual({});
    expect(parseFilters(new URLSearchParams("hours=evening"))).toEqual({});
    expect(parseFilters(new URLSearchParams("hours=2-5"))).toEqual({});
    expect(parseFilters(new URLSearchParams("hours=4-8")).hours).toBe("6-8");
  });
  it("clearing filters removes the hours too but keeps unrelated params", () => {
    const next = writeFilters(new URLSearchParams("hours=18-22&tab=x"), {});
    expect(next.toString()).toBe("tab=x");
  });
});

describe("the lead /leads opens first", () => {
  it("skips leads already on Nappr", () => {
    const rows = [
      { id: "romer", napprStatus: "direct" as const },
      { id: "moxy", napprStatus: "via_aggregator" as const },
      { id: "pod", napprStatus: "not_on_nappr" as const },
      { id: "arlo", napprStatus: "not_on_nappr" as const },
    ];
    expect(defaultLeadId(rows)).toBe("pod");
  });

  it("falls back to the top lead when every lead is on Nappr, and to none for an empty list", () => {
    expect(defaultLeadId([{ id: "romer", napprStatus: "direct" }])).toBe("romer");
    expect(defaultLeadId([])).toBeUndefined();
  });
});
