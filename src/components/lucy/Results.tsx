/**
 * A finished step's result, drawn with the app's own pieces: lead rows from the Leads list, plain tables like Runs,
 * one row of counts like Today. Every list says where its figures came from and when.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import type { LucyResult } from "@shared/lucy";
import { LeadRowItem } from "@/components/LeadRowItem";
import { brushQuery } from "@/lib/brush";
import { cn, count } from "@/lib/format";
import { platformLabel } from "@/lib/platform";
import { formatMinutes } from "@/lib/time";
import { formatHourRange } from "@shared/hours";
import { listingText, marketCell, marketsCaption, marketSites, n, onNapprText, readDate, reasonRestatesListings, repeatsNote, routineText, siteCaption, sitesReadLine } from "./text";

/** Lead rows shown before "Show all". */
export const LEADS_SHOWN = 5;

/** `note` is the step's own note: a result that would only repeat it does not. */
export function StepResult({ result, title, note }: { result: LucyResult; title: string; note?: string }) {
  switch (result.kind) {
    case "leads":
      return <LeadsResult result={result} />;
    case "prospects":
      return <ProspectsResult result={result} title={title} note={note} />;
    case "markets":
      return <MarketsResult result={result} title={title} />;
    case "hours":
      return <HoursResult result={result} />;
    case "contacts":
      return <ContactsResult result={result} />;
    case "drafts":
      return <DraftsResult result={result} />;
    case "routine":
      return <RoutineResult result={result} note={note} />;
    case "pipeline":
      return <PipelineResult result={result} />;
    default:
      return null;
  }
}

const caption = "mt-2 text-[12px] text-muted tnum";

// ---------------------------------------------------------------------------------------------

