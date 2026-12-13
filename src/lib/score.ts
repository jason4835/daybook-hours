/**
 * Three-signal score geometry. Pure; no DOM.
 * The bar is 100 units wide; each signal owns a segment sized to its maximum (45 / 30 / 25)
 * and is filled to its points. Order is fixed: evidence, location, relationship.
 */
import { SIGNAL_LABEL, SIGNAL_MAX, SIGNAL_ORDER, TIER_MIN } from "@shared/constants";
import type { SignalId, Tier } from "@shared/types";

export interface SignalPoints {
  evidence: number;
  location: number;
  relationship: number;
}

export interface Segment {
  signal: SignalId;
  label: string;
  points: number;
  max: number;
  /** Segment start, 0..100 of the whole bar. */
  offset: number;
  /** Segment width, 0..100 of the whole bar (= max). */
  size: number;
  /** Filled share of the segment, 0..1. */
  fill: number;
}

export function clampPoints(points: number, max: number): number {
  if (!Number.isFinite(points)) return 0;
  return Math.min(max, Math.max(0, points));
}

export function scoreSegments(p: SignalPoints): Segment[] {
  const total = SIGNAL_ORDER.reduce((s, id) => s + SIGNAL_MAX[id], 0);
  let offset = 0;
  return SIGNAL_ORDER.map((signal) => {
    const max = SIGNAL_MAX[signal];
    const points = clampPoints(p[signal], max);
    const size = (max / total) * 100;
    const seg: Segment = {
      signal,
      label: SIGNAL_LABEL[signal],
      points,
      max,
      offset: Math.round(offset * 100) / 100,
      size: Math.round(size * 100) / 100,
      fill: max ? points / max : 0,
    };
    offset += size;
    return seg;
  });
}

/** Quality multiplier implied by a total versus its raw signal sum (LeadRow has no multiplier field). */
export function impliedMultiplier(total: number, p: SignalPoints): number {
  const raw = p.evidence + p.location + p.relationship;
  if (raw <= 0) return 1;
  const m = total / raw;
  return Math.round(Math.min(1, Math.max(0, m)) * 100) / 100;
}

export function tierFor(score: number): Tier {
  if (score >= TIER_MIN.A) return "A";
  if (score >= TIER_MIN.B) return "B";
  return "C";
}

/** "Day-use evidence 25 of 45; Location and demand 30 of 30; Direct relationship 12 of 25" */
export function describeScore(total: number, p: SignalPoints): string {
  const segs = scoreSegments(p)
    .map((s) => `${s.label} ${Math.round(s.points)} of ${s.max}`)
    .join("; ");
  return `Score ${Math.round(total)} of 100. ${segs}.`;
}
