import { memo, type Ref } from "react";
import { Link } from "react-router-dom";
import { Check, CircleSlash, Reply, Send, Star } from "lucide-react";
import type { LeadRow } from "@shared/api";
import type { OutreachStatus } from "@shared/types";
import { cn, money } from "@/lib/format";
import { offeredText } from "./clock/sentence";
import { impliedMultiplier } from "@/lib/score";
import { rowTips } from "@/lib/rowTips";
import { platformLabel } from "@/lib/platform";
import { PLATFORM_ORDER } from "@shared/constants";
import { NapprStatusBadge } from "./Presence";
import { ScoreCompact } from "./ScoreBar";
import { Badge, Skeleton } from "./ui";

/** Boxed in the editor, where it is the state being worked on; quiet text in a list row. */
export function OutreachStatusBadge({ status, className, boxed = true }: { status: OutreachStatus | "none"; className?: string; boxed?: boolean }) {
  switch (status) {
    case "draft":
      return (
        <Badge tone="sky" boxed={boxed} className={className}>
          Draft to review
        </Badge>
      );
    case "approved":
      return (
        <Badge tone="good" boxed={boxed} className={className}>
          <Check className="size-3" aria-hidden strokeWidth={3} /> Approved
        </Badge>
      );
    case "skipped":
      return (
        <Badge tone="neutral" boxed={boxed} className={className}>
          <CircleSlash className="size-3" aria-hidden /> Skipped
        </Badge>
      );
    case "sent":
      return (
        <Badge tone="ink" boxed={boxed} className={className}>
          <Send className="size-3" aria-hidden /> Sent
        </Badge>
      );
    default:
      return null;
  }
}

/** "Replied: would open 7am to 10am", with an icon; the words carry it, colour only repeats it. */
export function RepliedMark({ mask, className }: { mask: number; className?: string }) {
  return (
    <p className={cn("mt-2 flex items-center gap-2 text-[12px] font-medium text-good tnum", className)}>
      <Reply className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0">Replied: {offeredText(mask)}</span>
    </p>
  );
}

export function rowStripRows(row: Pick<LeadRow, "slots">) {
  const map = new Map<string, { platform: LeadRow["slots"][number]["platform"]; slots: { start: string; end: string }[] }>();
  for (const s of row.slots) {
    const r = map.get(s.platform) ?? { platform: s.platform, slots: [] };
    r.slots.push({ start: s.start, end: s.end });
    map.set(s.platform, r);
  }
  return [...map.values()];
}

/**
 * Memoised: on the Leads list a j/k press or filter change re-renders only the rows whose props changed.
 * Only what the row cannot say itself carries a plain-text explanation in `data-tip` (the score and the Nappr status), so the
 * pointer crossing a row raises at most two, not a dozen. Each uses shown by the one shared hover layer (HoverTips, mounted in
 * AppShell), so a list of 290 rows mounts no tooltip per element. Screen readers get the same facts from the labels.
 */
