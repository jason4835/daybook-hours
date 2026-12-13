import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as RTooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { LeadRow, Summary } from "@shared/api";
import type { DaySheetReply } from "@shared/types";
import { rangeMask } from "@shared/hours";
import { DayStripMini } from "@/components/DayStrip";
import { rowStripRows } from "@/components/LeadRowItem";
import { sampleClock } from "@/dev/samples.clock";
import { keys } from "@/api/hooks";
import { fillActionText } from "@/components/clock/sentence";
import Today, { CHANGES_LIMIT, splitChanges, placeText, pitchStretch, NextActions, nextAction, nextActionRows, replyRows, ChangesSection, CountsRow, HoursToFill, nextCrawlText, noChangesLine } from "./Today";
import { noLeadsText } from "./Leads";

const lead = (id: string, segment: LeadRow["segment"], score: number): LeadRow =>
  ({
    id,
    rank: 1,
    name: `Hotel ${id}`,
    zone: "midtown",
    zoneLabel: "Midtown",
    independent: true,
    napprStatus: segment === "net_new" ? "not_on_nappr" : "via_aggregator",
    platforms: ["dayuse"],
    sellsDirect: true,
    score,
    evidence: 0,
    location: 0,
    relationship: 0,
    tier: "A",
    segment,
    deprioritized: false,
    slots: [{ platform: "dayuse", start: "10:00", end: "16:00" }],
    hasEmail: false,
    hasLinkedin: false,
    outreachStatus: "none",
  }) as LeadRow;

const summary = (over: Partial<Summary> = {}): Summary =>
  ({
    session: { workspace: "x", signedIn: false, mode: "demo", privateAvailable: false, stringKey: false, llm: false },
    freshness: { snapshotDate: "2026-12-11", capturedAt: "2026-12-11T11:00:00Z", source: "seed" },
    headline: "h",
    kpis: [
      { key: "net_new", label: "not on Nappr", value: 202, href: "/leads?segment=net_new" },
      { key: "convert_direct", label: "to convert to direct", value: 69 },
      { key: "priority_gaps", label: "in priority zones", value: 41 },
    ],
    alerts: [],
    topLeads: [],
    awaitingApproval: [],
    lastRun: null,
    nextRunAt: "2026-12-12T11:00:00Z",
    dailyPaused: false,
    ...over,
  }) as Summary;

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <RTooltip.Provider>
        <MemoryRouter>{node}</MemoryRouter>
      </RTooltip.Provider>
    </QueryClientProvider>,
  );
const text = (h: string) => h.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'");

describe("Today: next actions", () => {
  it("deduplicates recommendations and approvals, showing drafts first", () => {
    const prospect = lead("a", "net_new", 99);
    const draft = { ...prospect, score: 40, outreachStatus: "draft" as const };
    const other = lead("b", "convert_direct", 90);
    const data = summary({ topLeads: [prospect, other], awaitingApproval: [draft, draft] });
    expect(nextActionRows(data).map((r) => r.id)).toEqual(["a", "b"]);
    const html = wrap(<NextActions data={data} loading={false} />);
    expect(html.match(/data-lead-id="a"/g)).toHaveLength(1);
    expect(html).toContain("Review draft");
    expect(html).toContain('href="/leads/a#outreach"');
    expect(html).toContain('href="/leads/b#contacts"');
    expect(html).not.toContain("hours=");
  });
  it("chooses the next step from outreach and contact state", () => {
    const row = lead("a", "net_new", 90);
    expect(nextAction(row).label).toBe("Find contact");
    expect(nextAction({ ...row, contactName: "Hotel manager" }).label).toBe("Prepare outreach");
    expect(nextAction({ ...row, outreachStatus: "draft" }).label).toBe("Review draft");
  });
  it("does not suggest new outreach for completed or skipped work", () => {
    const rows = ["sent", "approved", "skipped"].map((status) => ({ ...lead(status, "net_new", 99), outreachStatus: status as LeadRow["outreachStatus"] }));
    expect(nextActionRows(summary({ topLeads: rows }))).toEqual([]);
  });
  it("keeps drafts outside the recommendations and links to overflow", () => {
    const drafts = Array.from({ length: 8 }, (_, i) => ({ ...lead(String(i), "net_new", i), outreachStatus: "draft" as const }));
    const html = wrap(<NextActions data={summary({ awaitingApproval: drafts })} loading={false} />);
    expect(html.match(/data-lead-id=/g)).toHaveLength(6);
    expect(html).toContain("View all 8 drafts");
    expect(html).toContain('href="/leads?status=draft"');
  });
  it("has no drafts link when every draft is already in the list", () => {
    const drafts = [0, 1].map((i) => ({ ...lead(String(i), "net_new", i), outreachStatus: "draft" as const }));
    const html = wrap(<NextActions data={summary({ awaitingApproval: drafts })} loading={false} />);
    expect(text(html)).toContain("2 drafts to review");
    expect(html).not.toContain("status=draft");
  });
  it("provides loading and empty states without duplicate sections", () => {
    expect(wrap(<NextActions loading />)).toContain('aria-label="Loading"');
    const html = wrap(<NextActions data={summary()} loading={false} />);
    expect(html).toContain("No actions waiting");
    expect(html).not.toContain("Drafts awaiting your approval");
  });
});

