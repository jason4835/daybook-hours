/**
 * The lead pane's "Why it ranks here", below the score and its bar: one ledger of reasons per signal, the quality gate,
 * and the nearby demand. Distinction comes from weight, tone, alignment and a light header band, not from boxes.
 *
 * Shared edges: every header band bleeds 8 px past the column on both sides (-mx-2 px-2), so its text keeps the
 * section's left and right edges. Every reason row uses the same three-column grid (44 px points, text, source), so the
 * points, the text and the source links each line up down the whole ledger, and the source links end on the bar's edge.
 */
import { Building2, ChevronDown, Hospital, Landmark, Plane, TrainFront, type LucideIcon } from "lucide-react";
import type { AnchorKind, ScoreReason, SignalId, DemandAnchor } from "@shared/types";
import { SIGNAL_LABEL, SIGNAL_MAX, SIGNAL_ORDER, SIGNAL_QUESTION } from "@shared/constants";
import { cn, count } from "@/lib/format";
import { Badge, ExternalLink } from "./ui";

/** "+25", "−3" (a real minus sign), "0". */
export function signedPoints(n: number): string {
  const r = Math.round(n);
  if (r > 0) return `+${r}`;
  if (r < 0) return `−${-r}`;
  return "0";
}

/** What a screen reader hears for the same figure: "plus 25 points", "minus 3 points", "0 points". */
export function spokenPoints(n: number): string {
  const r = Math.round(n);
  const unit = Math.abs(r) === 1 ? "point" : "points";
  if (r > 0) return `plus ${r} ${unit}`;
  if (r < 0) return `minus ${-r} ${unit}`;
  return `0 ${unit}`;
}

/** Display only: "from 2523 reviews" reads "from 2,523 reviews". The reason text itself is not changed. */
export function groupReviewCounts(text: string): string {
  return text.replace(/\b(\d{4,}) (reviews?)\b/g, (_, n: string, word: string) => `${count(Number(n))} ${word}`);
}

