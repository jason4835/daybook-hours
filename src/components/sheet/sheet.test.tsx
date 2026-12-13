import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rangeMask } from "@shared/hours";
import { ApiError } from "@/api/client";
import {
  sampleLink,
  sampleSender,
  sampleSenderNoEmail,
  sampleSheet,
  sampleSheetNoWindows,
  sampleSheetResortPassOnly,
  sampleReplies,
  sampleSheetResponse,
  sampleSheetWithStatus,
} from "@/dev/samples.sheet";
import { isGone } from "@/routes/PublicSheet";
import { DaySheetCardView, letBrowserHandleClick, RepliesList, SHEET_STRIP_SHARE, sheetStripName } from "./DaySheetCard";
import { DaySheetView } from "./DaySheetView";
import { ReplyBuilder } from "./ReplyBuilder";
import { NEEDS_PASSCODE, ShareControlsView } from "./ShareControls";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FLAG_LABEL } from "@/components/LeadDetailPane";
import { DEMO_BUTTON, DEMO_HINT, demoReply, HourPicker, PREVIEW_SEND_NOTE, RECORDS_NOTHING, type SendState } from "./ReplyBuilder";
import { api } from "@/api/client";
import type { DaySheetReply } from "@shared/types";
import { SheetLinkAction } from "./SheetLinkAction";
import { SheetStrip } from "./SheetStrip";
import { buildReplyRequest, hoursText, insertSheetLink, sheetPlatformLabel, shortHotelName, paintHours, replyAction, replyBody, replyLine, replySubject, toggleHour } from "./sheetText";

