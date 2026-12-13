import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as RTooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { LeadRow } from "@shared/api";
import { LeadRowItem, LeadRowSkeletons } from "./LeadRowItem";

const row = {
  id: "h/1",
  rank: 3,
  name: "A Very Long Hotel Name That Truncates",
  zone: "midtown",
  zoneLabel: "Midtown South",
  independent: true,
  napprStatus: "not_on_nappr",
  platforms: ["dayuse"],
  sellsDirect: false,
  score: 72,
  evidence: 30,
  location: 22,
  relationship: 20,
  tier: "B",
  segment: "net_new",
  deprioritized: false,
  slots: [],
  hasEmail: false,
  hasLinkedin: false,
  outreachStatus: "none",
} as unknown as LeadRow;

const render = () =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <RTooltip.Provider>
        <MemoryRouter>
          <LeadRowItem row={row} to="/leads/h1" />
        </MemoryRouter>
      </RTooltip.Provider>
    </QueryClientProvider>,
  );

describe("a lead row", () => {
  it("carries its id for the list's delegated handlers and scroll-into-view", () => {
    expect(render()).toContain('data-lead-id="h/1"');
  });
  it("has no native title popups: the name, the stars and the tier are already on the row", () => {
    expect(render()).not.toContain(" title=");
  });
  it("raises a hover explanation only for what the row cannot say itself: the score and the Nappr status", () => {
    const h = render();
    expect(h).toContain('data-tip="Lead score: 72 of 100.');
    expect(h).toContain('data-tip="Sells day rooms on another site but is not on Nappr: a hotel to sign."');
    expect(h.match(/data-tip=/g)).toHaveLength(2);
    // The competitor count, rank, zone, stars, rating and price are on the row already.
    expect(h).not.toContain("Dayuse: sells day rooms");
    expect(h).not.toContain("Rank 3 by score");
    expect(h).not.toContain("priority zones");
    // The row carries no hours strip.
    expect(h).not.toContain("The day from 6am to midnight.");
    // Radix triggers carry data-state; the row has none.
    expect(h).not.toContain("data-state=");
    // No focusable element or button inside the link.
    expect(h).not.toMatch(/tabindex="0"|<button/);
  });
  it("keeps the facts in labels for screen readers", () => {
    const h = render();
    // As text: an aria-label on a plain span is not read.
    expect(h).toContain('<span class="sr-only">Rank </span>3');
    expect(h).not.toContain('aria-label="Rank 3"');
    expect(h).toContain('aria-label="Not on Nappr"');
    expect(h).toContain("On 1 of 6 competitors");
    expect(h).toContain(": Dayuse</span>");
    expect(h).toContain('aria-label="Score 72 of 100.');
    expect(h).not.toContain("Bookable hours");
  });
  it("shows its tint on a tap as well as on hover, and clears the phone header when scrolled to", () => {
    const cls = render().match(/<a[^>]*class="([^"]+)"/)![1].split(" ");
    expect(cls).toContain("hover:bg-hover");
    expect(cls).toContain("active:bg-hover");
    expect(cls).toContain("max-lg:scroll-mt-28");
    expect(cls).toContain("px-4");
  });
  it("sits flush on the page when asked, its tint reaching 8 px past the text", () => {
    const h = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <RTooltip.Provider>
          <MemoryRouter>
            <LeadRowItem row={row} to="/leads/h1" flush />
          </MemoryRouter>
        </RTooltip.Provider>
      </QueryClientProvider>,
    );
    const cls = h.match(/<a[^>]*class="([^"]+)"/)![1].split(" ");
    expect(cls).toEqual(expect.arrayContaining(["-mx-2", "rounded-md", "px-2"]));
    expect(cls).not.toContain("px-4");
  });
  it("marks the open lead with a wash alone, and spaces its facts without middle dots", () => {
    const h = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <RTooltip.Provider>
          <MemoryRouter>
            <LeadRowItem row={{ ...row, stars: 4, rating: 4.3, fromPrice: 139 }} to="/leads/h1" selected />
          </MemoryRouter>
        </RTooltip.Provider>
      </QueryClientProvider>,
    );
    expect(h.match(/<a[^>]*class="([^"]+)"/)![1].split(" ")).toContain("bg-hover");
    expect(h).not.toContain("w-[3px]");
    expect(h).not.toContain("·");
    expect(h).toContain('<span class="sr-only">rated 4.3 out of 5</span>');
  });
  it("sets the score in the display face on the name's baseline", () => {
    expect(render()).toMatch(/font-display text-\[17px\] leading-\[19px\] tnum[^"]*">72</);
  });
  it("has a loading placeholder with the same parts as a row, announced once", () => {
    const h = renderToStaticMarkup(<LeadRowSkeletons rows={3} />);
    expect(h).toContain('role="status"');
    expect(h).toContain('aria-label="Loading leads"');
    expect(h.match(/<li /g)).toHaveLength(3);
    // Per row: rank, name, meta, score, the Nappr badge and the competitor count.
    expect(h.match(/class="skeleton/g)).toHaveLength(3 * 6);
  });
});
