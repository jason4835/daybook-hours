/**
 * The clock's real pointer handlers, driven the way React drives them: each event's `currentTarget` is gone once the
 * handler returns (here it is never present), state writes are recorded and only applied afterwards, and every
 * recorded write must be a plain value (an updater function run later is what crashed the drag on Today).
 */
import { describe, expect, it, vi } from "vitest";
import type { HourRange } from "@shared/hours";
import { initialSelection, type ClockEffect, type ClockSelection } from "./selection";
import { trackHandlers, type PointerInput, type TrackElement } from "./pointer";

/** A 1800 px track at x = 100: 100 px per hour from 6am. */
function setup(opts: { capture?: boolean } = {}) {
  const captured = new Set<number>();
  const el: TrackElement = {
    getBoundingClientRect: () => ({ left: 100, width: 1800 }),
    setPointerCapture: opts.capture === false ? () => { throw new Error("no capture"); } : (id) => void captured.add(id),
    hasPointerCapture: (id) => captured.has(id),
  };
  const sel = { current: initialSelection(null) };
  const writes: unknown[] = [];
  const brush: (HourRange | null)[] = [];
  const win = new EventTarget();
  const make = () =>
    trackHandlers({
      rowIndex: 0,
      disabled: false,
      track: () => el,
      sel,
      commit: (next: ClockSelection) => {
        writes.push(next);
        sel.current = next;
      },
      apply: (e: ClockEffect | undefined) => {
        if (e) brush.push(e.type === "set" ? e.range : null);
      },
      onHover: vi.fn(),
      onPointerStart: vi.fn(),
      win: win as unknown as Window,
    });
  return { el, sel, writes, brush, win, make };
}

/** An event at the left edge of the given hour; like React's after dispatch, it has no currentTarget. */
const at = (hour: number, extra: Partial<PointerInput> = {}): PointerInput => ({
  pointerId: 1,
  pointerType: "mouse",
  button: 0,
  clientX: 100 + (hour - 6) * 100 + 10,
  preventDefault: () => {},
  ...extra,
});

describe("dragging on a clock track", () => {
  it("press at 6pm, drag to 9pm, release: brushes 6pm to 10pm without reading the event later", () => {
    const t = setup();
    // A new handlers object per render, as the component makes them.
    expect(() => {
      t.make().onPointerDown(at(18));
      t.make().onPointerMove(at(19));
      t.make().onPointerMove(at(21));
      t.make().onPointerUp();
    }).not.toThrow();
    expect(t.brush).toEqual([{ fromHour: 18, toHour: 22 }]);
    expect(t.writes.every((w) => typeof w === "object" && w !== null)).toBe(true);
    expect(t.sel.current.dragging).toBe(false);
  });

  it("captures the pointer so the release reaches the track", () => {
    const t = setup();
    t.make().onPointerDown(at(18));
    expect(t.el.hasPointerCapture!(1)).toBe(true);
  });

  it("a tap brushes one hour, and touch works the same as a mouse", () => {
    const t = setup();
    t.make().onPointerDown(at(7, { pointerType: "touch" }));
    t.make().onPointerUp();
    expect(t.brush).toEqual([{ fromHour: 7, toHour: 8 }]);
  });

  it("a release outside the clock still ends the drag (window fallback), exactly once", () => {
    const t = setup({ capture: false });
    t.make().onPointerDown(at(9));
    t.make().onPointerMove(at(11));
    t.win.dispatchEvent(new Event("pointerup"));
    expect(t.brush).toEqual([{ fromHour: 9, toHour: 12 }]);
    expect(t.sel.current.dragging).toBe(false);
    // later events change nothing: no stuck drag, no second brush
    t.make().onPointerMove(at(15));
    t.win.dispatchEvent(new Event("pointerup"));
    t.make().onLostPointerCapture();
    expect(t.brush).toHaveLength(1);
    expect(t.sel.current.anchor).toBeNull();
  });

  it("losing capture mid-drag ends the drag", () => {
    const t = setup();
    t.make().onPointerDown(at(18));
    t.make().onPointerMove(at(19));
    t.make().onLostPointerCapture();
    expect(t.brush).toEqual([{ fromHour: 18, toHour: 20 }]);
    expect(t.sel.current.dragging).toBe(false);
  });

  it("a cancelled pointer (the page scrolled) brushes nothing", () => {
    const t = setup();
    t.make().onPointerDown(at(18, { pointerType: "touch" }));
    t.win.dispatchEvent(new Event("pointercancel"));
    t.make().onPointerUp();
    expect(t.brush).toEqual([]);
    expect(t.sel.current.dragging).toBe(false);
  });

  it("ignores the right mouse button", () => {
    const t = setup();
    t.make().onPointerDown(at(18, { button: 2 }));
    expect(t.writes).toEqual([]);
  });
});
