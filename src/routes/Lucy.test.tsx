import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as RTooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { LucyState } from "@shared/lucy";
import { keys } from "@/api/hooks";
import { Composer } from "@/components/lucy/Composer";
import { StepResult } from "@/components/lucy/Results";
import { Turn } from "@/components/lucy/Turn";
import { RoutineRow, Routines } from "@/components/lucy/Routines";
import {
  sampleLucyFresh,
  sampleLucyState,
  sampleLucyWorking,
  sampleProspectsSaved,
  sampleRoutine,
  sampleRoutineNotSaved,
  sampleRoutineRefused,
  sampleUnplacedTurn,
} from "@/dev/samples.lucy";
import Lucy from "./Lucy";

const noop = () => {};

const wrap = (node: React.ReactNode, state?: LucyState) => {
  const qc = new QueryClient();
  if (state) qc.setQueryData(keys.lucy, state);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <RTooltip.Provider>
        <MemoryRouter>{node}</MemoryRouter>
      </RTooltip.Provider>
    </QueryClientProvider>,
  );
};
const text = (h: string) => h.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("Lucy: the page", () => {
  const h = wrap(<Lucy />, sampleLucyState);
  const t = text(h);

  it("has one h1 reading “Lucy” (the nav marks it experimental, so the page does not), a plain sentence under it and New conversation", () => {
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(h).toMatch(/<h1[^>]*>Lucy<\/h1>/);
    expect(t).not.toContain("Experimental");
    expect(t).not.toContain("Stops at your approval");
    expect(t).toContain("New conversation");
  });

  it("heads each turn with the request as typed, oldest first, and marks it as the person’s", () => {
    const heads = [...h.matchAll(/<h2 id="lucy-turn-(t\d)-h"[^>]*>([^<]*)<\/h2>/g)].map((m) => [m[1], m[2]]);
    expect(heads.map(([id]) => id)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(heads[0][1]).toBe("find the top 20 prospects in philadelphia");
    expect(t).toMatch(/\|You\|[^|]+\|/);
    expect(h).toMatch(/<section(?=[^>]*id="lucy-turn-t1")(?=[^>]*aria-labelledby="lucy-turn-t1-h")/);
  });

  it("says “Powered by Claude” beside her name, nothing for her own rules, and never repeats the request back", () => {
    expect(t).toContain("|Lucy|Powered by Claude|");
    expect(t).not.toContain("Planned by");
    expect(t).not.toContain("Rank the 20 Philadelphia hotels most worth a direct deal");
    expect(t).not.toContain("Claude is not configured here.");
    expect(t).not.toContain("Written by");
  });

  it("words every step's status, never colour alone, with no numbers or visible work-log heading", () => {
    expect(h).toMatch(/class="sr-only">Work log, 3 of 3 done/);
    expect(t).toContain("|Set up a morning routine: 100 drafts after each crawl|Done|");
    expect(t).toContain("|Prepare 5 drafts|Skipped|");
    expect(t).not.toMatch(/\|\d\.\|/);
    expect(t).toContain(`2 String calls, 6 credits`);
    expect(t).toContain("|Stopped|");
  });

  it("draws the prospects table with a caption, header cells and how each site was read", () => {
    expect(h).toMatch(/<caption class="sr-only">Rank the top 20 hotels in Philadelphia: Philadelphia, PA<\/caption>/);
    expect(h).toContain('<th scope="row"');
    // A reason that only restates "Where it sells" is not printed under the name.
    const prospects = text(h.slice(h.indexOf('id="lucy-turn-t1"'), h.indexOf('id="lucy-turn-t2"')));
    expect(prospects).not.toContain("Sells day rooms on 2 sites and not on Nappr");
    expect(t).toContain("Dayuse from $119, 10am–5pm");
    expect(t).toContain("ResortPass from $75, hours not listed");
    expect(t).toContain("|Not known|");
    // How each site was read: one line, saved pages named as saved, the per-site detail in its hover.
    expect(t).toContain("|Read live through String and from pages saved Dec 12; 1 site not read|");
    expect(h).toContain(`data-tip="Dayuse: 42 hotels, read live through String`);
    expect(h).toContain(`HotelsByDay: 18 hotels, page saved Dec 12`);
    expect(h).toContain("BYHOURS: not read. Its city page did not load within 20 seconds.");
  });

  it("draws the markets table with a column only for sites that have a count, a dash for no page and “not read” for a page not read", () => {
    const table = h.slice(h.indexOf("Rank 10 US markets"), h.indexOf("Find the New York hours"));
    expect(table).toContain(">Dayuse</th>");
    expect(table).toContain(">HotelsByDay</th>");
    expect(table.slice(0, table.indexOf("</thead>"))).not.toContain("BYHOURS");
    // Miami: HotelsByDay has no Miami page (a dash, named for assistive technology); Nappr's page was not read.
    const miami = table.slice(table.indexOf("Miami, FL"), table.indexOf("</tr>", table.indexOf("Miami, FL")));
    expect(miami).toContain('<span aria-hidden="true">–</span><span class="sr-only">no page for this city</span>');
    expect(text(miami)).toContain("|not read|");
    const cap = text(table);
    expect(cap).toContain("Hotels listed on each site’s city page, read Dec 12, partly live through String, partly from saved copies. Gap is the biggest competitor count minus Nappr’s. A dash: no page for that city. “Not read”: the page didn’t load.");
  });

  it("puts the hours in a table, each hour linking to Radar with its stretch brushed", () => {
    expect(h).toContain('href="/radar?hours=17-21"');
    expect(h).toContain('href="/radar?hours=7-9"');
    expect(h).toContain('href="/radar?hours=18-19"');
    expect(t).toContain("|When|Hotels selling|On Nappr’s page|Missing|");
    expect(t).toContain("|5pm|New York area. At 1pm it shows 69 of 257.|127|26|101|");
  });

  it("shows five lead rows, then Show all, and opens the same list in Leads", () => {
    const turn = h.slice(h.indexOf('id="lucy-turn-t3"'), h.indexOf('id="lucy-turn-t4"'));
    expect(turn.match(/data-lead-id=/g)).toHaveLength(5);
    // The step kept 100 and the server stored the first 7; no count of the hotels it did not keep.
    expect(text(turn)).toContain("|Show the first 7|Open in Leads|7 of 100 shown here|");
    expect(text(turn)).not.toContain("312");
    expect(turn).toContain('href="/leads?status=none"');
  });

  it("says drafts wait for approval and links to where they are reviewed", () => {
    expect(t).toContain(`100 drafts prepared. They are waiting for your approval.`);
    expect(h).toContain('href="/leads?status=draft"');
    expect(t).toContain("Your morning routine is set up");
  });

  it("lists contacts", () => {
    expect(t).toContain(`3 people found`);
    expect(t).toContain("Maya Okafor, General manager");
    expect(t).not.toContain("not looked up");
  });

  it("shows the pipeline counts in one row", () => {
    const h = wrap(<StepResult result={{ kind: "pipeline", drafts: 104, approved: 12, sent: 31, skipped: 6, replies: 3, withoutDraft: 212 }} title="Count" />);
    expect(h).toMatch(/<ul[^>]*aria-label="Pipeline counts"/);
    expect(text(h)).toContain("|104| drafts to review|");
  });

  it("shows the reply as plain text, the limits and the latest turn’s follow-ups", () => {
    expect(h).toMatch(/whitespace-pre-line[^>]*>The Logan leads: it sells on two sites and not on Nappr.\nByHours/);
    expect(t).toContain("|What I can’t do here|");
    // Follow-ups only for the newest turn.
    expect(t).toContain("prepare 5 drafts for those hotels");
    expect(t).not.toContain("|how is the pipeline doing|");
  });

  it("keeps the jobs out of the thread until /jobs asks for them", () => {
    expect(t).not.toContain("|Working|");
    expect(t).not.toContain("Prepare 100 drafts every morning after the crawl");
    const jobs = wrap(<Routines routines={[sampleRoutine]} />);
    expect(text(jobs)).toContain("|Working|");
    expect(text(jobs)).toContain("1 job in queue");
    expect(text(jobs).replace(/\u00a0/g, " ")).toContain("Prepare 100 drafts every morning after the crawl");
    expect(jobs).toMatch(/aria-label="Remove: Prepare 100/);
  });

  it("uses no exclamation marks, no “unsold” or “empty”, and the typographic apostrophe", () => {
    expect(t).not.toMatch(/!/);
    expect(t).not.toMatch(/unsold|empty hours/i);
    expect(t).not.toMatch(/[a-z]'[a-z]/i);
  });

  it("never renders a reply as HTML", () => {
    const state: LucyState = {
      ...sampleLucyState,
      conversation: {
        ...sampleLucyState.conversation!,
        turns: [{ ...sampleLucyState.conversation!.turns[0], reply: { text: "<b>bold</b> **not markdown**", writtenBy: "rules" } }],
      },
    };
    const out = wrap(<Lucy />, state);
    expect(out).toContain("&lt;b&gt;bold&lt;/b&gt; **not markdown**");
    expect(out).not.toContain("<b>bold</b>");
  });
});

describe("Lucy: before the first request", () => {
  const h = wrap(<Lucy />, sampleLucyFresh);
  const t = text(h);

  it("offers the server’s suggestions as full-width rows with their hints, and no New conversation", () => {
    expect(t).toContain("|Try one of these|");
    expect(h.match(/<button type="button" class="-mx-2 block w-\[calc\(100%\+16px\)\]/g)).toHaveLength(3);
    expect(t).toContain("|find the top 20 prospects in philadelphia|Reads the day-room sites’ Philadelphia pages|");
    expect(t).not.toContain("New conversation");
  });

  it("says plainly when plans come from rules", () => {
    expect(t).toContain("Plans come from Lucy’s built-in rules here, because Claude is not configured.");
  });

  it("has a labelled request field with the agreed placeholder", () => {
    expect(h).toMatch(/<label for="lucy-request" class="sr-only">Request for Lucy<\/label>/);
    expect(h).toContain('placeholder="Ask Lucy to find, rank or prepare…"');
    expect(h).toMatch(/<textarea[^>]*maxLength="500"/i);
  });
});

describe("Lucy: a turn still working when the page opens", () => {
  const h = wrap(<Lucy />, sampleLucyWorking);
  const t = text(h);

  it("shows progress, offers Continue rather than starting, and turns Send into Stop", () => {
    expect(t).toContain("|Running, 3 of 5|");
    expect(t).toContain("This request was still running when the page opened.");
    expect(t).toContain("Continue");
    expect(h).not.toContain('aria-label="Send"');
    expect(h).toContain('aria-label="Stop"');
  });

  it("offers no follow-ups and no suggestions while it works", () => {
    expect(t).not.toContain("Try one of these");
  });
});

describe("Lucy: pieces", () => {
  it("says no “of N shown here” when every kept lead is stored", () => {
    const step = sampleLucyState.conversation!.turns[2].steps[1];
    const r = step.result as Extract<NonNullable<typeof step.result>, { kind: "leads" }>;
    for (const result of [{ ...r, total: r.rows.length }, { ...r, total: undefined }]) {
      const t = text(wrap(<StepResult result={result} title={step.step.title} />));
      expect(t).toContain("|Open in Leads|");
      expect(t).not.toContain("shown here");
    }
  });

  it("prints why saved pages were read once: not again when the step note says it", () => {
    const run = sampleProspectsSaved;
    const why = "String’s allowance for today was used up, so I read the pages saved on Dec 10, 2026.";
    const withNote = text(wrap(<StepResult result={run.result!} title={run.step.title} note={run.note} />));
    expect(withNote).not.toContain(why);
    const without = text(wrap(<StepResult result={run.result!} title={run.step.title} note="Read 3 of 4 city pages; 47 hotels found." />));
    expect(without.split(why)).toHaveLength(2);
    // First line of the caption.
    expect(without).toMatch(new RegExp(`\\|${why.replace(/[.,]/g, "\\$&")}\\|47`));
  });

  it("says a routine that was not saved, with the reason and where to sign in", () => {
    const h = wrap(<StepResult result={sampleRoutineNotSaved.result!} title="Save it" />);
    expect(text(h)).toContain("Not saved: Standing instructions need a signed-in session.");
    expect(h).toContain('href="/settings#account"');
  });

  it("prints a refused routine’s reason once: the step’s note says it, the result only links to sign in", () => {
    const h = wrap(<Turn turn={{ ...sampleUnplacedTurn, id: "t7", steps: [sampleRoutineRefused] }} latest busy={false} onSend={noop} />);
    const t = text(h);
    expect(t.split("Routines are kept for signed-in sessions only.")).toHaveLength(2);
    expect(t).not.toContain("Not saved");
    expect(t).toContain("|Skipped|");
    expect(h).toContain('href="/settings#account"');
  });

  it("says a request Lucy cannot place once, with no “Written by” and no work log", () => {
    const t = text(wrap(<Turn turn={sampleUnplacedTurn} latest busy={false} onSend={noop} />));
    expect(t.split("I can’t place that request.")).toHaveLength(2);
    expect(t).not.toContain("Written by");
    expect(t).not.toContain("Work log");
    expect(t).not.toContain("Planned by");
  });

  it("asks before removing a standing instruction", () => {
    const t = text(wrap(<ul><RoutineRow routine={sampleRoutine} confirmingInitially /></ul>));
    expect(t).toContain("|Remove?|Yes|No|");
  });

  it("shows the character count only near the limit", () => {
    const short = wrap(<Composer value="hello" onChange={noop} onSend={noop} onStop={noop} working={false} sending={false} stopping={false} />);
    expect(short).not.toContain("characters");
    const long = wrap(<Composer value={"x".repeat(470)} onChange={noop} onSend={noop} onStop={noop} working={false} sending={false} stopping={false} />);
    expect(text(long)).toContain("470 of 500 characters");
  });

  it("opens a command menu on a leading slash, with only the commands that can run", () => {
    const c = (value: string, extra: object) => wrap(<Composer value={value} onChange={noop} onSend={noop} onStop={noop} working={false} sending={false} stopping={false} onCommand={noop} {...extra} />);
    const menu = c("/", { canClear: true });
    expect(menu).toContain('role="listbox"');
    expect(text(menu)).toContain("/clear|Start a new conversation");
    expect(text(menu)).not.toContain("/stop");
    expect(c("/", { canClear: false })).not.toContain('role="listbox"');
    expect(text(c("/j", { hasJobs: true }))).toContain("/jobs|Show or hide the jobs");
    expect(c("/j", { hasJobs: false })).not.toContain('role="listbox"');
    expect(c("/st", { working: true, canClear: true })).toContain("/stop");
    expect(c("/st", { working: true, canClear: true })).not.toContain("/clear");
    expect(c("hello /", { canClear: true })).not.toContain('role="listbox"');
    expect(c("", { canClear: true })).not.toContain('role="listbox"');
  });

  it("sits on the bottom of the screen at full width", () => {
    const h = wrap(<Composer value="" onChange={noop} onSend={noop} onStop={noop} working={false} sending={false} stopping={false} />);
    expect(h).toContain("sticky bottom-0");
    expect(h).not.toContain("96px");
  });
});

describe("Lucy: classes", () => {
  it("never puts two padding or height classes for the same side on one element", () => {
    const h = wrap(<Lucy />, sampleLucyState);
    for (const m of h.matchAll(/class="([^"]+)"/g)) {
      const cls = m[1].split(/\s+/);
      const fam = (re: RegExp) => cls.filter((c) => re.test(c)).length;
      expect(fam(/^p[xl]?-/), m[1]).toBeLessThanOrEqual(1);
      expect(fam(/^p[xr]?-/), m[1]).toBeLessThanOrEqual(1);
      expect(fam(/^h-/), m[1]).toBeLessThanOrEqual(1);
      expect(fam(/^whitespace-/), m[1]).toBeLessThanOrEqual(1);
    }
  });
});