/** Rows' placeholders while the list loads: the same rank column, name, meta, score and badge line as a real row. */
export function LeadRowSkeletons({ rows = 8 }: { rows?: number }) {
  return (
    <ol role="status" aria-label="Loading leads" className="divide-y divide-line">
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} className="flex items-start gap-3 px-4 py-3">
          <div className="flex h-[21px] w-6 shrink-0 items-center justify-end">
            <Skeleton className="h-3 w-3" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex h-[21px] items-center">
                  <Skeleton className="h-3.5" style={{ width: `${48 + ((i * 13) % 28)}%` }} />
                </div>
                <div className="mt-0.5 flex h-[18px] items-center">
                  <Skeleton className="h-3 w-2/5" />
                </div>
              </div>
              <div className="flex h-[21px] min-w-10 items-center justify-end">
                <Skeleton className="h-4 w-7" />
              </div>
            </div>
            <div className="mt-2 flex h-6 items-center gap-2">
              <Skeleton className="h-6 w-36 rounded-md" />
              <Skeleton className="h-3 w-28" />
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The sites Nappr is compared against: every platform but Nappr itself. */
const SITES = PLATFORM_ORDER.filter((p) => p !== "nappr");

export const LeadRowItem = memo(function LeadRowItem({
  row,
  to,
  selected,
  compact,
  flush,
  onClick,
  ref,
}: {
  row: LeadRow;
  to: string;
  selected?: boolean;
  compact?: boolean;
  /**
   * For a list that sits on the page (Today): the text starts and ends on the column's edges and the hover tint reaches
   * 8 px past them, with rounded corners, instead of filling a box edge to edge.
   */
  flush?: boolean;
  onClick?: () => void;
  /** React 19 passes `ref` as an ordinary prop. */
  ref?: Ref<HTMLAnchorElement>;
}) {
  const points = { evidence: row.evidence, location: row.location, relationship: row.relationship };
  const tips = rowTips(row);
  const listed = SITES.filter((p) => row.platforms.includes(p));
  return (
    <Link
      ref={ref}
      to={to}
      data-lead-id={row.id}
      onClick={onClick}
      aria-current={selected ? "true" : undefined}
      className={cn(
        // Below lg a sticky bar covers the top of the page: 112 px clears the phone header (101 px). The Leads list,
        // which also has a sticky filter bar, sets a larger margin on its rows.
        "@container group relative block py-3 transition-colors duration-150 outline-offset-[-2px] max-lg:scroll-mt-28",
        flush ? "-mx-2 rounded-md px-2" : "px-4",
        selected ? "bg-hover" : "hover:bg-hover active:bg-hover",
      )}
    >
      <div className="flex items-start gap-3">
        {/* A plain span's aria-label is not read; the word "Rank" is there for screen readers as text. */}
        <span className="w-6 shrink-0 text-right text-[12px] leading-[21px] text-muted tnum">
          <span className="sr-only">Rank </span>
          {row.rank}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className={cn("truncate text-[14px] font-medium", row.deprioritized ? "text-ink-2" : "text-ink")}>
                {row.name}
              </div>
              <div className="mt-0.5 flex items-center gap-x-2 text-[12px] text-muted">
                <span className="truncate">{row.zoneLabel}</span>
                {row.rating != null ? (
                  <span className="inline-flex shrink-0 items-center gap-1 tnum">
                    <Star className="size-3 fill-current text-ink-2" aria-hidden />
                    <span aria-hidden>{row.rating.toFixed(1)}/5</span>
                    <span className="sr-only">rated {row.rating.toFixed(1)} out of 5</span>
                  </span>
                ) : null}
                {row.fromPrice != null && !compact ? (
                  <span className="hidden shrink-0 tnum whitespace-nowrap @[25rem]:inline">
                    from {money(row.fromPrice)}
                  </span>
                ) : null}
                {row.followUpDraft ? (
                  <Badge tone="sky" boxed={false} className="ml-auto shrink-0 pl-2">
                    {row.followUpDraft === "final" ? "Last note to review" : "Reminder to review"}
                  </Badge>
                ) : (
                  <OutreachStatusBadge status={row.outreachStatus} boxed={false} className="ml-auto shrink-0 pl-2" />
                )}
              </div>
            </div>
            <ScoreCompact
              total={row.score}
              points={points}
              multiplier={impliedMultiplier(row.score, points)}
              deprioritized={row.deprioritized}
              focusable={false}
              tip={tips.score}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-2">
            <NapprStatusBadge status={row.napprStatus} via={row.napprVia} size="sm" tip={tips.nappr} />
            {!compact ? (
              <span className="text-[12px] text-muted tnum">
                On {listed.length} of {SITES.length} competitors
                <span className="sr-only">: {listed.length ? listed.map(platformLabel).join(", ") : "none"}</span>
              </span>
            ) : null}
          </div>
          {row.repliedHours ? <RepliedMark mask={row.repliedHours} /> : null}
        </div>
      </div>
    </Link>
  );
});
