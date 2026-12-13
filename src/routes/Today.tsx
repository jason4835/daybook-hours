/**
 * Today: a working screen for Nappr's sales staff. The date and three counts, then a deduplicated next-actions queue
 * (hotel replies first, then drafts and leads), the hours to fill (the clock's stretches as a small table, each row a link to the
 * hotels that would fill it; the chart itself lives on Radar), changes since the last crawl only when there are any,
 * and the crawler as one line. Every section is a Block: a rule above and a heading, on the page, no box.
 * Nothing here brushes hours: a `?hours=` on this page is ignored.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import type { ClockFinding, DaySheetReply } from "@shared/types";
import type { CountedClockFinding, LeadRow, Summary } from "@shared/api";
import { useClock, useReplies, useSession, useSummary } from "@/api/hooks";
import { AlertItem } from "@/components/AlertItem";
import { offeredText } from "@/components/clock/sentence";
import { formatHour, formatHourRange } from "@shared/hours";
import { ArrowRight, Reply as ReplyIcon } from "lucide-react";
import { RunStatusBadge } from "@/components/RunBits";
import { Block, BlockHeader, ErrorState, Skeleton } from "@/components/ui";
import { brushQuery } from "@/lib/brush";
import { cn, count, plural } from "@/lib/format";
import { pausedDataText } from "@/lib/platform";
import { formatLocalDate, formatWhenNY } from "@/lib/time";


/** Keep the home queue focused; the Leads screen holds the full list. */
export const NEXT_ACTION_LIMIT = 6;


