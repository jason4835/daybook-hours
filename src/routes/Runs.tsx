import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { ArrowLeft, ChevronDown, Lock, MonitorPlay, Play, Radio } from "lucide-react";
import type { RunSummary } from "@shared/api";
import type { Brief, Run, RunStep, RunTrigger, StringCall } from "@shared/types";
import { errorMessage, useBrief, useRun, useRuns, useStartRun } from "@/api/hooks";
import { DeployPanel } from "@/components/DeployStatus";
import { RunStatusBadge, STEP_STATUS_LABEL, StepIcon, SurfaceBadge } from "@/components/RunBits";
import { followUpsSummaryText } from "@/components/sheet/FollowUps";
import { Badge, Block, BlockHeader, Button, ButtonLink, buttonClass, EmptyState, ErrorState, ExternalLink, PageHeader, Panel, PanelHeader, Skeleton, SkeletonRows } from "@/components/ui";
import { cn, count, hostOf } from "@/lib/format";
import { platformLabel } from "@/lib/platform";
import { elapsedMs, formatDuration, formatLocalDate, formatWhenNY } from "@/lib/time";

// Read as the start of a line of facts ("Started with Run now, 12 calls"), so a noun phrase, never the bare button
// name: "Run now, took 2 min" reads as an instruction.
const TRIGGER_LABEL: Record<RunTrigger, string> = { manual: "Started with Run now", daily: "Daily schedule", cli: "Command line", seed: "Seed dataset" };

/** A run whose every String call came from cache rebuilt the dataset from saved responses: say that, not "21 calls". */
export function allFromCache(totals: Run["totals"]): boolean {
  return totals.calls > 0 && totals.cached === totals.calls;
}

export function cachedRunText(totals: Run["totals"]): string {
  return `Rebuilt from cached pages, ${count(totals.credits)} credits`;
}

/** The second line of a history row. */
export function historyMetaText(run: Pick<RunSummary, "trigger" | "totals" | "keyless" | "startedAt" | "endedAt">): string {
  const lead = TRIGGER_LABEL[run.trigger];
  if (allFromCache(run.totals)) return `${lead}. ${cachedRunText(run.totals)}`;
  return `${lead}, ${count(run.totals.calls)} calls, ${formatDuration(elapsedMs(run.startedAt, run.endedAt))}${run.keyless ? ", keyless" : ""}`;
}

export function WeeklyBriefPanel({ brief, loading }: { brief: Brief | null | undefined; loading?: boolean }) {
  return (
    <Block aria-labelledby="brief-h">
      <BlockHeader id="brief-h" title="Weekly brief" meta={brief ? `Week of ${formatLocalDate(brief.weekOf)}` : undefined} />
      {loading ? (
        <div className="space-y-2" role="status" aria-label="Loading the weekly brief">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
        </div>
      ) : !brief ? (
        <EmptyState compact title="No brief yet">
          The first brief is written on Monday at 7am.
        </EmptyState>
      ) : (
        <div className="max-w-[72ch]">
          <p className="text-[14px] leading-snug font-semibold text-ink">{brief.headline}</p>
          <p className="mt-1 text-[14px] text-ink-2">{brief.summary}</p>
        </div>
      )}
    </Block>
  );
}

function BriefSection() {
  const brief = useBrief();
  if (brief.isError) {
    return (
      <Block aria-label="Weekly brief">
        <ErrorState compact title="The weekly brief didn’t load" error={brief.error} onRetry={() => brief.refetch()} />
      </Block>
    );
  }
  return <WeeklyBriefPanel brief={brief.data?.brief} loading={brief.isLoading} />;
}

function useTick(active: boolean) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setN((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [active]);
}