describe("Today: the counts", () => {
  it("shows at most three counts as tiles, each a link to its leads", () => {
    const four = summary({ kpis: [...summary().kpis, { key: "approved", label: "approved", value: 3 }] });
    const h = wrap(<CountsRow data={four} loading={false} />);
    expect(h.match(/<li/g)).toHaveLength(3);
    // The number, then its label under it.
    expect(text(h)).toContain("|202|not on Nappr|");
    expect(h).not.toContain("approved");
  });

  it("keeps each tile to its number and label, with no bar or percentage", () => {
    const h = wrap(<CountsRow data={summary()} loading={false} />);
    expect(h).not.toContain("%");
    expect(h).not.toContain("h-1 ");
  });
});

describe("Today: changes since the last crawl", () => {
  it("shows one quiet line instead of a panel when nothing changed", () => {
    const h = wrap(<ChangesSection data={summary()} loading={false} />);
    expect(h).not.toContain("What changed since the last crawl");
    expect(text(h)).toContain("Nothing to compare the Dec 11 crawl with yet. Changes appear after the next one.");
    expect(noChangesLine(summary())).toBe("Nothing to compare the Dec 11 crawl with yet. Changes appear after the next one.");
  });

  it("shows the panel when there are changes", () => {
    const alert = { id: "x", type: "new_listing", severity: "high", hotelId: "a", hotelName: "Hotel a", platform: "dayuse", message: "Now on Dayuse", createdAt: "2026-12-11T11:00:00Z" };
    const h = wrap(<ChangesSection data={summary({ alerts: [alert] as unknown as Summary["alerts"] })} loading={false} />);
    expect(h).toContain("What changed since the last crawl");
  });
});