/** The fact first, the details in brackets ("(from $299, 10am–4pm)") a step quieter. */
function ReasonText({ text }: { text: string }) {
  const parts = groupReviewCounts(text).split(/(\([^()]*\))/);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("(") && p.endsWith(")") ? (
          <span key={i} className="text-ink-2">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}

const ROW = "grid grid-cols-[44px_minmax(0,1fr)_auto] items-baseline gap-x-3";

const ANCHOR: Record<AnchorKind, { label: string; Icon: LucideIcon }> = {
  airport: { label: "airport", Icon: Plane },
  transit: { label: "transit", Icon: TrainFront },
  hospital: { label: "hospital", Icon: Hospital },
  business: { label: "business district", Icon: Building2 },
  tourist: { label: "tourist attraction", Icon: Landmark },
};

/** Straight-line metres as what a guest would feel: minutes on foot up to 20, then kilometres. An estimate, so "about". */
export function walkOrDistance(m: number): string {
  if (m > 1600) return `${(m / 1000).toFixed(1)} km away`;
  return `about ${Math.max(1, Math.round(m / 80))} min walk`;
}
const BAND = "-mx-2 rounded-md bg-paper px-2 py-2";

function SignalGroup({ signal, points, reasons, anchors = [] }: { signal: SignalId; points: number; reasons: ScoreReason[]; anchors?: DemandAnchor[] }) {
  const got = Math.round(points);
  const max = SIGNAL_MAX[signal];
  const id = `sig-${signal}`;
  return (
    <section aria-labelledby={id}>
      {/* Closed, each signal is one line: what it asks and how many points it earned. Open, the reasons and their sources. */}
      <details className="group open:pb-3">
        <summary
          className={cn(
            BAND,
            "grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto_16px] items-baseline gap-x-4 transition-colors duration-150 hover:bg-hover [&::-webkit-details-marker]:hidden",
          )}
        >
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <h3 id={id} className="text-[14px] font-medium whitespace-nowrap text-ink">
              {SIGNAL_LABEL[signal]}
            </h3>
            <p className="text-[12px] text-muted">{SIGNAL_QUESTION[signal]}</p>
          </div>
          <div className="text-[13px] whitespace-nowrap tnum">
            <span className={cn("font-medium", got >= max ? "text-good" : got <= 0 ? "text-muted" : "text-ink")}>{got}</span>
            <span className="text-muted"> of {max}</span>
            <span className="sr-only"> points</span>
          </div>
          <ChevronDown className="size-4 self-center text-muted transition-transform duration-150 group-open:rotate-180" aria-hidden />
        </summary>
        {reasons.length ? (
          <ul className="divide-y divide-line">
            {reasons.map((r, i) => {
              const n = Math.round(r.points);
              return (
                <li key={i} className={cn(ROW, "py-2 text-[13px] leading-5")}>
                  <span className={cn("text-right font-medium tnum", n < 0 ? "text-bad" : n > 0 ? "text-ink" : "text-muted")}>
                    <span aria-hidden>{signedPoints(r.points)}</span>
                    <span className="sr-only">{spokenPoints(r.points)}:</span>
                  </span>
                  <span className={cn("min-w-0 text-ink", r.sourceUrl ? null : "col-span-2")}>
                    <ReasonText text={r.reason} />
                  </span>
                  {r.sourceUrl ? (
                    <ExternalLink href={r.sourceUrl} className="justify-self-end text-[12px]">
                      source
                    </ExternalLink>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={cn(ROW, "py-2 text-[13px] leading-5 text-muted")}>
            <span aria-hidden />
            <span className="col-span-2">No points from this signal.</span>
          </p>
        )}
        {anchors.length ? (
          // Where the demand is: the three nearest places, set in the same columns as the reasons above.
          <ul className="divide-y divide-line border-t border-line">
            {[...anchors].sort((a, b) => a.distanceM - b.distanceM).slice(0, 3).map((a) => {
              const { label, Icon } = ANCHOR[a.kind];
              return (
                <li key={`${a.kind}-${a.name}`} className={cn(ROW, "py-2 text-[13px] leading-5")}>
                  <Icon className="size-4 justify-self-end self-center text-muted" aria-hidden />
                  <span className="col-span-2 min-w-0 text-ink">
                    {a.name}
                    <span className="text-muted">
                      {/* "Midtown business district" already says what it is. */}
                      {a.name.toLowerCase().endsWith(label) ? "" : ` ${label}`}, {walkOrDistance(a.distanceM)}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </details>
    </section>
  );
}

export function SignalLedger({ reasons, points, anchors }: { reasons: ScoreReason[]; points: Record<SignalId, number>; anchors?: DemandAnchor[] }) {
  return (
    <div className="space-y-2">
      {SIGNAL_ORDER.map((sig) => (
        <SignalGroup key={sig} signal={sig} points={points[sig]} reasons={reasons.filter((r) => r.signal === sig)} anchors={sig === "location" ? anchors : undefined} />
      ))}
    </div>
  );
}

/**
 * The gate's own row. multiplier 1 passes; anything under 1 (0.9 for an unknown or thin rating, 0.85 for a rating just
 * under the bar, 0.5 for a motel, under 2.5 stars or a poor rating) reduced the score by that factor.
 */
export function QualityGate({ reasons, multiplier }: { reasons: ScoreReason[]; multiplier: number }) {
  const quality = reasons.filter((r) => r.signal === "quality");
  if (!quality.length) return null;
  const passed = multiplier >= 1;
  return (
    <section aria-labelledby="gate-h" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t border-line pt-4 text-[13px] leading-5">
      <h3 id="gate-h" className="font-medium text-ink">
        Quality gate
      </h3>
      {passed ? (
        <Badge tone="good">Passed</Badge>
      ) : (
        <Badge tone="warn" tip={`The quality gate multiplied the score by ${multiplier.toFixed(2)}`}>
          <span className="tnum">Score × {multiplier.toFixed(2)}</span>
        </Badge>
      )}
      <p className="min-w-0 text-ink-2">
        {quality.map((q, i) => (
          <span key={i}>
            {i ? "; " : null}
            {groupReviewCounts(q.reason)}
          </span>
        ))}
      </p>
    </section>
  );
}
