import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as RTooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { LeadRow } from "@shared/api";
import { rangeMask } from "@shared/hours";
import { LeadRowItem } from "./LeadRowItem";

const unescape = (h: string) => h.replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

describe("a replied lead's row", () => {
  const row = {
    id: "r1",
    rank: 1,
    name: "Hotel One",
    zone: "midtown",
    zoneLabel: "Midtown",
    independent: true,
    napprStatus: "not_on_nappr",
    platforms: ["dayuse"],
    sellsDirect: false,
    score: 80,
    evidence: 40,
    location: 30,
    relationship: 10,
    tier: "A",
    segment: "net_new",
    deprioritized: false,
    slots: [{ platform: "dayuse", start: "10:00", end: "16:00" }],
    hasEmail: false,
    hasLinkedin: false,
    outreachStatus: "none",
  } as LeadRow;
  const render = (r: LeadRow) =>
    unescape(
      renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <RTooltip.Provider>
            <MemoryRouter>
              <LeadRowItem row={r} to="/leads/r1" />
            </MemoryRouter>
          </RTooltip.Provider>
        </QueryClientProvider>,
      ),
    );

  it("carries a Replied mark in words; the row draws no strip", () => {
    const h = render({ ...row, repliedHours: rangeMask(7, 10) });
    expect(h).toContain("Replied: would open 7am to 10am");
    expect(h).not.toContain("strip-offered");
  });

  it("has no mark without a reply", () => {
    const h = render(row);
    expect(h).not.toContain("Replied");
    expect(h).not.toContain("strip-offered");
  });
});