describe("Today: a change row and the crawler line", () => {
  const alert = (over = {}) => ({ id: "x", type: "price_change", severity: "high", title: "Hotel Hendricks on Dayuse: from $125 to $99 (-21%)", hotelId: "h1", hotelName: "Hotel Hendricks", platform: "dayuse", zone: "midtown", before: "$125", after: "$99", sourceUrl: "https://example.com/h", date: "2026-12-11", ...over });
  const changes = (a = alert()) => wrap(<ChangesSection data={summary({ alerts: [a] as unknown as Summary["alerts"] })} loading={false} />);

  it("is the severity word and the title, not the type, platform, zone or prices said again", () => {
    const h = changes();
    expect(text(h)).toContain("|High|");
    expect(text(h)).toContain("Hotel Hendricks on Dayuse: from $125 to $99 (-21%)");
    expect(text(h)).not.toContain("Price change");
    expect(text(h)).not.toContain("Midtown");
    expect(h).not.toContain("line-through");
    expect(h).not.toContain("Open lead");
    expect(h).not.toContain("w-[3px]");
  });

  it("makes the title the link to the lead, with the source beside it, and a plain title when there is no lead", () => {
    const h = changes();
    expect(h).toMatch(/<a[^>]*href="\/leads\/h1"[^>]*>Hotel Hendricks on Dayuse/);
    expect(h).toMatch(/<a[^>]*href="https:\/\/example.com\/h"[^>]*target="_blank"/);
    const none = changes(alert({ hotelId: undefined, sourceUrl: undefined }));
    expect(none).not.toContain('href="/leads/');
    expect(none).not.toContain("_blank");
  });

  it("shows the high and medium changes (at most five) and puts the rest behind 'Show N more'", () => {
    const mk = (id: string, severity: string) => alert({ id, severity, title: `Change ${id}`, hotelId: id });
    const alerts = [mk("l1", "low"), mk("m1", "medium"), mk("h1", "high"), mk("l2", "low"), mk("h2", "high"), mk("m2", "medium"), mk("m3", "medium"), mk("m4", "medium")] as unknown as Summary["alerts"];
    const { shown, rest } = splitChanges(alerts);
    expect(CHANGES_LIMIT).toBe(5);
    expect(shown.map((a) => a.id)).toEqual(["h1", "h2", "m1", "m2", "m3"]);
    expect(rest.map((a) => a.id)).toEqual(["m4", "l1", "l2"]);
    const h = wrap(<ChangesSection data={summary({ alerts })} loading={false} />);
    expect(text(h)).toContain("8 changes");
    expect(text(h)).toContain("Show 3 more");
    expect(h.match(/<li/g)).toHaveLength(5);
    expect(h).toContain('aria-expanded="false"');
  });

  it("shows no 'Show more' when everything fits, and falls back to the low changes when nothing is high or medium", () => {
    const low = (id: string) => alert({ id, severity: "low", title: `Low ${id}`, hotelId: id });
    const few = wrap(<ChangesSection data={summary({ alerts: [alert(), alert({ id: "y", severity: "medium" })] as unknown as Summary["alerts"] })} loading={false} />);
    expect(few).not.toContain("Show");
    expect(few.match(/<li/g)).toHaveLength(2);
    const onlyLow = splitChanges([low("a"), low("b")] as unknown as Summary["alerts"]);
    expect(onlyLow.shown).toHaveLength(2);
    expect(onlyLow.rest).toHaveLength(0);
  });

  it("holds its place while loading with rows of the same shape", () => {
    const h = wrap(<ChangesSection loading />);
    expect(h).toContain('aria-label="Loading"');
    expect(h.match(/<li/g)).toHaveLength(3);
  });

  const crawl = (status: "done" | "error" | "running") => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(keys.summary, summary({ lastRun: { id: "run9", startedAt: "2026-12-11T11:00:00Z", status } as unknown as Summary["lastRun"] }));
    qc.setQueryData(keys.clock, { clock: { ...sampleClock, findings: [] }, freshness: summary().freshness });
    return renderToStaticMarkup(<QueryClientProvider client={qc}><RTooltip.Provider><MemoryRouter><Today /></MemoryRouter></RTooltip.Provider></QueryClientProvider>);
  };

  it("links the last crawl's time to that run, says nothing of a clean finish, and flags one that did not finish", () => {
    const ok = crawl("done");
    expect(ok).toMatch(/<a[^>]*href="\/runs\/run9"[^>]*>Last crawl /);
    expect(ok).not.toContain("Done");
    expect(ok).not.toMatch(/<a[^>]*href="\/runs"[^>]*>Runs<\/a>/);
    expect(text(crawl("error"))).toContain("Failed");
  });

  it("falls back to a Runs link before any crawl has run", () => {
    expect(wrap(<ChangesSection data={summary()} loading={false} />)).not.toContain("Runs");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(keys.summary, summary());
    qc.setQueryData(keys.clock, { clock: { ...sampleClock, findings: [] }, freshness: summary().freshness });
    const h = renderToStaticMarkup(<QueryClientProvider client={qc}><RTooltip.Provider><MemoryRouter><Today /></MemoryRouter></RTooltip.Provider></QueryClientProvider>);
    expect(h).toMatch(/<a[^>]*href="\/runs"[^>]*>Runs<\/a>/);
  });
});

