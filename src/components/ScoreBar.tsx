/**
 * Signature element 2: the three-signal score. Number + three segments in fixed order
 * (evidence 45, location 30, relationship 25), each sized to its maximum and filled to its points.
 */
import { SIGNAL_LABEL, SIGNAL_ORDER } from "@shared/constants";
import type { ScoreReason, SignalId, Tier } from "@shared/types";
import { cn } from "@/lib/format";
import { describeScore, scoreSegments, type SignalPoints } from "@/lib/score";
import { Tip } from "./ui";

export function SegmentBar({ points, height = 6, className }: { points: SignalPoints; height?: number; className?: string }) {
  const segs = scoreSegments(points);
  return (
    <div aria-hidden className={cn("flex w-full gap-[2px]", className)} style={{ height }}>
      {segs.map((s) => (
        <div key={s.signal} className="relative h-full overflow-hidden rounded-[2px] bg-line" style={{ width: `${s.size}%` }}>
          <div className="absolute inset-y-0 left-0 rounded-[2px] bg-ink transition-[width] duration-200 ease-out" style={{ width: `${s.fill * 100}%` }} />
        </div>
      ))}
    </div>
  );
}

function ReasonsTip({ points, reasons, total, multiplier }: { points: SignalPoints; reasons?: ScoreReason[]; total: number; multiplier?: number }) {
  const segs = scoreSegments(points);
  return (
    <div className="w-[280px] space-y-2 py-1">
      <div className="flex items-baseline justify-between">
        <span className="font-medium">Lead score</span>
        <span className="tnum">
          <span className="text-[14px] font-medium">{Math.round(total)}</span>
          <span className="text-white/60"> / 100</span>
        </span>
      </div>
      {segs.map((s) => {
        const rs = reasons?.filter((r) => r.signal === s.signal && r.points !== 0) ?? [];
        return (
          <div key={s.signal}>
            <div className="flex justify-between text-white/90">
              <span>{s.label}</span>
              <span className="tnum">
                {Math.round(s.points)}
                <span className="text-white/50"> / {s.max}</span>
              </span>
            </div>
            {rs.length ? (
              <ul className="mt-0.5 space-y-0.5 text-white/65">
                {rs.slice(0, 4).map((r, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="w-6 shrink-0 text-right tnum">+{Math.round(r.points)}</span>
                    <span>{r.reason}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
      {multiplier != null && multiplier < 1 ? (
        <div className="border-t border-white/15 pt-2 text-white/75">
          Quality gate ×{multiplier.toFixed(2)}
          {reasons?.find((r) => r.signal === "quality") ? `: ${reasons.find((r) => r.signal === "quality")!.reason}` : ""}
        </div>
      ) : null}
    </div>
  );
}

/** Compact: the number alone, for list rows. The three signals are in its tip and in the lead pane. */
export function ScoreCompact({
  total,
  points,
  reasons,
  multiplier,
  deprioritized,
  className,
  focusable = true,
  tip,
}: {
  total: number;
  points: SignalPoints;
  reasons?: ScoreReason[];
  multiplier?: number;
  deprioritized?: boolean;
  className?: string;
  focusable?: boolean;
  /**
   * Plain-text explanation for the shared hover layer (HoverTips). Lists of rows pass it (see scoreTip) so they mount
   * no Radix tooltip per row; without it the score keeps its Radix tooltip with the reasons.
   */
  tip?: string;
}) {
  const body = (
    <div
      tabIndex={focusable ? 0 : undefined}
      role="img"
      aria-label={describeScore(total, points) + (deprioritized ? " Deprioritized by the quality gate." : "")}
      data-tip={tip}
      className={cn("flex min-w-10 shrink-0 items-baseline justify-end gap-1", className)}
    >
      {deprioritized ? <span className="text-[12px] font-medium text-warn">low</span> : null}
      {/*
        Shares the row's baseline with the rank and the name. Archivo's ascent and descent are 0.878 and 0.210 em, so a
        line box of L px puts the baseline at L/2 + 0.334 x size: the 14 px name in its 21 px box sits at 15.18 px, and a
        17 px number needs a 19 px box to sit there too (in a 21 px box it would sit 1 px low, at 16.18).
      */}
      <span className={cn("font-display text-[17px] leading-[19px] tnum", deprioritized ? "text-muted" : "text-ink")}>{Math.round(total)}</span>
    </div>
  );
  if (tip) return body;
  return (
    <Tip content={<ReasonsTip points={points} reasons={reasons} total={total} multiplier={multiplier} />} side="left">
      {body}
    </Tip>
  );
}

export function TierBadge({ tier, className }: { tier: Tier; className?: string }) {
  return (
    <span
      data-tip={`Tier ${tier}`}
      aria-label={`Tier ${tier}`}
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[12px] font-semibold",
        // A is a go (green), B is worth a look (amber), C is quiet. Each reads by its letter too, never by colour alone.
        tier === "A" && "bg-good text-white",
        tier === "B" && "border border-[#f6d9ad] bg-warn-wash text-warn",
        tier === "C" && "border border-line-strong text-muted",
        className,
      )}
    >
      {tier}
    </span>
  );
}

/** Large: number in display type, labelled segments with points. Used in lead detail. */
export function ScoreHero({
  total,
  raw,
  points,
  tier,
  multiplier,
  reasons,
  legend = "under",
}: {
  total: number;
  raw: number;
  points: SignalPoints;
  tier: Tier;
  multiplier: number;
  reasons: ScoreReason[];
  /** "under": a bar with labels under each segment (Kit). "none": the number and tier only (the lead pane, where the ledger follows). */
  legend?: "under" | "none";
}) {
  const segs = scoreSegments(points);
  return (
    <Tip content={<ReasonsTip points={points} reasons={reasons} total={total} multiplier={multiplier} />} side="bottom" align="start">
      <div tabIndex={0} role="group" aria-label={describeScore(total, points)} className="w-full rounded-lg outline-offset-4">
        {/* Baseline, not centre: "of 100" and the badge's letter share the big number's baseline. */}
        <div className="flex items-baseline gap-2">
          <div className="font-display text-[44px] leading-[0.9] text-ink tnum">{Math.round(total)}</div>
          <span className="text-[13px] text-muted">of 100</span>
          <TierBadge tier={tier} className="ml-2" />
          {multiplier < 1 ? (
            <div className="ml-auto text-right text-[12px] text-warn tnum">
              {Math.round(raw)} × {multiplier.toFixed(2)} quality
            </div>
          ) : null}
        </div>
        {legend === "none" ? null : (
        <div className="mt-3 flex gap-[2px]">
          {segs.map((s) => (
            <div key={s.signal} style={{ width: `${s.size}%` }} className="min-w-0">
              <div className="relative h-2 overflow-hidden rounded-[2px] bg-line">
                <div className="absolute inset-y-0 left-0 bg-ink transition-[width] duration-200" style={{ width: `${s.fill * 100}%` }} />
              </div>
              <div className="mt-2 text-[12px] leading-tight text-muted">{SIGNAL_LABEL[s.signal as SignalId]}</div>
              <div className="text-[13px] font-medium text-ink tnum">
                {Math.round(s.points)}
                <span className="font-normal text-muted">/{s.max}</span>
              </div>
            </div>
          ))}
        </div>
        )}
      </div>
    </Tip>
  );
}

export { SIGNAL_ORDER };
