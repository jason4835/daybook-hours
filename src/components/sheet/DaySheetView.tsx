/**
 * The day sheet: one page about a hotel's own listings, for its general manager. Used as is by the public
 * page /d/:token and by the in-app preview /sheet/:hotelId. Tone: an invitation. Prints on one page.
 */
import { ViewTransition, type ViewTransitionClass } from "react";
import type { DaySheet } from "@shared/types";
import { sortPlatforms } from "@/lib/platform";
import { cn } from "@/lib/format";
import { Skeleton } from "../ui";
import { NeighboursLegend, NeighbourStrip } from "./Neighbours";
import { LiveReplyBuilder, ReplyBuilder } from "./ReplyBuilder";
import { SheetStrip } from "./SheetStrip";
import { checkedGroups, checkedName, formatSheetDate, joinAnd, NEIGHBOURS_HEADING, NIGHTS_LINE, sheetPlatformLabel, type SheetSender } from "./sheetText";
import { TONIGHT_BASIS, TONIGHT_RULES, tonightLine } from "@/lib/tonight";
import "./view-transitions.css";

function Section({ title, id, children, className }: { title: string; id: string; children: React.ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={cn("ds-avoid-break border-t border-line pt-6 print:pt-3", className)}>
      <h2 id={id} className="font-display text-[20px] leading-tight text-ink print:text-[15px]">
        {title}
      </h2>
      <div className="mt-4 print:mt-2">{children}</div>
    </section>
  );
}