describe("Today: the page", () => {
  const finding = { zone: "all" as const, zoneLabel: "New York", hour: 18, fromHour: 18, toHour: 22, market: 96, nappr: 18, text: "Evening sentence.", wouldFill: 78 };
  const page = (url = "/") => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const alert = { id: "x", type: "new_listing", severity: "high", hotelId: "a", hotelName: "Hotel a", platform: "dayuse", message: "Now on Dayuse", createdAt: "2026-12-11T11:00:00Z" };
    qc.setQueryData(keys.summary, summary({ alerts: [alert] as unknown as Summary["alerts"] }));
    qc.setQueryData(keys.clock, { clock: { ...sampleClock, findings: [finding] }, freshness: summary().freshness });
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <RTooltip.Provider>
          <MemoryRouter initialEntries={[url]}>
            <Today />
          </MemoryRouter>
        </RTooltip.Provider>
      </QueryClientProvider>,
    );
  };

  it("is headed 'Today' with the date and has no chart and no brush", () => {
    const h = page();
    expect(h).toMatch(/<h1[^>]*>Today<\/h1>/);
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(h).not.toContain("Market clock");
    expect(h).not.toMatch(/<svg[^>]*role="img"/);
    expect(h).not.toContain("aria-pressed");
    expect(h).not.toContain("Drag across");
  });

  it("orders the sections: counts, next actions, hours to fill, changes, the crawl line", () => {
    const t = text(page());
    const at = (s: string) => {
      const i = t.indexOf(s);
      expect(i, s).toBeGreaterThan(-1);
      return i;
    };
    const order = [at("|Today|"), at("not on Nappr"), at("|Next actions|"), at("|Hours to fill|"), at("|What changed since the last crawl|"), at("Next crawl")];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("ignores a ?hours= on the page: every link is the same as without it", () => {
    const strip = (h: string) => h.replace(/>[^<]*</g, "><");
    expect(strip(page("/?hours=6-9"))).toBe(strip(page("/")));
    expect(page("/?hours=6-9")).not.toContain("hours=6-9");
  });
});