function LeadsResult({ result }: { result: Extract<LucyResult, { kind: "leads" }> }) {
  const [all, setAll] = useState(false);
  const rows = all ? result.rows : result.rows.slice(0, LEADS_SHOWN);
  // Only the first rows are stored (at most 25); `total` is how many the step kept. Older results have no `total`.
  const total = result.total ?? result.rows.length;
  const partial = total > result.rows.length;
  return (
    <div>
      {result.rows.length === 0 ? (
        <p className="text-[13px] text-muted">No lead matched.</p>
      ) : (
        <ul>
          {rows.map((r, i) => (
            <li key={r.id}>
              {/* Numbered in this list (1, 2, 3), not by the hotel's place in the whole Leads list. */}
              <LeadRowItem row={{ ...r, rank: i + 1 }} to={`/leads/${r.id}`} compact flush />
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted tnum">
        {result.rows.length > LEADS_SHOWN ? (
          <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="link inline-flex min-h-6 items-center font-medium">
            {all ? "Show fewer" : partial ? `Show the first ${count(result.rows.length)}` : `Show all ${count(result.rows.length)}`}
          </button>
        ) : null}
        <Link to={`/leads${result.leadsQuery}`} className="link inline-flex min-h-6 items-center">
          Open in Leads
        </Link>
        {partial ? (
          <span>
            {count(result.rows.length)} of {count(total)} shown here
          </span>
        ) : null}
        <span>Listings read {readDate(result.readOn)}</span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

// The first two columns stay put while the rest scroll sideways, so the hotel or market stays readable on a phone.
const stickyRank = "sticky left-0 z-[1] w-10 min-w-10 bg-surface";
const stickyName = "sticky left-10 z-[1] bg-surface shadow-[inset_-1px_0_0_var(--color-line)]";
const th = "py-1.5 font-medium";

const ON_NAPPR_ALL: Record<"yes" | "no" | "unknown", string> = {
  yes: "all on Nappr’s public page",
  no: "none on Nappr’s public page",
  unknown: "whether they are on Nappr is not known",
};

function ProspectsResult({ result, title, note }: { result: Extract<LucyResult, { kind: "prospects" }>; title: string; note?: string }) {
  // Why saved pages were read: printed once, so not here when the step's note already says it.
  const savedBecause = result.savedBecause && !repeatsNote(result.savedBecause, note) ? result.savedBecause : null;
  // "On Nappr" gets a column only when the rows differ; otherwise the one value is said once, in the caption.
  const onNapprValues = [...new Set(result.rows.map((r) => r.onNappr))];
  const showOnNappr = onNapprValues.length > 1;
  const onNapprAll = onNapprValues.length === 1 ? onNapprValues[0] : null;
  // One line for how the pages were read; each site's count and source in its hover.
  const readLine = sitesReadLine(result.sites, result.readOn);
  const siteDetail = [
    ...result.sites.map((s) => siteCaption(s, result.readOn)),
    ...result.unread.map((u) => `${platformLabel(u.platform)}: not read. ${u.reason}`),
  ].join("\n");
  return (
    <div>
      {result.rows.length === 0 ? (
        <p className="text-[13px] text-muted">No hotel found on the pages that could be read.</p>
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[640px] text-[13px]">
            <caption className="sr-only">
              {title}: {result.market.name}, {result.market.state}
            </caption>
            <thead>
              <tr className="border-b border-line text-left text-[12px] text-muted">
                <th scope="col" className={cn(th, stickyRank, "pr-2 pl-2 text-right")}>
                  #
                </th>
                <th scope="col" className={cn(th, stickyName, "w-[150px] px-2 sm:w-[220px]")}>
                  Hotel
                </th>
                <th scope="col" className={cn(th, "px-2")}>
                  Where it sells
                </th>
                {showOnNappr ? (
                  <th scope="col" className={cn(th, "px-2")}>
                    On Nappr
                  </th>
                ) : null}
                <th scope="col" className={cn(th, "pr-3 pl-2 text-right")}>
                  Score
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {result.rows.map((r, i) => (
                <tr key={r.id} className="align-top">
                  <td className={cn(stickyRank, "py-2 pr-2 pl-2 text-right text-[12px] text-muted tnum")}>{i + 1}</td>
                  <th scope="row" className={cn(stickyName, "px-2 py-2 text-left font-normal")}>
                    <span className="block font-semibold text-ink">{r.name}</span>
                    <span className="block text-[12px] text-muted tnum">
                      {[r.neighborhood, r.rating != null ? `${r.rating.toFixed(1)}/5` : null].filter(Boolean).join(", ") || "No rating"}
                    </span>
                    {r.reasons[0] && !reasonRestatesListings(r.reasons[0]) ? <span className="mt-0.5 block text-[12px] text-ink-2">{r.reasons[0]}</span> : null}
                  </th>
                  <td className="px-2 py-2 text-[12px] text-ink-2 tnum">
                    <ul>
                      {r.listings.map((l, j) => (
                        <li key={`${l.platform}-${j}`} className="whitespace-nowrap">
                          {listingText(l)}
                        </li>
                      ))}
                    </ul>
                  </td>
                  {showOnNappr ? <td className="px-2 py-2 whitespace-nowrap">{onNapprText(r.onNappr)}</td> : null}
                  <td className="py-2 pr-3 pl-2 text-right font-semibold tnum">{r.score}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ul className={cn(caption, "space-y-0.5")}>
        {savedBecause ? <li>{savedBecause}</li> : null}
        <li>
          {n(result.matched, "hotel")} found in {result.market.name}
          {result.matched > result.rows.length ? `, the first ${count(result.rows.length)} shown` : ""}
          {onNapprAll ? `; ${ON_NAPPR_ALL[onNapprAll]}` : ""}
        </li>
        {readLine || result.unread.length ? (
          <li>
            <span data-tip={siteDetail} aria-description={siteDetail}>
              {readLine}
              {result.unread.length ? `${readLine ? "; " : ""}${n(result.unread.length, "site")} not read` : ""}
            </span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function cell(v: number | null | undefined | "none" | "unread") {
  if (v === "none") {
    return (
      <span className="text-muted">
        <span aria-hidden>–</span>
        <span className="sr-only">no page for this city</span>
      </span>
    );
  }
  return v == null || v === "unread" ? <span className="text-[12px] text-muted">not read</span> : count(v);
}

function MarketsResult({ result, title }: { result: Extract<LucyResult, { kind: "markets" }>; title: string }) {
  const sites = marketSites(result.rows);
  return (
    <div>
      {result.rows.length === 0 ? (
        <p className="text-[13px] text-muted">No market page could be read.</p>
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-line bg-surface">
          <table className={cn("w-full text-[13px]", sites.length > 2 ? "min-w-[680px]" : "min-w-[560px]")}>
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="border-b border-line text-left text-[12px] text-muted">
                <th scope="col" className={cn(th, stickyRank, "pr-2 pl-2 text-right")}>
                  #
                </th>
                <th scope="col" className={cn(th, stickyName, "w-[160px] px-2 sm:w-[260px]")}>
                  Market
                </th>
                {sites.map((p) => (
                  <th key={p} scope="col" className={cn(th, "px-2 text-right")}>
                    {platformLabel(p)}
                  </th>
                ))}
                <th scope="col" className={cn(th, "px-2 text-right")}>
                  Nappr’s page
                </th>
                <th scope="col" className={cn(th, "pr-3 pl-2 text-right")}>
                  Gap
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {result.rows.map((r, i) => (
                <tr key={r.market.id} className="align-top">
                  <td className={cn(stickyRank, "py-2 pr-2 pl-2 text-right text-[12px] text-muted tnum")}>{i + 1}</td>
                  <th scope="row" className={cn(stickyName, "px-2 py-2 text-left font-normal")}>
                    <span className="block font-semibold text-ink">
                      {r.market.name}, {r.market.state}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-ink-2">{r.text}</span>
                  </th>
                  {sites.map((p) => (
                    <td key={p} className="px-2 py-2 text-right tnum">
                      {cell(marketCell(r.counts, p))}
                    </td>
                  ))}
                  <td className="px-2 py-2 text-right tnum">{cell(r.napprPublic)}</td>
                  <td className="py-2 pr-3 pl-2 text-right font-semibold tnum">{cell(r.gap)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className={caption}>{marketsCaption(result.rows, result.readOn, sites)}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

/** One row per hour: the hotels selling a day room then, how many Nappr's page shows, and the ones it misses. */
function HoursResult({ result }: { result: Extract<LucyResult, { kind: "hours" }> }) {
  return (
    <div>
      {result.findings.length === 0 ? (
        <p className="text-[13px] text-muted">No hour stands out in the New York day.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[480px] text-[13px]">
            <caption className="sr-only">Hours of the New York day Nappr’s page shows least</caption>
            <thead>
              <tr className="border-b border-line text-left text-[12px] text-muted">
                <th scope="col" className={cn(th, "pr-2 pl-3")}>
                  When
                </th>
                <th scope="col" className={cn(th, "px-2 text-right")}>
                  Hotels selling
                </th>
                <th scope="col" className={cn(th, "px-2 text-right")}>
                  On Nappr’s page
                </th>
                <th scope="col" className={cn(th, "pr-3 pl-2 text-right")}>
                  Missing
                </th>
              </tr>
            </thead>
            <tbody>
              {result.findings.map((f) => (
                <tr key={`${f.zone}-${f.fromHour}-${f.toHour}`} className="align-top">
                  <th scope="row" className="py-2 pr-2 pl-3 text-left font-normal">
                    <Link to={`/radar${brushQuery({ fromHour: f.fromHour, toHour: f.toHour })}`} className="link font-semibold text-ink">
                      {"hour" in f ? formatMinutes(f.hour * 60) : formatHourRange(f)}
                    </Link>
                    <span className="block text-[12px] text-muted">
                      {f.zoneLabel}
                      {f.context ? `. ${f.context}` : ""}
                    </span>
                  </th>
                  <td className="px-2 py-2 text-right tnum">{count(f.market)}</td>
                  <td className="px-2 py-2 text-right tnum">{count(f.nappr)}</td>
                  <td className="py-2 pr-3 pl-2 text-right font-semibold tnum">{count(f.market - f.nappr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className={caption}>Each hour opens Radar with its stretch brushed. Listings read {readDate(result.readOn)}.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function ContactsResult({ result }: { result: Extract<LucyResult, { kind: "contacts" }> }) {
  return (
    <div>
      {result.looked.length ? (
        <ul className="space-y-1">
          {result.looked.map((h) => (
            <li key={h.leadId} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
              <Link to={`/leads/${h.leadId}`} className="link font-medium">
                {h.name}
              </Link>
              <span className="text-muted tnum">{h.found ? `${n(h.found, "person", "people")} found` : "No one found"}</span>
              {h.top ? (
                <span className="text-ink-2">
                  {h.top.name}, {h.top.title}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {result.skipped > 0 ? (
        <p className={caption}>
          {n(result.skipped, "hotel")} not looked up{result.skippedReason ? `: ${result.skippedReason}` : "."}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function DraftsResult({ result }: { result: Extract<LucyResult, { kind: "drafts" }> }) {
  return (
    <div className="text-[13px]">
      <p className="text-[14px] text-ink">
        {result.prepared === 0
          ? "No draft prepared."
          : `${n(result.prepared, "draft")} prepared. ${result.prepared === 1 ? "It is" : "They are"} waiting for your approval.`}
      </p>
      {result.sample.length ? (
        <ul className="mt-1.5 space-y-0.5">
          {result.sample.map((d) => (
            <li key={d.leadId} className="flex min-w-0 flex-wrap gap-x-1.5">
              <Link to={`/leads/${d.leadId}`} className="link">
                {d.name}
              </Link>
              <span className="min-w-0 text-ink-2">“{d.subject}”</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className={caption}>
        Written from the template.
        {result.alreadyHad ? ` ${n(result.alreadyHad, "hotel")} already had one and ${result.alreadyHad === 1 ? "was" : "were"} left alone.` : ""} {n(result.remaining, "lead")}{" "}
        still {result.remaining === 1 ? "has" : "have"} no draft.
      </p>
      <p className="mt-1.5">
        <Link to="/leads?status=draft" className="link inline-flex min-h-6 items-center">
          Review drafts in Leads
        </Link>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function RoutineResult({ result, note }: { result: Extract<LucyResult, { kind: "routine" }>; note?: string }) {
  if (result.saved) {
    return (
      <p className="text-[14px] text-ink">
        Saved: {result.routine ? `${routineText(result.routine).charAt(0).toLowerCase()}${routineText(result.routine).slice(1)}.` : "it runs after each morning’s crawl."}{" "}
        <span className="text-[13px] text-muted">It prepares drafts only; you still approve and send each one.</span>
      </p>
    );
  }
  // The step's note already says why (a guest's refused routine): print the reason once, and only the link here.
  const link = (
    <Link to="/settings#account" className="link text-[13px]">
      Sign in under Settings
    </Link>
  );
  if (repeatsNote(result.reason, note)) return <p>{link}</p>;
  return (
    <p className="text-[14px] text-ink">
      Not saved{result.reason ? `: ${result.reason}` : "."} {link}
    </p>
  );
}

// ---------------------------------------------------------------------------------------------

export function pipelineCounts(r: Extract<LucyResult, { kind: "pipeline" }>): [string, number][] {
  return [
    ["drafts to review", r.drafts],
    ["approved", r.approved],
    ["sent", r.sent],
    ["skipped", r.skipped],
    ["replies", r.replies],
    ["leads without a draft", r.withoutDraft],
  ];
}

function PipelineResult({ result }: { result: Extract<LucyResult, { kind: "pipeline" }> }) {
  return (
    <ul className="flex flex-wrap items-baseline gap-x-6 gap-y-2 text-[13px] text-ink-2" aria-label="Pipeline counts">
      {pipelineCounts(result).map(([label, v]) => (
        <li key={label}>
          <span className="font-display text-[20px] leading-none text-ink tnum">{count(v)}</span> {label}
        </li>
      ))}
    </ul>
  );
}
