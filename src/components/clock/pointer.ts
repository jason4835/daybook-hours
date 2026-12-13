/**
 * Pointer handlers for one clock track. Everything an event carries (position, pointer id, type, button) is read
 * synchronously in the handler, and the track's rectangle comes from a ref, never from `event.currentTarget` (React
 * nulls it after dispatch). State is written as plain values through `commit`, never through an updater function, so
 * nothing runs later against a stale event. The current selection lives in a ref, so handlers never see a stale one.
 *
 * A drag always ends: on pointerup on the track (pointer capture routes it there), on a pointerup or pointercancel
 * anywhere in the window (fallback when capture is unavailable), or when capture is lost.
 */
import { hourAtFraction, pointerCancel, pointerDown, pointerMove, pointerUp, type ClockEffect, type ClockSelection } from "./selection";

/** The parts of a pointer event the clock uses. */
export interface PointerInput {
  pointerId: number;
  pointerType: string;
  button: number;
  clientX: number;
  preventDefault?: () => void;
}

export interface TrackElement {
  getBoundingClientRect(): { left: number; width: number };
  setPointerCapture?(id: number): void;
  hasPointerCapture?(id: number): boolean;
  releasePointerCapture?(id: number): void;
}

export interface TrackDeps {
  rowIndex: number;
  disabled: boolean;
  track: () => TrackElement | null;
  sel: { current: ClockSelection };
  commit: (next: ClockSelection) => void;
  apply: (effect: ClockEffect | undefined) => void;
  onHover: (hover: { row: number; hour: number } | null) => void;
  onPointerStart: () => void;
  /** Window to listen on for the release fallback; omitted in tests that don't need it. */
  win?: Pick<Window, "addEventListener" | "removeEventListener">;
}

export function hourAt(track: TrackElement | null, clientX: number): number {
  const r = track?.getBoundingClientRect();
  return hourAtFraction(r && r.width ? (clientX - r.left) / r.width : 0);
}

export function trackHandlers(d: TrackDeps) {
  let detach: (() => void) | null = null;

  const finish = () => {
    detach?.();
    detach = null;
    const step = pointerUp(d.sel.current);
    if (!step.handled) return;
    d.commit(step.state);
    d.apply(step.effect);
  };
  const cancel = () => {
    detach?.();
    detach = null;
    if (d.sel.current.dragging) d.commit(pointerCancel(d.sel.current));
  };

  return {
    onPointerDown(e: PointerInput) {
      if (d.disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
      const el = d.track();
      const hour = hourAt(el, e.clientX);
      const id = e.pointerId;
      e.preventDefault?.();
      d.onPointerStart();
      try {
        el?.setPointerCapture?.(id);
      } catch {
        /* capture is best effort; the window listeners below still end the drag */
      }
      d.commit(pointerDown(d.sel.current, hour, d.rowIndex));
      if (d.win) {
        const w = d.win;
        const up = () => finish();
        const off = () => cancel();
        w.addEventListener("pointerup", up);
        w.addEventListener("pointercancel", off);
        detach = () => {
          w.removeEventListener("pointerup", up);
          w.removeEventListener("pointercancel", off);
        };
      }
    },
    onPointerMove(e: PointerInput) {
      if (d.disabled) return;
      const hour = hourAt(d.track(), e.clientX);
      const pointerType = e.pointerType;
      if (d.sel.current.dragging) {
        if (hour !== d.sel.current.hour) d.commit(pointerMove(d.sel.current, hour));
      } else if (pointerType === "mouse") d.onHover({ row: d.rowIndex, hour });
    },
    onPointerUp() {
      finish();
    },
    onPointerCancel() {
      cancel();
    },
    onLostPointerCapture() {
      // Capture ends after every pointerup too; by then the drag is already finished and this does nothing.
      if (d.sel.current.dragging) finish();
    },
    onPointerLeave(e: PointerInput) {
      if (e.pointerType === "mouse" && !d.sel.current.dragging) d.onHover(null);
    },
  };
}