describe("Today: hours to fill", () => {
  const findings = [
    { zone: "all" as const, zoneLabel: "New York area", hour: 18, fromHour: 18, toHour: 22, market: 96, nappr: 18, text: "Across the city, evening sentence.", wouldFill: 70 },
    { zone: "midtown" as const, zoneLabel: "Midtown", hour: 8, fromHour: 6, toHour: 9, market: 40, nappr: 10, text: "In Midtown, morning sentence.", wouldFill: 1 },
    { zone: "penn" as const, zoneLabel: "Penn Station", hour: 22, fromHour: 22, toHour: 23, market: 5, nappr: 0, text: "Near Penn Station, evening sentence.", wouldFill: 12 },
    { zone: "fidi" as const, zoneLabel: "FiDi", hour: 12, fromHour: 12, toHour: 14, market: 9, nappr: 3, text: "A fourth finding.", wouldFill: 3 },
  ];
  const section = (p: Partial<Parameters<typeof HoursToFill>[0]> = {}) =>
    wrap(<HoursToFill findings={findings} loading={false} failed={false} onRetry={() => {}} {...p} />);
  const items = (h: string) => h.split("<li").slice(1);

  it("is headed 'Hours to fill' with no date and no link to the clock", () => {
    const h = section();
    expect(h).toMatch(/<section[^>]*class="border-t border-line-strong pt-5"[^>]*aria-labelledby="hours-h"/);
    expect(h).toMatch(/<h2 id="hours-h"[^>]*>Hours to fill<\/h2>/);
    expect(text(h)).not.toContain("Data last pulled");
    expect(h).not.toContain("Open the clock");
    expect(h).not.toContain("tab=clock");
  });

  it("is a table of at most three rows under one header: hours, on Nappr, to pitch", () => {
    const h = section();
    expect(text(h)).toContain("|Hours|On Nappr|To pitch|");
    expect(items(h)).toHaveLength(3);
    expect(h).not.toContain("<button");
    expect(text(h)).not.toContain("FiDi");
  });

  it("leads each row with the one hour and the place, then that hour's 'N of M' on Nappr, not the sentence", () => {
    const [city, midtown, penn] = items(section());
    expect(text(city)).toContain("|6pm|Citywide|On Nappr: |18| of 96|");
    expect(text(midtown)).toContain("|8am|Midtown|On Nappr: |10| of 40|");
    expect(text(penn)).toContain("|10pm|Penn Station|");
    expect(text(city)).not.toContain("6pm–10pm|Citywide");
    expect(text(city)).not.toContain("New York area");
    expect(text(city)).not.toContain("evening sentence");
    expect(text(penn)).toContain("|0| of 5|");
    expect(penn).toContain("width:0%");
  });

  it("makes each row one link to the stretch around its hour, and its zone for a zone's finding, saying the stretch when it is wider", () => {
    const [city, midtown, penn] = items(section());
    expect(city).toContain('href="/leads?hours=18-22"');
    expect(city).toMatch(/<a[^>]*class="[^"]*after:absolute after:inset-0/);
    expect(text(city)).toContain("|70 hotels to fill|6pm–10pm| to pitch, Citywide|");
    expect(city).toContain('to fill<br/><span class="whitespace-nowrap">6pm–10pm</span>');
    expect(midtown).toContain('href="/leads?zone=midtown&amp;hours=6-9"');
    expect(text(midtown)).toContain("|1 hotel to fill|6am–9am| to pitch, Midtown|");
    // A stretch that is the hour alone needs no second time: the row already says it.
    expect(penn).toContain('href="/leads?zone=penn&amp;hours=22-23"');
    expect(text(penn)).toContain("|12 hotels| to pitch for 10pm to 11pm, Penn Station|");
  });

  it("names the link's stretch whenever it is wider than the row's hour", () => {
    expect(pitchStretch({ hour: 17, fromHour: 17, toHour: 21 })).toBe("5pm–9pm");
    expect(pitchStretch({ hour: 22, fromHour: 19, toHour: 23 })).toBe("7pm–11pm");
    expect(pitchStretch({ hour: 23, fromHour: 22, toHour: 24 })).toBe("10pm–midnight");
    expect(pitchStretch({ hour: 18, fromHour: 18, toHour: 19 })).toBeNull();
    const h = section({ findings: [{ ...findings[0], hour: 22, fromHour: 19, toHour: 23, wouldFill: 1234 }] });
    expect(text(h)).toContain("|10pm|Citywide|");
    expect(text(h)).toContain("|1,234 hotels to fill|7pm–11pm| to pitch, Citywide|");
  });

  it("says where a citywide stretch's hotels are: the zones holding most of them, else 'Citywide'; a zone's own label otherwise", () => {
    const zone = (label: string, hotels: number) => ({ zone: "midtown" as const, label, hotels });
    expect(placeText({ ...findings[0], mostlyIn: [zone("Midtown", 30)] })).toBe("Mostly Midtown");
    expect(placeText({ ...findings[0], mostlyIn: [zone("Midtown", 7), zone("Penn Station", 3)] })).toBe("Mostly Midtown and Penn Station");
    expect(placeText({ ...findings[0], mostlyIn: [zone("Midtown", 4), zone("JFK", 3), zone("Penn Station", 2)] })).toBe("Mostly Midtown, JFK and Penn Station");
    expect(placeText(findings[0])).toBe("Citywide");
    expect(placeText({ ...findings[2], mostlyIn: [zone("Midtown", 9)] })).toBe("Penn Station");
    const h = section({ findings: [{ ...findings[0], mostlyIn: [zone("Midtown", 7), zone("Penn Station", 3)] }] });
    expect(text(h)).toContain("|6pm|Mostly Midtown and Penn Station|");
    expect(text(h)).toContain("|70 hotels to fill|6pm–10pm| to pitch, Mostly Midtown and Penn Station|");
  });

  it("prints no link for a stretch whose count is zero or did not come", () => {
    const h = section({ findings: [{ ...findings[0], wouldFill: 0 }, { ...findings[1], wouldFill: undefined }, findings[2]] });
    const [zero, unknown, known] = items(h);
    expect(zero).not.toContain("href=");
    expect(unknown).not.toContain("href=");
    expect(text(zero)).toContain("|6pm|");
    expect(known).toContain("href=");
    expect(fillActionText(0)).toBeNull();
    expect(fillActionText(null)).toBeNull();
    expect(fillActionText(undefined)).toBeNull();
  });

  it("falls back to the sentence when the counts did not come", () => {
    const { market: _m, nappr: _n, ...bare } = findings[0];
    expect(text(section({ findings: [bare] }))).toContain("Across the city, evening sentence.");
  });

  it("holds three table rows while loading, says plainly when it failed, and is absent without findings", () => {
    const loading = section({ findings: [], loading: true });
    expect(loading).toContain('aria-label="Loading"');
    expect(loading.match(/class="skeleton h-5 w-24"/g)).toHaveLength(3);
    const failed = section({ findings: [], failed: true });
    expect(text(failed)).toContain("The hours didn’t load.");
    expect(failed).toMatch(/<button[^>]*class="link[^"]*min-h-6[^"]*"[^>]*>Try again<\/button>/);
    expect(section({ findings: [] })).toBe("");
  });
});