export default function Today() {
  const { data, isLoading, isError, error, refetch } = useSummary();
  const session = useSession();
  // Replies are partner conversations: only a signed-in session may ask for them.
  const signedIn = session.data?.signedIn === true;
  const replies = useReplies(signedIn);
  // Next actions waits for the replies too, so they never push in above rows already drawn. A failed request counts as none.
  const actionsLoading = isLoading || session.isPending || (signedIn && replies.isPending);

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-7 md:px-8 md:py-10">
      <header className="mb-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            {/* The same title size as every other page (PageHeader). */}
            <h1 className="font-display text-[28px] leading-tight text-ink">Today</h1>
          </div>
          {data ? (
            <p className="reveal pb-1 text-xs text-muted tnum">{listingsRead(data.freshness)}</p>
          ) : isLoading ? (
            <div className="flex h-[18px] items-center pb-1"><Skeleton className="h-3 w-32" /></div>
          ) : null}
        </div>
        {!isError && <div className="mt-6"><CountsRow data={data} loading={isLoading} /></div>}
      </header>

      <div className="space-y-9">

        {isError ? (
          <>
            <div className="border-t border-line-strong pt-5">
              <ErrorState error={error} onRetry={() => refetch()} />
            </div>
            <HoursSection />
          </>
        ) : (
          <>
            <NextActions data={data} loading={actionsLoading} replies={replies.data?.replies} />
            <div className="[&_h2]:text-[17px] [&>section]:border-t-0 [&>section]:pt-0"><HoursSection /></div>
            <div className="[&_h2]:text-[17px]"><ChangesSection data={data} loading={isLoading} /></div>
            <CrawlerLine data={data} loading={isLoading} />
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Hours to fill: the clock's findings as a small table, each row a link to the leads
// ---------------------------------------------------------------------------------------------

/**
 * A finding as this section reads it: one hour (`hour`, its `market` and `nappr`) and the stretch around it that the link
 * opens (`fromHour`/`toHour`, counted by `wouldFill`). `wouldFill` is absent when the API sent no count for it.
 */
export type HoursFinding = Pick<ClockFinding, "zone" | "hour" | "fromHour" | "toHour" | "text"> &
  Partial<Pick<ClockFinding, "zoneLabel" | "market" | "nappr">> &
  Partial<Pick<CountedClockFinding, "wouldFill" | "mostlyIn">>;

/** At most this many stretches on Today; the clock itself (Radar) has them all. */
export const HOURS_ROWS = 3;

/** Leads filtered to the finding's stretch, and its zone when the finding is for one zone (as the clock's rows link). */
export function findingHref(f: Pick<ClockFinding, "zone" | "fromHour" | "toHour">): string {
  return `/leads${brushQuery({ fromHour: f.fromHour, toHour: f.toHour }, { zone: f.zone === "all" ? undefined : f.zone })}`;
}

/** Where a finding is: its zone, or for a citywide one the zones holding most of its hotels ("Mostly Midtown and JFK"). */
export function placeText(f: HoursFinding): string {
  if (f.zone !== "all") return f.zoneLabel ?? "";
  const names = (f.mostlyIn ?? []).map((z) => z.label);
  if (names.length === 0) return "Citywide";
  return `Mostly ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}`;
}

/** "12 hotels": the count on the row's link. Null when no hotel would fill it or the count is unknown. */
function pitchCount(f: HoursFinding): string | null {
  const n = f.wouldFill;
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  return `${n.toLocaleString("en-US")} ${n === 1 ? "hotel" : "hotels"}`;
}

/**
 * "5pm–9pm" when the link opens a stretch wider than the row's hour, so its count ("106 hotels to fill 5pm–9pm") is
 * never read as the hour's; null when it opens the hour alone.
 */
export function pitchStretch(f: Pick<HoursFinding, "hour" | "fromHour" | "toHour">): string | null {
  return f.fromHour === f.hour && f.toHour === f.hour + 1 ? null : formatHourRange(f).replace(" to ", "–");
}

function HoursSection() {
  // One request: each finding comes with the count behind its link. Any `?hours=` on this page is ignored.
  const q = useClock();
  const findings = q.data?.clock.findings ?? [];
  return (
    <HoursToFill
      findings={findings}
      loading={q.isPending}
      failed={q.isError && !q.data}
      retrying={q.isFetching}
      onRetry={() => q.refetch()}
    />
  );
}

/** Hour and place | on Nappr | to pitch. On a phone the coverage drops under the hours and the link stays on the right. */
const HOURS_GRID = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 sm:grid-cols-[minmax(0,1fr)_200px_128px]";

/**
 * The hours worth a look (the clock API's findings, up to three) as a small table: the hour and where, how many of the
 * hotels selling that hour Nappr shows, and a link to the ones to pitch over the stretch around it. The whole row is
 * the link. Nothing at all when there are no findings.
 */
export function HoursToFill({
  findings,
  loading,
  failed,
  retrying,
  onRetry,
}: {
  findings: readonly HoursFinding[];
  loading: boolean;
  failed: boolean;
  retrying?: boolean;
  onRetry: () => void;
}) {
  if (!loading && !failed && findings.length === 0) return null;
  const head = (
    <div aria-hidden className={cn(HOURS_GRID, "hidden border-b border-line pb-2 text-[12px] text-muted sm:grid")}>
      <span>Hours</span>
      <span>On Nappr</span>
      <span>To pitch</span>
    </div>
  );
  return (
    <Block aria-labelledby="hours-h">
      <BlockHeader id="hours-h" title="Hours to fill" />
      {loading ? (
        <div role="status" aria-label="Loading">
          {head}
          {[0, 1, 2].map((i) => (
            <div key={i} className={cn(HOURS_GRID, "border-b border-line py-3 last:border-b-0")}>
              <div className="flex h-7 items-center gap-3"><Skeleton className="h-5 w-24" /><Skeleton className="h-3 w-24" /></div>
              <div className="col-start-1 row-start-2 flex h-5 items-center gap-3 sm:col-start-auto sm:row-start-auto"><Skeleton className="h-3 w-16" /><Skeleton className="h-1 w-20" /></div>
              <div className="col-start-2 row-span-2 row-start-1 sm:col-start-auto sm:row-span-1 sm:row-start-auto"><Skeleton className="h-3 w-20" /></div>
            </div>
          ))}
        </div>
      ) : failed ? (
        <p className="text-[13px] text-muted">
          The hours didn’t load.{" "}
          <button type="button" onClick={onRetry} disabled={retrying} className="link -my-0.5 inline-flex min-h-6 items-center">
            Try again
          </button>
        </p>
      ) : (
        <div>
          {head}
          <ul aria-label="Hours to fill">
            {findings.slice(0, HOURS_ROWS).map((f, i) => {
              const pitch = pitchCount(f);
              const wider = pitchStretch(f);
              const hour = formatHour(f.hour);
              const stretch = formatHourRange(f);
              const place = placeText(f);
              const covered = typeof f.market === "number" && typeof f.nappr === "number" && f.market > 0;
              return (
                <li
                  key={`${f.zone}-${f.hour}`}
                  className={cn(HOURS_GRID, "group reveal relative border-b border-line py-3 last:border-b-0")}
                  style={{ "--i": i } as React.CSSProperties}
                >
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                    <span className="font-display text-[20px] leading-7 text-ink tnum">{hour}</span>
                    {place ? <span className="text-[13px] text-muted">{place}</span> : null}
                  </div>
                  <div className="col-start-1 row-start-2 flex items-center gap-3 sm:col-start-auto sm:row-start-auto">
                    {covered ? (
                      <>
                        <span className="w-[72px] shrink-0 text-[14px] text-ink-2 tnum">
                          <span className="sr-only">On Nappr: </span>
                          <span className="font-medium text-ink">{f.nappr}</span> of {f.market}
                        </span>
                        <span aria-hidden className="h-1 w-20 overflow-hidden rounded-full bg-line">
                          <span className="block h-full rounded-full bg-ink-2" style={{ width: `${Math.min(100, Math.round((f.nappr! / f.market!) * 100))}%` }} />
                        </span>
                      </>
                    ) : (
                      <span className="text-[14px] text-ink-2">{f.text}</span>
                    )}
                  </div>
                  <div className="col-start-2 row-span-2 row-start-1 sm:col-start-auto sm:row-span-1 sm:row-start-auto">
                    {pitch ? (
                      // The link covers the row (its ::after), so the whole row is the target.
                      <Link to={findingHref(f)} className="inline-flex min-h-6 items-center gap-1 text-[14px] font-medium text-sky-ink tnum underline-offset-4 group-hover:underline after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-sky">
                        <span>
                          {pitch}
                          {/* The stretch on its own line at every width, as the 128 px column wraps it, so the link stays narrow on a phone. */}
                          {wider ? <> to fill<br /><span className="whitespace-nowrap">{wider}</span></> : null}
                        </span>
                        <span className="sr-only"> to pitch{wider ? "" : ` for ${stretch}`}{place ? `, ${place}` : ""}</span>
                        <ArrowRight aria-hidden className="size-4" />
                      </Link>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Block>
  );
}

/** "Data last pulled Dec 11" (the dataset's age, worded the same everywhere). */
export function listingsRead(f: Pick<Summary["freshness"], "source" | "snapshotDate" | "capturedAt">): string {
  return f.source === "seed" ? `Data last pulled ${formatLocalDate(f.snapshotDate)}` : `Data last pulled ${formatWhenNY(f.capturedAt)}`;
}

// ---------------------------------------------------------------------------------------------
// Three counts, one row
// ---------------------------------------------------------------------------------------------

export function CountsRow({ data, loading }: { data?: Summary; loading: boolean }) {
  if (loading)
    return (
      <div className="grid gap-4 sm:grid-cols-3" role="status" aria-label="Loading">
        {["w-32", "w-40", "w-44"].map((w) => (
          <div key={w} className="rounded-xl border border-line-strong bg-surface px-5 py-4">
            <div className="flex h-7 items-center"><Skeleton className="h-6 w-14" /></div>
            <div className="mt-2 flex h-[18px] items-center"><Skeleton className={cn("h-3", w)} /></div>
          </div>
        ))}
      </div>
    );
  const kpis = (data?.kpis ?? []).slice(0, 3);
  if (!kpis.length) return null;
  return (
    <ul className="grid gap-4 sm:grid-cols-3" aria-label="Counts">
      {kpis.map((k, i) => {
        const tile = (
          <>
            <span className="block font-display text-[28px] leading-none text-ink tnum">{count(k.value)}</span>
            <span className="mt-2 block text-[13px] leading-snug text-ink-2">{k.label}</span>
          </>
        );
        const box = "block h-full rounded-xl border border-line-strong bg-surface px-5 py-4";
        return (
          <li key={k.key} className="reveal" style={{ "--i": i } as React.CSSProperties}>
            {k.href ? (
              <Link to={k.href} className={cn(box, "transition-colors hover:bg-hover")}>
                {tile}
              </Link>
            ) : (
              <div className={box}>{tile}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------
// Next actions: one row per hotel, prepared drafts first
// ---------------------------------------------------------------------------------------------

export function nextAction(row: LeadRow): { label: string; reason: string } {
  if (row.outreachStatus === "draft") return { label: "Review draft", reason: "A prepared message is waiting for your approval." };
  if (!row.contactName) return { label: "Find contact", reason: "Find a decision-maker before preparing outreach." };
  return { label: "Prepare outreach", reason: `Contact identified: ${row.contactName.replace(/\.$/, "")}.` };  // a guest sees "Claribel G.": one full stop, not two
}

/** Merge before limiting so a draft appearing among recommendations is never shown twice. */
export function nextActionRows(data: Pick<Summary, "topLeads" | "awaitingApproval">): LeadRow[] {
  const unique = new Map<string, LeadRow>();
  for (const row of [...data.topLeads, ...data.awaitingApproval]) unique.set(row.id, row);
  return [...unique.values()]
    .filter((row) => row.outreachStatus === "draft" || (row.outreachStatus === "none" && !row.deprioritized))
    .sort((a, b) => Number(b.outreachStatus === "draft") - Number(a.outreachStatus === "draft") || b.score - a.score || a.name.localeCompare(b.name));
}

/** The row's score as its leading column: the number large, one bar colored by the score. */
function FitScore({ row }: { row: LeadRow }) {
  const total = Math.round(row.score);
  return (
    <div role="img" aria-label={`Fit ${total} of 100`} className="w-16">
      <p className="flex items-baseline gap-0.5 tnum">
        <span className={cn("font-display text-[28px] leading-none", row.deprioritized ? "text-muted" : "text-ink")}>{total}</span>
        <span className="text-[11px] text-muted">/100</span>
      </p>
      <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-full bg-line">
        {/* Hue runs red (0) at 60 and below to green (120) at 90 and above, so the scores Today shows spread across it. */}
        <div className="h-full rounded-full" style={{ width: `${total}%`, backgroundColor: `hsl(${Math.min(Math.max((total - 60) * 4, 0), 120)} 70% 42%)` }} />
      </div>
    </div>
  );
}

const FOLLOWED_KEY = "daybook.repliesFollowed";

/** Reply ids already followed up, kept in this browser. ponytail: per browser, not per account; store it server-side if staff share machines. */
function useFollowed() {
  const [ids, setIds] = useState<Set<string>>(() => {
    try {
      return new Set<string>(JSON.parse(localStorage.getItem(FOLLOWED_KEY) ?? "[]"));
    } catch {
      return new Set();
    }
  });
  const add = (id: string) =>
    setIds((prev) => {
      const next = new Set(prev).add(id);
      try {
        localStorage.setItem(FOLLOWED_KEY, JSON.stringify([...next]));
      } catch {
        /* private mode: the row just returns on reload */
      }
      return next;
    });
  return [ids, add] as const;
}

/** The latest reply of each hotel that has not been followed up, newest first. */
export function replyRows(replies: readonly DaySheetReply[], followed: ReadonlySet<string>): DaySheetReply[] {
  const seen = new Set<string>();
  const out: DaySheetReply[] = [];
  for (const r of [...replies].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    if (seen.has(r.hotelId)) continue;
    seen.add(r.hotelId);
    if (!followed.has(r.id)) out.push(r);
  }
  return out;
}

export function NextActions({ data, loading, replies = [] }: { data?: Summary; loading: boolean; replies?: readonly DaySheetReply[] }) {
  const [followed, follow] = useFollowed();
  const replied = replyRows(replies, followed);
  const repliedIds = new Set(replied.map((r) => r.hotelId));
  const all = data ? nextActionRows(data) : [];
  const rows = all.filter((row) => !repliedIds.has(row.id));
  // Count every draft, also those of hotels shown as a reply: the reply row stands for the hotel, its draft is not gone.
  const draftIds = new Set(all.filter((row) => row.outreachStatus === "draft").map((row) => row.id));
  const waiting = draftIds.size;
  const items = [...replied.map((reply) => ({ reply })), ...rows.map((row) => ({ row }))].slice(0, NEXT_ACTION_LIMIT);
  // The drafts link earns its place only when the list is cut off before some drafts.
  const shownIds = new Set(items.map((i) => ("row" in i ? i.row.id : i.reply.hotelId)));
  const draftsCutOff = [...draftIds].some((id) => !shownIds.has(id));
  return (
    <Block rule={false} aria-labelledby="next-actions-h" className="overflow-hidden rounded-xl border border-line-strong bg-surface">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line px-5 py-5 md:px-7 md:py-6">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="next-actions-h" className="font-display text-[28px] leading-tight tracking-tight text-ink">Next actions</h2>
            {replied.length > 0 && <span className="rounded-md bg-sky-wash px-2 py-1 text-xs font-semibold text-sky-ink tnum">{count(replied.length)} {replied.length === 1 ? "reply" : "replies"} to answer</span>}
            {waiting > 0 && <span className="rounded-md bg-sky-wash px-2 py-1 text-xs font-semibold text-sky-ink tnum">{count(waiting)} {waiting === 1 ? "draft" : "drafts"} to review</span>}
          </div>
        </div>
        <Link to="/leads" className="link inline-flex min-h-6 items-center text-[13px] text-muted">View all leads</Link>
      </header>
      {loading ? (
        // Rows in the real row's grid: score, three lines of text, the button.
        <ul role="status" aria-label="Loading" className="divide-y divide-line">
          {["w-[46%]", "w-[58%]", "w-[40%]"].map((w) => (
            <li key={w} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-5 gap-y-4 px-5 py-5 sm:grid-cols-[auto_minmax(0,1fr)_auto] md:px-7">
              <div className="w-16">
                <div className="flex h-7 items-center"><Skeleton className="h-6 w-11" /></div>
                <Skeleton className="mt-2 h-1 w-16" />
              </div>
              <div className="min-w-0">
                <div className="flex h-[22px] items-center"><Skeleton className={cn("h-4", w)} /></div>
                <div className="mt-1.5 flex h-5 items-center"><Skeleton className="h-3 w-[62%]" /></div>
                <div className="mt-2 flex h-[18px] items-center"><Skeleton className="h-3 w-[28%]" /></div>
              </div>
              <Skeleton className="col-start-2 h-10 w-40 rounded-lg sm:col-start-auto" />
            </li>
          ))}
        </ul>
      ) : items.length === 0 ? (
        <p className="px-5 py-8 text-sm text-muted md:px-7">No actions waiting. <Link to="/leads" className="link">Browse leads</Link> to choose your next hotel.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Next actions">
          {items.map((item, index) => {
            const rowClass = cn("group grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-5 gap-y-4 px-5 py-5 transition-colors hover:bg-hover sm:grid-cols-[auto_minmax(0,1fr)_auto] md:px-7", index === 0 && "bg-sky-wash");
            const buttonClass = cn("col-start-2 inline-flex min-h-10 items-center justify-center gap-2 justify-self-start rounded-lg px-4 text-[13px] font-semibold sm:col-start-auto sm:min-w-40 sm:justify-self-end", index === 0 ? "bg-sky text-white group-hover:bg-sky-ink" : "border border-line-strong bg-surface text-ink-2 group-hover:border-field");
            if ("reply" in item) {
              const r = item.reply;
              return <li key={`reply-${r.id}`} data-reply-id={r.id} className="reveal" style={{ "--i": index } as React.CSSProperties}>
                <Link to={`/leads/${encodeURIComponent(r.hotelId)}`} onClick={() => follow(r.id)} className={rowClass}>
                  <div className="flex w-16 items-center" aria-hidden><ReplyIcon className="size-7 text-sky-ink" strokeWidth={1.5} /></div>
                  <div className="min-w-0">
                    <h3 className="max-w-[54ch] text-[16px] font-semibold leading-snug text-ink group-hover:underline">{r.hotelName}</h3>
                    <p className="mt-1.5 text-[13px] text-ink-2">Replied: {offeredText(r.hours)}.</p>
                    <p className="mt-2 text-xs text-muted">{r.name?.trim() || "Someone at the hotel"} · {formatWhenNY(r.createdAt)}{draftIds.has(r.hotelId) ? " · A draft is also waiting" : ""}</p>
                  </div>
                  <span className={buttonClass}>Follow up<ArrowRight className="size-4" aria-hidden /></span>
                </Link>
              </li>;
            }
            const row = item.row;
            const action = nextAction(row);
            const goal = row.segment === "convert_direct" ? "Direct partnership" : "New partner";
            return <li key={row.id} data-lead-id={row.id} className="reveal" style={{ "--i": index } as React.CSSProperties}>
              <Link to={`/leads/${encodeURIComponent(row.id)}#${action.label === "Find contact" ? "contacts" : "outreach"}`} className={rowClass}>
                <FitScore row={row} />
                <div className="min-w-0">
                  <h3 className="max-w-[54ch] text-[16px] font-semibold leading-snug text-ink group-hover:underline">{row.name}</h3>
                  <p className="mt-1.5 text-[13px] text-ink-2">{action.reason}</p>
                  <p className="mt-2 text-xs text-muted">{row.zoneLabel} · {goal}</p>
                </div>
                <span className={buttonClass}>{action.label}<ArrowRight className="size-4" aria-hidden /></span>
              </Link>
            </li>;
          })}
        </ul>
      )}
      {!loading && draftsCutOff && <div className="border-t border-line px-5 py-3 md:px-7"><Link to="/leads?status=draft" className="link inline-flex min-h-6 items-center text-[13px] text-muted">View all {plural(waiting, "draft")}</Link></div>}
    </Block>
  );
}

// ---------------------------------------------------------------------------------------------
// Changes since the last crawl: a section only when there are any
// ---------------------------------------------------------------------------------------------

/** The quiet line shown instead of the changes section when nothing changed. */
export function noChangesLine(data: Pick<Summary, "alerts" | "lastRun" | "freshness">): string {
  const baseline = !data.lastRun || data.lastRun.trigger === "seed" || data.freshness.source === "seed";
  // Not "first crawl": Runs may list earlier ones. What is true is that this reading has nothing to be compared with.
  if (baseline) return `Nothing to compare the ${formatLocalDate(data.freshness.snapshotDate)} crawl with yet. Changes appear after the next one.`;
  return `Nothing changed in the crawl of ${formatWhenNY(data.lastRun?.endedAt ?? data.lastRun?.startedAt)}.`;
}

/** Most changes shown before "Show N more". */
export const CHANGES_LIMIT = 5;

/** Worst first. What shows: the high and medium changes (all of them if none is, so the section is never empty), at most CHANGES_LIMIT. */
export function splitChanges(alerts: readonly Summary["alerts"][number][]): { shown: Summary["alerts"]; rest: Summary["alerts"] } {
  const order = { high: 0, medium: 1, low: 2 } as const;
  const sorted = [...alerts].sort((a, b) => order[a.severity] - order[b.severity]);
  const pool = sorted.some((a) => a.severity !== "low") ? sorted.filter((a) => a.severity !== "low") : sorted;
  const shown = pool.slice(0, CHANGES_LIMIT);
  return { shown, rest: sorted.filter((a) => !shown.includes(a)) };
}

export function ChangesSection({ data, loading }: { data?: Summary; loading: boolean }) {
  const [all, setAll] = useState(false);
  if (loading)
    return (
      <Block aria-labelledby="changes-h">
        <BlockHeader id="changes-h" title="What changed since the last crawl" />
        <ul role="status" aria-label="Loading" className="divide-y divide-line">
          {["w-[64%]", "w-[52%]", "w-[58%]"].map((w) => (
            <li key={w} className="flex items-center gap-3 py-3">
              <div className="w-14 shrink-0"><Skeleton className="h-3 w-10" /></div>
              <div className="flex min-w-0 flex-1 items-center"><Skeleton className={cn("h-3.5", w)} /></div>
            </li>
          ))}
        </ul>
      </Block>
    );
  if (!data) return null;
  if (data.alerts.length === 0) return <p className="text-[13px] text-muted">{noChangesLine(data)}</p>;
  const { shown, rest } = splitChanges(data.alerts);
  const rows = all ? [...shown, ...rest] : shown;
  return (
    <Block aria-labelledby="changes-h">
      <BlockHeader id="changes-h" title="What changed since the last crawl" meta={plural(data.alerts.length, "change")} />
      {/* AlertItem pads its rows for a box (px-4); on the page they start and end on the column's edges. */}
      <ul className="reveal divide-y divide-line [&>li]:px-0">
        {rows.map((a) => (
          <AlertItem key={a.id} alert={a} />
        ))}
      </ul>
      {rest.length > 0 && (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="link mt-2 inline-flex min-h-6 items-center text-[13px] text-muted">
          {all ? "Show fewer" : `Show ${rest.length} more`}
        </button>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------------------------------------
// The crawler, as one line
// ---------------------------------------------------------------------------------------------

/** "Next crawl Sat 6:00am", or "Daily crawl paused; data is the bundled reading of Dec 11" while DAYBOOK_DAILY_CRAWL=0 holds the schedule. */
export function nextCrawlText(data: Pick<Summary, "nextRunAt" | "dailyPaused"> & Partial<Pick<Summary, "freshness">>): string {
  return data.dailyPaused ? `Daily crawl paused; ${pausedDataText(data.freshness)}` : `Next crawl ${formatWhenNY(data.nextRunAt)}`;
}

function CrawlerLine({ data, loading }: { data?: Summary; loading: boolean }) {
  if (loading)
    return (
      <div role="status" aria-label="Loading" className="flex h-[18px] items-center border-t border-line pt-4 box-content">
        <Skeleton className="h-3 w-72" />
      </div>
    );
  if (!data) return null;
  const run = data.lastRun;
  return (
    <p className="reveal flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-4 text-[12px] text-muted tnum">
      {run ? (
        <>
          {/* The time is the link to that run; the badge appears only when it did not finish cleanly. */}
          <Link to={`/runs/${run.id}`} className="link">Last crawl {formatWhenNY(run.startedAt)}</Link>
          {run.status !== "done" ? <RunStatusBadge status={run.status} /> : null}
        </>
      ) : null}
      <span>{nextCrawlText(data)}</span>
      {run ? null : <Link to="/runs" className="link">Runs</Link>}
    </p>
  );
}