/** Visible-ish text: tags stripped, entities decoded enough for these assertions. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const noop = () => {};

afterEach(() => vi.restoreAllMocks());

describe("the hotel's strip", () => {
  it("has a text alternative listing each site's windows, prices and the hours no site sells by the day", () => {
    const html = renderToStaticMarkup(<SheetStrip sheet={sampleSheet} />);
    const table = html.slice(html.indexOf("<table"), html.indexOf("</table>"));
    // sr-only on a wrapper, not the table (a table ignores its 1px width and widens the page)
    expect(html).toContain('<div class="sr-only"><table>');
    const t = text(table);
    expect(t).toContain("Hours each site sells a room at Garnet House Midtown, as listed on Friday, December 11");
    expect(t).toContain("Dayuse 10am–5pm from $95");
    expect(t).toContain("HotelsByDay 11am–4pm from $89");
    expect(t).toContain("ResortPass Day room, hours not listed");
    expect(t).toContain("No site No site sells these hours by the day: 6am to 10am and 5pm to midnight");
  });

  it("hatches exactly the hours no site sells by the day, labelled once", () => {
    const html = renderToStaticMarkup(<SheetStrip sheet={sampleSheet} />);
    expect([...html.matchAll(/data-unsold="([^"]+)"/g)].map((m) => m[1])).toEqual(["6-10", "17-24"]);
    expect(html.match(/No site sells these hours by the day</g)).toHaveLength(1);
    // Windows are written on or beside their bars.
    expect([...html.matchAll(/data-window="([^"]+)"/g)].map((m) => m[1])).toEqual(["10am–5pm", "11am–4pm"]);
    expect(text(html)).toContain("from $95");
  });

  it("is one hatched band that says so plainly when no site shows a window", () => {
    const html = renderToStaticMarkup(<SheetStrip sheet={sampleSheetNoWindows} />);
    expect(html).toContain("data-empty-band");
    expect(html).not.toContain("data-window");
    expect(text(html)).toContain("No site we checked lists hours for a day room at your hotel");
    expect(text(html)).toContain("BYHOURS Day room, hours not listed");
    expect(text(html)).toContain("No site sells these hours by the day: 6am to midnight");
  });

  it("draws a ResortPass-only hotel as a day room with its price and link, hours not listed, never as passes", () => {
    const html = renderToStaticMarkup(<SheetStrip sheet={sampleSheetResortPassOnly} />);
    expect(html).toContain("data-empty-band");
    const t = text(html);
    expect(t).toContain("ResortPass Day room, hours not listed");
    expect(t).toContain("from $65");
    expect(html).toContain('href="https://example.com/resortpass/sample-hotel"');
    expect(t).not.toMatch(/\bpass(es)?\b/i);
  });

  it("draws a compact copy for the lead pane with the same hatching and no links", () => {
    const html = renderToStaticMarkup(<SheetStrip sheet={sampleSheet} size="compact" />);
    expect([...html.matchAll(/data-unsold="([^"]+)"/g)].map((m) => m[1])).toEqual(["6-10", "17-24"]);
    expect(html).not.toContain("<a ");
  });
});

describe("the reply builder", () => {
  const marked = paintHours(paintHours(0, 7, 9, true), 18, 20, true);

  it("turns marked hours into words", () => {
    expect(hoursText(marked)).toBe("7am to 10am and 6pm to 9pm");
    expect(hoursText(toggleHour(marked, 12))).toBe("7am to 10am, noon to 1pm and 6pm to 9pm");
    expect(hoursText(paintHours(marked, 7, 9, false))).toBe("6pm to 9pm");
    expect(hoursText(0)).toBe("");
    // Hours outside 6am to midnight are never marked.
    expect(paintHours(0, 2, 7, true)).toBe(rangeMask(6, 8));
  });

  it("is a mailto: to the sender when there is an email, with the subject and a two-line body", () => {
    const a = replyAction("Garnet House Midtown", marked, sampleSender);
    expect(a.kind).toBe("mailto");
    if (a.kind !== "mailto") return;
    expect(a.label).toBe("Reply by email");
    expect(a.href.startsWith("mailto:dana.sample%40example.com?")).toBe(true);
    const params = new URLSearchParams(a.href.slice(a.href.indexOf("?") + 1));
    expect(params.get("subject")).toBe(replySubject("Garnet House Midtown"));
    expect(params.get("subject")).toBe("Daytime hours at Garnet House Midtown");
    expect(params.get("body")).toBe("Hi Dana,\nWe would open rooms at Garnet House Midtown by day from 7am to 10am and 6pm to 9pm.");
    expect(params.get("body")!.split("\n")).toHaveLength(2);
  });

  it("is text to copy when the sender has no email, and nothing until an hour is marked", () => {
    const a = replyAction("Garnet House Midtown", marked, sampleSenderNoEmail);
    expect(a).toEqual({ kind: "copy", label: "Copy as text", text: replyBody("Garnet House Midtown", marked, sampleSenderNoEmail) });
    expect(replyAction("Garnet House Midtown", 0, sampleSender)).toEqual({ kind: "none" });
    expect(replyBody("X", marked, null).startsWith("Hello,\n")).toBe(true);
  });

  it("renders mailto and copy as secondary actions and fetches nothing on its own", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const withEmail = renderToStaticMarkup(<ReplyBuilder hotel="Garnet House Midtown" sender={sampleSender} send={live()} initialMask={marked} />);
    expect(withEmail).toContain('data-action="mailto"');
    expect(withEmail).toContain('href="mailto:dana.sample%40example.com?subject=Daytime%20hours%20at%20Garnet%20House%20Midtown');
    expect(text(withEmail)).toContain("Reply by email");
    expect(text(withEmail)).toContain("Copy as text");
    expect(text(withEmail)).toContain("You marked 7am to 10am and 6pm to 9pm");
    expect(text(withEmail)).toContain(RECORDS_NOTHING);
    expect(text(withEmail)).not.toContain("tracked");
    expect(withEmail.match(/aria-pressed="true"/g)).toHaveLength(6);

    const noEmail = renderToStaticMarkup(<ReplyBuilder hotel="Garnet House Midtown" sender={sampleSenderNoEmail} send={live()} initialMask={marked} />);
    expect(noEmail).toContain('data-action="copy"');
    expect(noEmail).not.toContain("mailto:");
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

const live = (over: Partial<Extract<SendState, { kind: "live" }>> = {}): SendState => ({ kind: "live", status: "idle", onSend: noop, onReset: noop, ...over });
const sendButton = (html: string) => /<button[^>]*data-action="send"[^>]*>/.exec(html)?.[0] ?? "";

describe("sending the hours", () => {
  const marked = paintHours(paintHours(0, 7, 9, true), 18, 20, true);
  const rb = (send: SendState, mask = marked, details = false) =>
    renderToStaticMarkup(<ReplyBuilder hotel="Garnet House Midtown" sender={sampleSender} send={send} initialMask={mask} initialDetails={details} />);

  it("says what is sent and to whom, and is disabled until an hour is marked", () => {
    const blank = rb(live(), 0);
    expect(sendButton(blank)).toContain('disabled=""');
    expect(text(blank)).toContain("Send these hours to Dana");
    expect(text(blank)).toContain("This sends the hours you marked to Dana Sample at Nappr. Nothing else is collected.");
    expect(blank).not.toContain('data-action="mailto"');
    const ready = rb(live());
    expect(sendButton(ready)).not.toContain('disabled=""');
  });

  it("keeps name and note behind 'Add your name or a note', with their limits", () => {
    expect(text(rb(live()))).toContain("Add your name or a note");
    expect(rb(live())).not.toContain("data-details");
    const open = rb(live(), marked, true);
    expect(open).toContain('maxLength="80"');
    expect(open).toContain('maxLength="500"');
  });

  it("posts the mask, name and note, and only those", async () => {
    expect(buildReplyRequest(marked)).toEqual({ hours: marked });
    expect(buildReplyRequest(marked, "  Maria Lopez ", " Mornings are easy for us. ")).toEqual({ hours: marked, name: "Maria Lopez", message: "Mornings are easy for us." });
    expect(buildReplyRequest(marked, "x".repeat(90)).name).toHaveLength(80);
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchSpy);
    await api.replyToSheet("tok123", buildReplyRequest(marked, "Maria", "Mornings"));
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/d/tok123/reply");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ hours: marked, name: "Maria", message: "Mornings" });
    vi.unstubAllGlobals();
  });

  it("confirms by restating the hours, with a way to change and send again", () => {
    const html = rb(live({ status: "sent", sentMask: marked }));
    expect(html).toContain('data-send-state="sent"');
    expect(text(html)).toMatch(/Sent\. Dana now has: 7am to 10am and 6pm to 9pm ?\./);
    expect(text(html)).toContain("Change and send again");
    expect(html).not.toContain('data-action="send"');
  });

  it("explains a dead link, a rate limit and other failures inline", () => {
    const gone = text(rb(live({ status: "error", error: new ApiError(404, "not_found", "x") })));
    expect(gone).toContain("This link is no longer active.");
    expect(gone).not.toContain("Try again");
    const busy = text(rb(live({ status: "error", error: new ApiError(429, "rate_limited", "x") })));
    expect(busy).toContain("Too many tries just now. Wait a minute and send again.");
    const other = text(rb(live({ status: "error", error: new ApiError(500, "http_500", "x") })));
    expect(other).toContain("Try again");
  });

  it("is shown but disabled in the in-app preview", () => {
    const html = rb({ kind: "preview" });
    expect(sendButton(html)).toContain('disabled=""');
    expect(text(html)).toContain(PREVIEW_SEND_NOTE);
    const page = renderToStaticMarkup(<DaySheetView sheet={sampleSheet} sender={sampleSender} mode="preview" />);
    expect(sendButton(page)).toContain('disabled=""');
    expect(text(page)).toContain("Preview: sending works on the shared link.");
  });

  it("lets a guest in the in-app preview see the reply without sending anything (#66)", () => {
    const html = rb({ kind: "demo" });
    expect(sendButton(html)).not.toContain('disabled=""');
    expect(text(html)).toContain(DEMO_BUTTON);
    expect(text(html)).toContain(DEMO_HINT);
    expect(text(html)).not.toMatch(/Send these hours|Sending|Sent\./);
    expect(text(html)).not.toContain(RECORDS_NOTHING);
    expect(sendButton(rb({ kind: "demo" }, 0))).toContain('disabled=""');
    // Only the guest preview gets it: signed in, and on the shared link, nothing changes.
    const guestPage = renderToStaticMarkup(<DaySheetView sheet={sampleSheet} mode="preview" guest />);
    expect(guestPage).toContain('data-send-state="demo"');
    expect(renderToStaticMarkup(<DaySheetView sheet={sampleSheet} sender={sampleSender} mode="preview" />)).toContain('data-send-state="preview"');
    const pub = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <DaySheetView sheet={sampleSheet} mode="public" token="tok" guest />
      </QueryClientProvider>,
    );
    expect(pub).toContain('data-send-state="idle"');
    expect(pub).not.toContain('data-send-state="demo"');
  });

  it("shapes the guest preview's reply as the lead shows a real one", () => {
    const r = demoReply("Garnet House Midtown", buildReplyRequest(marked, " Maria Lopez ", "Mornings are easy."), "2026-12-12T20:40:00.000Z");
    expect(replyLine(r)).toBe("Replied Dec 12, 3:40pm, Maria Lopez: would open 7am to 10am and 6pm to 9pm");
    expect(r.message).toBe("Mornings are easy.");
    expect(text(renderToStaticMarkup(<RepliesList replies={[r]} />))).toContain("“Mornings are easy.”");
  });
});

describe("the overnight rate line", () => {
  const night = { date: "2026-12-11", lowest: 315, lowestSite: "Vio.com", currency: "USD", sites: 21, url: "https://www.google.com/travel/hotels/entity/x", capturedAt: "2026-12-11T22:48:00.000Z" };
  const tonight = {
    hotelId: "garnet",
    name: "Garnet House Midtown",
    zone: "midtown" as const,
    day: { platform: "dayuse" as const, price: 129, slot: { start: "09:00", end: "15:00", durationMin: 360 }, basis: "offer" as const, date: "2026-12-11", url: "https://www.dayuse.com/x" },
    overnight: { ...night, ownSite: { site: "Garnet House", price: 420 } },
    ratio: 0.41,
    windows: [],
  };

  it("is absent when the sheet has no overnight rate", () => {
    const t = text(renderToStaticMarkup(<DaySheetView sheet={sampleSheet} mode="public" />));
    expect(t).not.toContain("Against the overnight rate");
    expect(t).not.toContain("Google Hotels");
  });

  it("is one dated line before taxes, then the footnote, with nothing else from the overnight reading", () => {
    const t = text(renderToStaticMarkup(<DaySheetView sheet={{ ...sampleSheet, tonight }} mode="public" />));
    expect(t).toContain("Against the overnight rate");
    expect(t).toContain("Your 9am–3pm room on Dayuse is listed at $129, 41% of the lowest overnight rate Google Hotels showed for the night of Dec 11 ($315 before taxes, on Vio.com).");
    expect(t).toContain("Dayuse requires hotels to price a day room at least 30% below their standard overnight rate.");
    expect(t).toContain("Under USALI (11th revised edition)");
    // The own-website offer and the per-window prices stay off the page.
    expect(t).not.toContain("$420");
    expect(t).not.toMatch(/tonight/i);
  });
});

describe("the page", () => {
  it("reads top to bottom as specified, with no sales words", () => {
    const html = renderToStaticMarkup(<DaySheetView sheet={sampleSheet} sender={sampleSender} note="A short note." mode="public" />);
    const t = text(html);
    const order = [
      "Garnet House Midtown",
      "Your daytime hours, as guests see them on Friday, December 11",
      "Your rooms are for sale by day",
      "Hotels within 800 m that sell hours no site sells for you",
      "620 m away",
      "Which hours would you open?",
      "A short note.",
      "Dana Sample Partnerships, Nappr",
      "Sites checked on Friday, December 11",
      "This page is about day stays. After check-in time, rooms are usually sold by the night.",
      "Listings only: this page shows what is offered for sale, not what was booked.",
      "Made with Daybook",
    ].map((s) => t.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(t).toMatch(/Dayuse and HotelsByDay \(listed\); Nappr, BYHOURS, DayBreakHotels and Your own website \(not listed\)/);
    expect(t).not.toContain("Hotel direct");
    expect(t).not.toMatch(/boost|unlock|revenue|demand|!/i);
    expect(t).not.toMatch(/unsold|empty|idle|\bdark\b|passes|\bslot|time band/i);
    expect(html).not.toContain("<img");
    expect(html).toContain("ds-print-root");
    expect(html).toMatch(/class="[^"]*ds-no-print[^"]*"[^>]*aria-labelledby="ds-reply"|aria-labelledby="ds-reply"[^>]*class="[^"]*ds-no-print/);
  });

  it("leaves out the neighbours section when there are none", () => {
    const t = text(renderToStaticMarkup(<DaySheetView sheet={sampleSheetNoWindows} mode="public" />));
    expect(t).not.toContain("Hotels within 800 m");
    expect(t).toContain("Send these hours");
  });

  it("names the hotel's own site 'Your own website' in rows and the footer", () => {
    expect(sheetPlatformLabel("direct")).toBe("Your own website");
    const sheet = { ...sampleSheet, rows: [...sampleSheet.rows, { ...sampleSheet.rows[0]!, platform: "direct" as const }] };
    const t = text(renderToStaticMarkup(<DaySheetView sheet={sheet} mode="public" />));
    expect(t).toContain("Your own website");
    expect(t).not.toContain("Hotel direct");
  });

  it("treats a 404 from /api/d as an inactive link, but not an unreachable API", () => {
    expect(isGone(new ApiError(404, "not_found", "Not found"))).toBe(true);
    expect(isGone(new ApiError(404, "not_json", "x"))).toBe(false);
    expect(isGone(new ApiError(500, "http_500", "x"))).toBe(false);
  });
});

describe("the share card in the lead pane", () => {
  const handlers = { onCreate: noop, onRevoke: noop };
  const card = (state: Parameters<typeof DaySheetCardView>[0]["state"]) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <DaySheetCardView hotelId={sampleSheet.hotelId} state={state} share={handlers} />
      </MemoryRouter>,
    );

  it("cannot share without the passcode", () => {
    const html = card({ status: "ready", data: sampleSheetResponse({ canShare: false }) });
    expect(html).toContain('data-share-state="locked"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?Create share link/);
    expect(text(html)).toContain(NEEDS_PASSCODE);
  });

  it("offers Create share link when it can share and there is no link", () => {
    const html = card({ status: "ready", data: sampleSheetResponse({ canShare: true }) });
    expect(html).toContain('data-share-state="none"');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>.*?Create share link/);
    expect(text(html)).not.toContain(NEEDS_PASSCODE);
    // Just the way to the full sheet and the share controls: the strip and the facts belong to the page and the sheet.
    for (const f of sampleSheet.facts) expect(text(html)).not.toContain(f);
    expect(html).not.toContain('data-size="compact"');
    expect(html).toContain(`href="/sheet/${sampleSheet.hotelId}"`);
  });

  it("shows the live link with Copy, its date, Replace link and Revoke", () => {
    const html = card({ status: "ready", data: sampleSheetResponse({ canShare: true, share: sampleLink }) });
    expect(html).toContain('data-share-state="link"');
    expect(html).toContain(`value="${sampleLink.url}"`);
    const t = text(html);
    expect(t).toContain("Copy");
    expect(t).toContain("Made December 11.");
    expect(t).toContain("Replace link");
    expect(t).toContain("Revoke");
  });

  it("fails inline with a retry, and says plainly when there is nothing public", () => {
    const failed = text(card({ status: "error", error: new ApiError(500, "http_500", "The server hit an error."), onRetry: noop }));
    expect(failed).toContain("The day sheet didn’t load. The server hit an error.");
    expect(failed).toContain("Try again");
    const none = text(card({ status: "error", error: new ApiError(404, "no_public_listing", "x"), onRetry: noop }));
    expect(none).toContain("This hotel has no public listings to build a sheet from.");
    expect(none).not.toContain("Try again");
    expect(card({ status: "loading" })).toContain('aria-label="Loading the day sheet"');
  });

  it("sits on the page in every state: a rule and a heading, no box and no inset", () => {
    for (const state of [
      { status: "loading" as const },
      { status: "error" as const, error: new ApiError(500, "http_500", "x"), onRetry: noop },
      { status: "ready" as const, data: sampleSheetResponse({ canShare: true }) },
    ]) {
      const html = card(state);
      expect(html).toMatch(/^<section class="border-t border-line-strong pt-5"/);
      expect(html).not.toContain("rounded-[10px]");
      expect(html).not.toMatch(/class="[^"]*\bp-4\b/);
    }
  });
});

describe("words on the sheet", () => {
  it("labels neighbour lanes with both hotels' names, shortened", () => {
    const html = renderToStaticMarkup(<DaySheetView sheet={sampleSheet} mode="public" />);
    const lanes = [...html.matchAll(/class="ds-col-label[^"]*" title="([^"]+)">([^<]+)</g)].map((m) => [m[1], m[2]]);
    expect(lanes).toContainEqual(["The Whitcomb", "Whitcomb"]);
    expect(lanes).toContainEqual(["Larch Hotel Bryant Park", "Larch Hotel"]);
    expect(lanes).toContainEqual(["Garnet House Midtown", "Garnet House"]);
    expect(text(html)).not.toMatch(/\bThem\b/);
    expect(shortHotelName("Hotel")).toBe("Hotel");
    expect(shortHotelName("Staypineapple, An Artful Hotel, Midtown New York")).toBe("Staypineapple");
  });

  it("lists sites checked from an old share's listed flag", () => {
    const t = text(renderToStaticMarkup(<DaySheetView sheet={sampleSheet} mode="public" />));
    expect(t).toMatch(/Dayuse and HotelsByDay \(listed\); Nappr, BYHOURS, DayBreakHotels and Your own website \(not listed\)\./);
    expect(t).not.toContain("Not read in this crawl");
  });

  it("separates sites not read in this crawl and dates a site read on another day", () => {
    const t = text(renderToStaticMarkup(<DaySheetView sheet={sampleSheetWithStatus} mode="public" />));
    expect(t).toMatch(/Dayuse and HotelsByDay \(listed\); Nappr, DayBreakHotels \(read December 9\) and Your own website \(not listed\)\./);
    expect(t).toContain("Not read in this crawl: BYHOURS.");
    expect(t).not.toMatch(/BYHOURS[^.]*\(not listed\)/);
  });
});

describe("the phone reply strip", () => {
  const html = renderToStaticMarkup(<HourPicker value={paintHours(0, 7, 9, true)} onChange={noop} label="Hours" />);
  const css = readFileSync(fileURLToPath(new URL("../../styles.css", import.meta.url)), "utf8");

  it("is two rows of nine below 640 px, cells at least 32 by 44, one row of eighteen above", () => {
    const block = css.slice(css.indexOf("/* day sheet"));
    expect(block).toMatch(/\.ds-pick \{[^}]*grid-template-columns: repeat\(9, minmax\(32px, 1fr\)\);[^}]*grid-auto-rows: 44px;/);
    expect(block).toMatch(/@media \(min-width: 640px\) \{\s*\.ds-pick \{\s*grid-template-columns: repeat\(18/);
  });

  it("keeps every hour in keyboard order through both rows, with one tab stop", () => {
    expect([...html.matchAll(/data-hour="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(Array.from({ length: 18 }, (_, i) => 6 + i));
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(17);
  });

  it("labels every third cell (each row starts labelled) and marks hours with a tick, not colour alone", () => {
    expect([...html.matchAll(/data-cell-label="true"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["6am", "9am", "noon", "3pm", "6pm", "9pm"]);
    expect(html.match(/data-mark="true"/g)).toHaveLength(3);
    expect(html).not.toContain("max-sm:hidden\" data-mark");
  });
});

describe("guests and slow links", () => {
  it("a guest's card never assumes a link and says to sign in", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <DaySheetCardView hotelId={sampleSheet.hotelId} state={{ status: "ready", data: sampleSheetResponse({ canShare: false, share: null }) }} share={{ onCreate: noop, onRevoke: noop }} />
      </MemoryRouter>,
    );
    expect(text(html)).toContain("Sign in under Settings to create a link");
    // The way to sign in is a link to it, as on the demo notice.
    expect(html).toMatch(/<a[^>]*href="\/settings#account"[^>]*>Sign in under Settings<\/a>/);
    expect(html).not.toContain("/d/");
    expect(html).not.toContain("readOnly");
    expect(renderToStaticMarkup(<SheetLinkAction body="Hi" url={undefined} editable onInsert={noop} />)).toBe("");
  });

  it("says it is creating the link, and offers a retry when it failed", () => {
    const pending = renderToStaticMarkup(<ShareControlsView canShare share={null} onCreate={noop} onRevoke={noop} creating />);
    expect(text(pending)).toContain("Creating the link…");
    const failed = text(renderToStaticMarkup(<ShareControlsView canShare share={null} onCreate={noop} onRevoke={noop} createError={new ApiError(504, "http_504", "The server took too long.")} />));
    expect(failed).toContain("The link was not made.");
    expect(failed).toContain("Try again");
  });
});

describe("the lead pane's price words", () => {
  it("uses Nappr higher / Within 5% / Nappr lower / Different stay lengths", () => {
    expect(Object.values(FLAG_LABEL)).toEqual(["Nappr higher", "Within 5%", "Nappr lower", "Different stay lengths"]);
  });
});

describe("replies on the lead's card", () => {
  const card = (replies: DaySheetReply[]) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <DaySheetCardView hotelId={sampleSheet.hotelId} state={{ status: "ready", data: { ...sampleSheetResponse(), replies } }} share={{ onCreate: noop, onRevoke: noop }} />
      </MemoryRouter>,
    );

  it("lists replies newest first, at most three, then 'and N earlier'", () => {
    const html = card(sampleReplies);
    const t = text(html);
    expect(t).toContain("Replied Dec 12, 3:40pm, Maria Lopez: would open 7am to 10am and 6pm to 9pm");
    expect(t).toContain("Mornings are easy for us");
    expect(t.indexOf("Dec 12, 3:40pm")).toBeLessThan(t.indexOf("Dec 12, 9:05am"));
    expect(t.match(/Replied /g)).toHaveLength(3);
    expect(t).toContain("and 1 earlier");
  });

  it("says the hours a reply offered in words, with no strip on the card", () => {
    const html = card(sampleReplies);
    expect(html).not.toContain("data-offered-lane");
    expect(text(html)).toContain("would open 7am to 10am and 6pm to 9pm");
  });

  it("shows no replies when there are none", () => {
    expect(text(card([]))).not.toContain("Replied");
  });
});

describe("Add sheet link", () => {
  const url = sampleLink.url;
  const body = "Hi Maria,\n\nYour rooms sell by day on Dayuse from 10am to 5pm.\n\nWould a short call work?\n\nBest,\nDana Sample\nNappr";

  it("puts the link on its own line before the sign-off, once", () => {
    const once = insertSheetLink(body, url);
    expect(once).toBe(`Hi Maria,\n\nYour rooms sell by day on Dayuse from 10am to 5pm.\n\nWould a short call work?\n\n${url}\n\nBest,\nDana Sample\nNappr`);
    expect(insertSheetLink(once, url)).toBe(once);
    expect(once.split(url)).toHaveLength(2);
  });

  it("goes at the end when there is no sign-off", () => {
    expect(insertSheetLink("Hello there.\n", url)).toBe(`Hello there.\n\n${url}`);
  });

  it("is hidden once the body holds the link, for non-drafts, and without a live link", () => {
    const show = renderToStaticMarkup(<SheetLinkAction body={body} url={url} editable onInsert={noop} />);
    expect(show).toContain("Add sheet link");
    expect(renderToStaticMarkup(<SheetLinkAction body={insertSheetLink(body, url)} url={url} editable onInsert={noop} />)).toBe("");
    expect(renderToStaticMarkup(<SheetLinkAction body={body} url={url} editable={false} onInsert={noop} />)).toBe("");
    expect(renderToStaticMarkup(<SheetLinkAction body={body} url={null} editable onInsert={noop} />)).toBe("");
  });
});

describe("the strip's view transition", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

  it("adds nothing to the page's markup, so the public sheet stays as it was", () => {
    const plain = renderToStaticMarkup(<DaySheetView sheet={sampleSheet} sender={sampleSender} note="A short note." mode="public" />);
    const named = renderToStaticMarkup(
      <DaySheetView sheet={sampleSheet} sender={sampleSender} note="A short note." mode="public" stripTransition={{ name: sheetStripName(sampleSheet.hotelId), share: SHEET_STRIP_SHARE }} />,
    );
    expect(named).toBe(plain);
    expect(plain).not.toMatch(/view-transition|sheet-strip-|vt-/);
  });

  it("is named only by the in-app preview, never by the public page", () => {
    expect(read("../../routes/PublicSheet.tsx")).not.toContain("stripTransition");
    expect(read("../../routes/SheetPreview.tsx")).toContain("stripTransition={{ name: sheetStripName(hotelId), share: SHEET_STRIP_SHARE }}");
  });

  it("plays only for the tagged navigation", () => {
    expect(SHEET_STRIP_SHARE).toEqual({ "to-sheet": "sheet-strip-morph", default: "none" });
    expect(read("./view-transitions.css")).toContain("::view-transition-group(.sheet-strip-morph)");
  });

  it("leaves the card's markup unchanged", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <DaySheetCardView hotelId={sampleSheet.hotelId} state={{ status: "ready", data: sampleSheetResponse() }} share={{ onCreate: noop, onRevoke: noop }} />
      </MemoryRouter>,
    );
    expect(html).toContain(`href="/sheet/${encodeURIComponent(sampleSheet.hotelId)}"`);
    expect(html).not.toMatch(/view-transition|vt-/);
  });

  it("lets the browser handle modified, non-primary and already-handled clicks", () => {
    const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
    expect(letBrowserHandleClick(click)).toBe(false);
    expect(letBrowserHandleClick({ ...click, metaKey: true })).toBe(true);
    expect(letBrowserHandleClick({ ...click, ctrlKey: true })).toBe(true);
    expect(letBrowserHandleClick({ ...click, shiftKey: true })).toBe(true);
    expect(letBrowserHandleClick({ ...click, altKey: true })).toBe(true);
    expect(letBrowserHandleClick({ ...click, button: 1 })).toBe(true);
    expect(letBrowserHandleClick({ ...click, button: 2 })).toBe(true);
    expect(letBrowserHandleClick({ ...click, defaultPrevented: true })).toBe(true);
  });
});