describe("Today: tap targets", () => {
  it("makes the 'All' and counts links at least 24 px tall", () => {
    const act = wrap(<NextActions data={summary()} loading={false} />);
    expect(act).toContain('class="link inline-flex min-h-6 items-center');
    const counts = wrap(<CountsRow data={summary()} loading={false} />);
    // A tile is a block with 16 px of padding above and below its text, far over 24 px.
    expect(counts).toMatch(/<a[^>]*class="[^"]*\bblock\b[^"]*\bpy-4\b/);
  });
});

describe("row strips draw every window a site lists", () => {
  it("draws both of a site's windows", () => {
    const row = { slots: [{ platform: "dayuse" as const, start: "07:00", end: "10:00" }, { platform: "dayuse" as const, start: "18:00", end: "22:00" }] };
    const strips = rowStripRows(row);
    expect(strips).toEqual([{ platform: "dayuse", slots: [{ start: "07:00", end: "10:00" }, { start: "18:00", end: "22:00" }] }]);
    const h = wrap(<DayStripMini rows={strips} focusable={false} />);
    expect(h.match(/rounded-\[1px\]/g)).toHaveLength(2);
    expect(h).toContain("7am–10am, 6pm–10pm");
  });
});

describe("the crawler line while the daily crawl is paused", () => {
  it("says the daily crawl is paused instead of when the next one runs", () => {
    expect(nextCrawlText({ nextRunAt: "2026-12-12T11:00:00Z", dailyPaused: false })).toMatch(/^Next crawl /);
    expect(nextCrawlText({ nextRunAt: "2026-12-12T11:00:00Z", dailyPaused: true })).toBe("Daily crawl paused; data stays as last read");
    const seed = { snapshotDate: "2026-12-11", capturedAt: "2026-12-11T11:00:00Z", source: "seed" as const };
    expect(nextCrawlText({ nextRunAt: "2026-12-12T11:00:00Z", dailyPaused: true, freshness: seed })).toBe("Daily crawl paused; data is the bundled reading of Dec 11");
    expect(nextCrawlText({ nextRunAt: "2026-12-12T11:00:00Z", dailyPaused: false, freshness: seed })).toMatch(/^Next crawl /);
  });

  it("points an empty leads list at Runs without promising a scheduled crawl", () => {
    expect(noLeadsText(false)).toMatch(/Check Runs for the next scheduled crawl\.$/);
    expect(noLeadsText(true)).toBe("Leads appear once a crawl has found and scored hotels. The daily crawl is paused, so start one from Runs.");
    // A guest cannot start a crawl, so is not told to.
    expect(noLeadsText(true, false)).toBe("Leads appear once a crawl has found and scored hotels. The daily crawl is paused, so none runs on a schedule.");
  });
});

describe("Today: hotel replies in next actions", () => {
  const reply = (id: string, hotelId: string, at: string): DaySheetReply => ({ id, hotelId, hotelName: `Hotel ${hotelId}`, hours: rangeMask(7, 10), createdAt: at });
  const replies = [reply("r1", "a", "2026-12-10T15:00:00Z"), reply("r2", "a", "2026-12-11T15:00:00Z"), reply("r3", "b", "2026-12-09T15:00:00Z")];

  it("keeps each hotel's latest reply, newest first, and drops followed ones", () => {
    expect(replyRows(replies, new Set()).map((r) => r.id)).toEqual(["r2", "r3"]);
    expect(replyRows(replies, new Set(["r2"])).map((r) => r.id)).toEqual(["r3"]);
  });

  it("lists replies before drafts, once per hotel, with a Follow up button", () => {
    const draft = { ...lead("a", "net_new", 90), outreachStatus: "draft" as const };
    const h = wrap(<NextActions data={summary({ topLeads: [draft], awaitingApproval: [draft] })} loading={false} replies={replies} />);
    const t = text(h);
    expect(t).toContain("2 replies to answer");
    expect(t).toContain("Hotel a");
    expect(t).toContain("Follow up");
    // The hotel's draft still counts, and the reply row says it is waiting.
    expect(t).toContain("1 draft to review");
    expect(t).toContain("A draft is also waiting");
    expect(h.match(/data-lead-id="a"/g)).toBeNull();
    expect(h.indexOf('data-reply-id="r2"')).toBeLessThan(h.indexOf('data-reply-id="r3"'));
  });

  it("renders a reply's name as text only", () => {
    const h = wrap(<NextActions data={summary()} loading={false} replies={[reply("x", "z", "2026-12-11T15:00:00Z")].map((r) => ({ ...r, name: "<b>x</b>" }))} />);
    expect(h).not.toContain("<b>x</b>");
    expect(h).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});