export function DaySheetView({
  sheet,
  sender,
  note,
  mode,
  token,
  stripTransition,
  guest = false,
}: {
  sheet: DaySheet;
  sender?: SheetSender | null;
  note?: string | null;
  mode: "public" | "preview";
  /** In the in-app preview, a guest (not signed in): the reply button shows the reply here instead of being disabled. */
  guest?: boolean;
  /** The share token; on the public page, Send posts the marked hours through it. */
  token?: string;
  /**
   * Names the strip for the shared-element morph from the lead pane (in-app preview only). Left unset on the public
   * page, which never takes part in a view transition.
   */
  stripTransition?: { name: string; share: ViewTransitionClass };
}) {
  const date = formatSheetDate(sheet.capturedOn);
  const place = [sheet.address, sheet.neighborhood && !sheet.address?.includes(sheet.neighborhood) ? sheet.neighborhood : null].filter(Boolean).join(", ") || sheet.zoneLabel;
  const listedRows = new Map(sortPlatforms(sheet.rows).map((r) => [r.platform, r.url]));
  const { listed, notListed, notRead } = checkedGroups(sheet);

  return (
    <article
      className="ds-print-root ds-sheet mx-auto w-full max-w-[760px] text-ink"
      aria-labelledby="ds-title"
      data-mode={mode}
    >
      <header>
        <h1 id="ds-title" className="font-display text-[32px] leading-[1.1] text-ink sm:text-[40px] print:text-[26px]">
          {sheet.name}
        </h1>
        {place ? <p className="mt-2 text-[14px] text-muted print:mt-1 print:text-[11px]">{place}</p> : null}
        <p className="mt-5 text-[16px] text-ink-2 print:mt-2 print:text-[12px]">Your daytime hours, as guests see them on {date}</p>
      </header>

      <div className="mt-5 print:mt-3">
        {stripTransition ? (
          <ViewTransition name={stripTransition.name} share={stripTransition.share} default="none">
            <SheetStrip sheet={sheet} />
          </ViewTransition>
        ) : (
          <SheetStrip sheet={sheet} />
        )}
      </div>

      {sheet.facts.length ? (
        <section aria-label="What the listings show" className="ds-avoid-break mt-10 print:mt-4">
          <ul className="space-y-4 print:space-y-1.5">
            {sheet.facts.map((f, i) => (
              <li key={i} className="max-w-[62ch] border-l-2 border-line-strong pl-4 text-[17px] leading-relaxed text-ink print:pl-3 print:text-[12.5px] print:leading-snug">
                {f}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {sheet.tonight ? <TonightBlock tonight={sheet.tonight} /> : null}

      <div className="mt-10 space-y-10 print:mt-4 print:space-y-4">
        {sheet.neighbours.length ? (
          <Section title={NEIGHBOURS_HEADING} id="ds-neighbours">
            <ul className="space-y-6 print:space-y-2.5">
              {sheet.neighbours.map((n) => (
                <NeighbourStrip key={n.id} neighbour={n} hotelSold={sheet.soldHours} hotelName={sheet.name} />
              ))}
            </ul>
            <NeighboursLegend className="mt-4 print:mt-2" />
          </Section>
        ) : null}

        <Section title="Which hours would you open?" id="ds-reply" className="ds-no-print">
          {mode === "public" && token ? (
            <LiveReplyBuilder token={token} hotel={sheet.name} sender={sender} />
          ) : (
            <ReplyBuilder hotel={sheet.name} sender={sender} send={{ kind: mode === "preview" && guest ? "demo" : "preview" }} />
          )}
        </Section>

        {note?.trim() || sender?.name ? (
          <section aria-label="From" className="ds-avoid-break border-t border-line pt-6 print:pt-3">
            {note?.trim() ? (
              <p className="max-w-[62ch] text-[16px] leading-relaxed whitespace-pre-line text-ink-2 print:text-[12px] print:leading-snug">{note.trim()}</p>
            ) : null}
            {sender?.name ? (
              <p className={cn("text-[14px] print:text-[11.5px]", note?.trim() && "mt-4 print:mt-2")}>
                <span className="font-semibold text-ink">{sender.name}</span>
                {/* A signature: name, then title and company on their own line, then the address. */}
                {sender.title || sender.company ? <span className="block text-muted">{[sender.title, sender.company].filter(Boolean).join(", ")}</span> : null}
                {sender.email ? <span className="block text-muted">{sender.email}</span> : null}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>

      <footer className="mt-12 border-t border-line pt-4 text-[12px] leading-relaxed text-muted print:mt-4 print:pt-2 print:text-[9.5px] print:leading-snug">
        <p>
          Sites checked on {date}:{" "}
          {listed.length ? (
            <>
              {listed.map((c, i) => {
                const url = listedRows.get(c.platform);
                const name = checkedName(c, sheet.capturedOn);
                return (
                  <span key={c.platform}>
                    {i > 0 ? (i === listed.length - 1 ? " and " : ", ") : null}
                    {url ? (
                      <a href={url} target="_blank" rel="noopener noreferrer" className="link text-muted">
                        {name}
                      </a>
                    ) : (
                      name
                    )}
                  </span>
                );
              })}{" "}
              (listed)
            </>
          ) : null}
          {listed.length && notListed.length ? "; " : null}
          {notListed.length ? `${joinAnd(notListed.map((c) => checkedName(c, sheet.capturedOn)))} (not listed)` : null}
          {!listed.length && !notListed.length ? "none read" : null}.
          {notRead.length ? ` Not read in this crawl: ${joinAnd(notRead.map((c) => sheetPlatformLabel(c.platform)))}.` : null}
        </p>
        <p>{NIGHTS_LINE}</p>
        <p>Listings only: this page shows what is offered for sale, not what was booked.</p>
        <p className="mt-2 text-faint">Made with Daybook</p>
      </footer>
    </article>
  );
}

/**
 * One line: the hotel's day price against the night's lowest rate at the same hotel, then a footnote with the industry
 * rules it is read against and what each price counts. Shown only when both prices exist (the sheet carries `tonight`
 * only then); with no rate there is no line. The heading names no day, since a shared sheet is read days later.
 */
function TonightBlock({ tonight }: { tonight: NonNullable<DaySheet["tonight"]> }) {
  return (
    <section aria-labelledby="ds-tonight" className="ds-avoid-break mt-8 print:mt-3">
      <h2 id="ds-tonight" className="text-[13px] font-semibold text-muted print:text-[10.5px]">
        Against the overnight rate
      </h2>
      <p className="mt-1 max-w-[62ch] text-[17px] leading-relaxed text-ink print:text-[12.5px] print:leading-snug">
        {tonightLine(tonight)}{" "}
        <a href={tonight.overnight.url} target="_blank" rel="noopener noreferrer" className="link text-[14px] text-muted print:hidden">
          Google Hotels
        </a>
      </p>
      <p className="mt-2 max-w-[70ch] text-[12px] leading-relaxed text-muted print:text-[9.5px] print:leading-snug">
        {TONIGHT_RULES.map((r, i) => (
          <span key={r.url}>
            {i > 0 ? " " : null}
            {r.text}{" "}
            <a href={r.url} target="_blank" rel="noopener noreferrer" className="link text-muted">
              ({r.label})
            </a>
          </span>
        ))}{" "}
        {TONIGHT_BASIS}
      </p>
    </section>
  );
}

/** Same footprint as the page, so nothing shifts when it arrives. */
export function DaySheetSkeleton() {
  return (
    <div role="status" aria-label="Loading the day sheet" className="mx-auto w-full max-w-[760px]">
      <Skeleton className="h-10 w-3/4" />
      <Skeleton className="mt-3 h-4 w-1/2" />
      <Skeleton className="mt-6 h-4 w-2/3" />
      <div className="mt-6 space-y-2">
        <Skeleton className="h-5 w-full" />
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
      <div className="mt-10 space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-5" style={{ width: `${88 - i * 12}%` }} />
        ))}
      </div>
    </div>
  );
}
