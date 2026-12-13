/**
 * Where the shared hover tooltip goes, as pure maths (viewport coordinates, as getBoundingClientRect gives them).
 * Same geometry as the Radix `Tip`: 6 px side offset plus a 5 px arrow, 12 px collision padding, centred on the
 * element. Above by default; below when it does not fit above and does below (or has more room there); left and right
 * clamped inside the padding.
 */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TipPlacement {
  left: number;
  top: number;
  side: "top" | "bottom";
  /** Arrow's left edge inside the tooltip, so it points at the element's centre while the box is clamped. */
  arrowLeft: number;
}

export const TIP_OFFSET = 6;
export const TIP_ARROW_W = 10;
export const TIP_ARROW_H = 5;
export const TIP_PADDING = 12;
/** Keeps the arrow off the rounded corners (rounded-lg is 8 px). */
const ARROW_INSET = 8;

export function placeTip(
  anchor: Box,
  tip: { width: number; height: number },
  viewport: { width: number; height: number },
  prefer: "top" | "bottom" = "top",
): TipPlacement {
  const gap = TIP_OFFSET + TIP_ARROW_H;
  const pad = TIP_PADDING;
  const aboveTop = anchor.top - gap - tip.height;
  const belowTop = anchor.top + anchor.height + gap;
  const fitsAbove = aboveTop >= pad;
  const fitsBelow = belowTop + tip.height <= viewport.height - pad;
  const roomAbove = anchor.top - gap - pad;
  const roomBelow = viewport.height - pad - (anchor.top + anchor.height + gap);

  let side: "top" | "bottom";
  if (prefer === "top") side = fitsAbove || (!fitsBelow && roomAbove >= roomBelow) ? "top" : "bottom";
  else side = fitsBelow || (!fitsAbove && roomBelow > roomAbove) ? "bottom" : "top";

  const centre = anchor.left + anchor.width / 2;
  const maxLeft = viewport.width - pad - tip.width;
  const left = maxLeft < pad ? pad : Math.min(Math.max(centre - tip.width / 2, pad), maxLeft);

  const arrowMin = ARROW_INSET;
  const arrowMax = Math.max(arrowMin, tip.width - ARROW_INSET - TIP_ARROW_W);
  const arrowLeft = Math.min(Math.max(centre - left - TIP_ARROW_W / 2, arrowMin), arrowMax);

  return { left, top: side === "top" ? aboveTop : belowTop, side, arrowLeft };
}