export default function Runs() {
  const { id } = useParams();
  const runs = useRuns();
  const start = useStartRun();
  const navigate = useNavigate();
  const selected = id ?? runs.data?.runs[0]?.id;

  const runNow = () =>
    start.mutate(undefined, {
      onSuccess: (r) => {
        toast.success("Crawl started", { description: "Steps appear here as String works through each source." });
        navigate(`/runs/${r.runId}`);
      },
      onError: (e) => toast.error("The crawl didn’t start", { description: errorMessage(e) }),
    });

  const s = runs.data?.schedule;

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8 md:py-8">
      <PageHeader
        title="Runs"
        actions={
          runs.data ? (
            runs.data.canRun ? (
              <Button variant="primary" onClick={runNow} loading={start.isPending}>
                <Play className="size-4" aria-hidden /> Run now
              </Button>
            ) : (
              <ButtonLink to="/settings#account" variant="secondary">
                <Lock className="size-4" aria-hidden /> Sign in to run a crawl
              </ButtonLink>
            )
          ) : null
        }
      />

      {runs.data?.followUps ? (
        <p className="-mt-2 mb-7 text-[13px] text-ink-2">
          <span className="mr-2 text-muted">Follow-ups</span>
          <span className="tnum">{followUpsSummaryText(runs.data.followUps)}</span>
          <span className="block text-[12px] text-muted">
            {runs.data.followUps.timer}.{runs.data.followUps.demo ? " Demo timing: waits are minutes." : ""}
          </span>
        </p>
      ) : null}

      <div className="space-y-7">
        {runs.data ? <DeployPanel status={runs.data.deploy} /> : null}

        <BriefSection />

        {runs.isError ? (
          <Block>
            <ErrorState error={runs.error} onRetry={() => runs.refetch()} />
          </Block>
        ) : (
          <div className="grid gap-x-8 gap-y-7 lg:grid-cols-[320px_minmax(0,1fr)]">
            <Panel aria-labelledby="hist-h" className={cn("self-start", id && "hidden lg:block")}>
              <PanelHeader id="hist-h" title="History" meta={runs.data ? count(runs.data.runs.length) : undefined} />
              {runs.isLoading ? (
                <SkeletonRows rows={5} height={64} />
              ) : runs.data!.runs.length === 0 ? (
                <EmptyState compact title="No crawls yet">
                  {s?.dailyPaused
                    ? "The daily crawl is paused, so none runs on a schedule. Until a crawl runs, Daybook shows the bundled public dataset."
                    : `The first scheduled crawl runs ${s ? formatWhenNY(s.nextDailyAt) : "tomorrow at 6am"}. Until then Daybook shows the bundled public dataset.`}
                </EmptyState>
              ) : (
                <ol className="divide-y divide-line">
                  {runs.data!.runs.map((r) => (
                    <li key={r.id}>
                      <HistoryRow run={r} selected={r.id === selected} />
                    </li>
                  ))}
                </ol>
              )}
            </Panel>

            <div className={cn("min-w-0", !id && "hidden lg:block")}>
              {id ? (
                <Link to="/runs" className="link mb-3 inline-flex items-center gap-1 text-[13px] lg:hidden">
                  <ArrowLeft className="size-4" aria-hidden /> All runs
                </Link>
              ) : null}
              {selected ? <RunDetail id={selected} /> : runs.isLoading ? <Skeleton className="h-96" /> : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function HistoryRow({ run, selected }: { run: RunSummary; selected: boolean }) {
  return (
    <Link to={`/runs/${run.id}`} aria-current={selected ? "true" : undefined} className={cn("block px-4 py-3 transition-colors", selected ? "bg-hover" : "hover:bg-hover")}>
      <div className="flex items-center gap-2">
        <span className="text-[14px] font-semibold text-ink">{formatWhenNY(run.startedAt)}</span>
        <span className="ml-auto">
          <RunStatusBadge status={run.status} />
        </span>
      </div>
      <div className="mt-0.5 text-[12px] text-muted tnum">{historyMetaText(run)}</div>
      <div className="mt-2 flex gap-[3px]" aria-hidden>
        {run.steps.map((s) => (
          <span
            key={s.id}
            className={cn(
              "h-1 flex-1 rounded-full",
              s.status === "done" && "bg-ink",
              s.status === "running" && "pulse-dot bg-ink",
              s.status === "error" && "bg-bad",
              (s.status === "skipped" || s.status === "pending") && "bg-line-strong",
            )}
          />
        ))}
      </div>
    </Link>
  );
}

function RunDetail({ id }: { id: string }) {
  const { data, isLoading, isError, error, refetch } = useRun(id);
  const active = data?.run.status === "running" || data?.run.status === "queued";
  useTick(!!active);

  if (isLoading) {
    return (
      <div className="space-y-4" role="status" aria-label="Loading run">
        <Skeleton className="h-28" />
        <Skeleton className="h-64" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (isError) return <Block><ErrorState error={error} onRetry={() => refetch()} /></Block>;
  if (!data) return null;
  const run = data.run;

  return (
    <div className="space-y-7">
      <Block aria-labelledby="run-h">
        <BlockHeader
          id="run-h"
          title={formatWhenNY(run.startedAt)}
          meta={
            <span className="inline-flex items-center gap-2">
              <RunStatusBadge status={run.status} />
              {run.keyless ? (
                <Badge tone="neutral" tip="Ran on String’s keyless tier: Fetch and Search only, browser and integrations skipped">
                  Keyless
                </Badge>
              ) : null}
            </span>
          }
          actions={
            active ? (
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-2" aria-live="polite">
                <span aria-hidden className="pulse-dot size-2 rounded-full bg-ink" /> Updating every 2 seconds
              </span>
            ) : undefined
          }
        />
        {/* Unlike facts as separate pieces, spaced, instead of one line joined with middle dots. */}
        <p className="-mt-3 flex flex-wrap gap-x-3 text-[12px] text-muted tnum">
          <span>
            {TRIGGER_LABEL[run.trigger]}, {active ? "running for " : "took "}
            {formatDuration(elapsedMs(run.startedAt, run.endedAt))}
          </span>
          {allFromCache(run.totals) ? <span>{cachedRunText(run.totals)}</span> : null}
        </p>
        {/* One row of figures, like Today's counts: the number, then what it counts. */}
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 text-[12px] text-muted sm:grid-cols-4 xl:grid-cols-7">
          {(
            [
              ["String calls", run.totals.calls],
              ["From cache", run.totals.cached],
              ["Credits", run.totals.credits],
              ["Listings", run.totals.listings],
              ["Hotels", run.totals.hotels],
              ["Leads", run.totals.leads],
              ["Alerts", run.totals.alerts],
            ] as [string, number][]
          ).map(([k, v]) => (
            <div key={k} className="flex flex-col-reverse gap-1">
              <dt>{k}</dt>
              <dd className="font-display text-[22px] leading-none text-ink tnum">{count(v)}</dd>
            </div>
          ))}
        </dl>
        {run.error ? <p className="mt-3 text-[13px] text-bad">{run.error}</p> : null}
      </Block>

      <Block aria-labelledby="steps-h">
        <BlockHeader id="steps-h" title="Steps" meta={`${run.steps.filter((s) => s.status === "done").length} of ${run.steps.length} done`} />
        {run.steps.length === 0 ? (
          <EmptyState compact title="Queued">
            The crawl is waiting for a worker. Steps appear within a few seconds.
          </EmptyState>
        ) : (
          <ol className="space-y-2">
            {run.steps.map((s) => (
              <StepItem key={s.id} step={s} />
            ))}
          </ol>
        )}
      </Block>
    </div>
  );
}

/** "onNappr" -> "on Nappr", "tierA" -> "tier A", "lookedUp" -> "looked up". */
export function countLabel(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(" ")
    .map((w) => (w === "Nappr" || /^[A-Z]$/.test(w) ? w : w.toLowerCase()))
    .join(" ");
}

/** A step's counts as one quiet line: "480 listings, 275 hotels, 80 on Nappr". */
export function stepCountsText(counts: Record<string, number>): string {
  return Object.entries(counts)
    .map(([k, v]) => `${count(v)} ${countLabel(k)}`)
    .join(", ");
}

function StepItem({ step }: { step: RunStep }) {
  const isBrowser = step.calls.some((c) => c.surface === "browser") || !!step.watchUrl || !!step.replayUrl;
  const [showAll, setShowAll] = useState(false);
  const calls = showAll ? step.calls : step.calls.slice(0, 6);
  const dur = elapsedMs(step.startedAt, step.endedAt);
  const hasBody = isBrowser || step.calls.length > 0;

  const head = (
    <>
      <StepIcon status={step.status} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h3 className="text-[14px] font-semibold text-ink">{step.label}</h3>
          <span className="text-[12px] text-muted">{sourceLabel(step.source)}</span>
          <span className={cn("text-[12px] font-medium", step.status === "error" ? "text-bad" : step.status === "running" ? "text-ink" : "text-muted")}>
            {STEP_STATUS_LABEL[step.status]}
            {dur != null && step.status !== "pending" ? `, ${formatDuration(dur)}` : ""}
          </span>
        </div>
        {step.detail ? <p className="mt-0.5 text-[13px] text-ink-2">{step.detail}</p> : null}
        {step.skippedReason ? <p className="mt-0.5 text-[13px] text-muted">Skipped: {step.skippedReason}</p> : null}
        {step.error ? <p className="mt-0.5 text-[13px] text-bad">{step.error}</p> : null}
        {step.counts && Object.keys(step.counts).length ? <p className="mt-0.5 text-[12px] text-muted tnum">{stepCountsText(step.counts)}</p> : null}
      </div>
    </>
  );

  // A step with calls folds like a card: the summary line stays, the calls and browser view open on click. Running and failed steps start open.
  return (
    <li>
      {hasBody ? (
        <details open={step.status === "running" || step.status === "error"} className="group rounded-[10px] border border-line bg-surface">
          <summary className="flex cursor-pointer list-none items-start gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
            {head}
            <ChevronDown className="mt-0.5 size-4 shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <div className="border-t border-line px-4 pb-4">
            {isBrowser ? <BrowserView step={step} /> : null}
            {step.calls.length ? (
              <div className="relative -mx-2 mt-3 overflow-x-auto">
                <table className="w-full min-w-[620px] text-[12px]">
                  <caption className="sr-only">String calls for {step.label}</caption>
                  <thead>
                    <tr className="text-left text-muted">
                      <th scope="col" className="rounded-l-md bg-hover px-2 py-1.5 font-medium">Surface</th>
                      <th scope="col" className="bg-hover px-2 py-1.5 font-medium">Target</th>
                      <th scope="col" className="bg-hover px-2 py-1.5 font-medium">Status</th>
                      <th scope="col" className="bg-hover px-2 py-1.5 text-right font-medium">Time</th>
                      <th scope="col" className="rounded-r-md bg-hover px-2 py-1.5 font-medium">Mode</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {calls.map((c) => (
                      <CallRow key={c.id} c={c} />
                    ))}
                  </tbody>
                </table>
                {step.calls.length > 6 ? (
                  <div className="border-t border-line px-2 pt-1.5">
                    <button type="button" onClick={() => setShowAll((v) => !v)} className="link text-[12px] font-medium">
                      {showAll ? "Show fewer" : `Show all ${step.calls.length} calls`}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </details>
      ) : (
        <div className="flex items-start gap-3 rounded-[10px] border border-line bg-surface px-4 py-3">{head}</div>
      )}
    </li>
  );
}

function sourceLabel(source: RunStep["source"]): string {
  const map: Record<string, string> = { google: "Google Hotels", contacts: "Decision-makers", resolve: "Matching", score: "Scoring", radar: "Radar", alerts: "Alerts" };
  return map[source] ?? platformLabel(source);
}

function CallRow({ c }: { c: StringCall }) {
  const isUrl = /^https?:\/\//.test(c.target);
  return (
    <tr>
      <td className="px-2 py-1.5 whitespace-nowrap">
        <SurfaceBadge surface={c.surface} />
      </td>
      <td className="max-w-[340px] px-2 py-1.5">
        {isUrl ? (
          <a href={c.target} target="_blank" rel="noopener noreferrer" className="block truncate font-mono text-[12px] text-ink-2 hover:text-ink hover:underline" title={c.target}>
            <span className="text-muted">{hostOf(c.target)}</span>
            {c.target.replace(/^https?:\/\/[^/]+/, "")}
          </a>
        ) : (
          <span className="block truncate font-mono text-[12px] text-ink-2" title={c.target}>
            {c.target}
          </span>
        )}
        {c.error ? <span className="block truncate text-bad">{c.error}</span> : null}
      </td>
      <td className="px-2 py-1.5 whitespace-nowrap tnum">
        {c.ok ? <span className="text-good">OK {c.httpStatus ?? ""}</span> : <span className="text-bad">Failed {c.httpStatus ?? ""}</span>}
      </td>
      <td className="px-2 py-1.5 text-right whitespace-nowrap text-ink-2 tnum">{formatDuration(c.ms)}</td>
      <td className="px-2 py-1.5 whitespace-nowrap">
        <span className="inline-flex items-baseline gap-2">
          {c.cached ? <span className="text-muted">Cached</span> : <span className="font-semibold text-ink">Live</span>}
          {c.keyless ? <span className="text-muted">Keyless</span> : null}
          {c.credits ? <span className="text-muted tnum">{c.credits}&nbsp;cr</span> : null}
        </span>
      </td>
    </tr>
  );
}

/** String's stealth browser, on the page with a rule at its left: live while it runs (the only dark frame), recording afterwards. */
function BrowserView({ step }: { step: RunStep }) {
  const call = step.calls.find((c) => c.surface === "browser");
  const watch = step.watchUrl ?? call?.watchUrl;
  const replay = step.replayUrl ?? call?.replayUrl;
  const running = step.status === "running";
  const watchSrc = watch ? `${watch}${watch.includes("?") ? "&" : "?"}chrome=off` : undefined;

  return (
    <div className="mt-3 border-l-2 border-ink pl-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
        <MonitorPlay className="size-3.5 text-ink" aria-hidden />
        <span className="font-semibold text-ink">String stealth browser</span>
        {call?.sessionId ? <span className="min-w-0 truncate font-mono text-muted">{call.sessionId}</span> : null}
        {running && watch ? (
          <span className="ml-auto inline-flex items-center gap-1.5 font-semibold text-ink">
            <Radio className="size-3.5" aria-hidden /> Live
          </span>
        ) : null}
      </div>
      {running && watchSrc ? (
        <div className="relative mt-2 aspect-[16/10] w-full overflow-hidden rounded-lg bg-ink">
          <iframe src={watchSrc} title={`Live view: ${step.label}`} className="absolute inset-0 h-full w-full border-0" allow="fullscreen" sandbox="allow-scripts allow-same-origin" />
        </div>
      ) : running ? (
        <div className="mt-2 flex aspect-[16/10] w-full items-center justify-center rounded-lg bg-ink text-[13px] text-white/70">Connecting to the browser session…</div>
      ) : replay ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-ink-2">
          <span>Session ended. The recording shows every page it opened and each click.</span>
          <a href={replay} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "sm")}>
            <Play className="size-3.5" aria-hidden /> Watch the recording<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      ) : (
        <p className="mt-1 text-[13px] text-ink-2">
          {step.status === "skipped" ? `Not run: ${step.skippedReason ?? "needs a String API key"}.` : step.status === "pending" ? "Waiting for earlier steps." : "No recording was kept for this session."}
        </p>
      )}
      {call?.target && !running ? (
        <div className="mt-1.5 text-[12px]">
          <ExternalLink href={call.target} className="font-mono">
            {hostOf(call.target)}
          </ExternalLink>
        </div>
      ) : null}
    </div>
  );
}
