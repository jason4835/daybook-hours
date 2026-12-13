import { describe, expect, it } from "vitest";
import { MARKET_DEFS, NEW_YORK_URLS, marketUrl } from "./catalog";
import { NEW_YORK, listMarkets, resolveMarket } from "./index";

describe("listMarkets", () => {
  it("puts New York first, then the other markets by name", () => {
    const markets = listMarkets();
    expect(markets[0]).toEqual(NEW_YORK);
    const rest = markets.slice(1).map((m) => m.name);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
    expect(markets.find((m) => m.id === "philadelphia")).toEqual({ id: "philadelphia", name: "Philadelphia", state: "PA", crawled: false });
    expect(markets.filter((m) => m.crawled)).toEqual([NEW_YORK]);
  });

  it("builds New York's city pages exactly as the daily crawl reads them", () => {
    const ny = MARKET_DEFS.find((d) => d.id === "new-york")!;
    for (const [site, url] of Object.entries(NEW_YORK_URLS)) expect(marketUrl(ny, site as keyof typeof NEW_YORK_URLS)).toBe(url);
  });
});

describe("resolveMarket", () => {
  const cases: [string, string | null][] = [
    ["find the top 20 prospects in Philadelphia", "philadelphia"],
    ["top prospects in philly", "philadelphia"],
    ["PHILADELPHIA", "philadelphia"],
    ["philadelphia", "philadelphia"],
    ["new-york", "new-york"],
    ["washington-dc", "washington-dc"],
    ["leads in NYC please", "new-york"],
    ["New York City hotels", "new-york"],
    ["hotels in Newark", null],
    ["what about LA?", "los-angeles"],
    ["Los Angeles", "los-angeles"],
    ["SF prospects", "san-francisco"],
    ["prospects in D.C.", "washington-dc"],
    ["Washington DC", "washington-dc"],
    ["Seattle, Washington", "seattle"],
    ["Vegas baby", "las-vegas"],
    ["NOLA", "new-orleans"],
    ["New Orleans, LA", "new-orleans"],
    ["La Quinta hotels in Dallas", "dallas"],
    ["dfw", "dallas"],
    ["what are the best markets to target in the US for our outreach", null],
    ["", null],
    ["planning a trip", null],
    ["boston's hotels", "boston"],
    ["São Paulo", null],
  ];
  it.each(cases)("%s", (text, id) => {
    expect(resolveMarket(text)?.id ?? null).toBe(id);
  });

  it("returns the market as listMarkets gives it", () => {
    expect(resolveMarket("nyc")).toEqual(NEW_YORK);
  });
});
