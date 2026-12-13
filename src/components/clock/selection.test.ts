import { describe, expect, it } from "vitest";
import {
  hourAtFraction,
  initialSelection,
  keyStep,
  pendingRange,
  pointerCancel,
  pointerDown,
  pointerMove,
  pointerUp,
  rangeGeometry,
  type ClockSelection,
} from "./selection";

const start = initialSelection(null, 12);
const keys = (s: ClockSelection, seq: [string, boolean?][], hasBrush = false) => {
  const effects = [];
  for (const [key, shift] of seq) {
    const step = keyStep(s, key, { shift, rows: 6, hasBrush });
    s = step.state;
    if (step.effect) effects.push(step.effect);
  }
  return { s, effects };
};

describe("pointer position to hour", () => {
  it("maps the track left to right onto 6am..11pm", () => {
    expect(hourAtFraction(0)).toBe(6);
    expect(hourAtFraction(0.5)).toBe(15);
    expect(hourAtFraction(1)).toBe(23);
    expect(hourAtFraction(-0.2)).toBe(6);
    expect(hourAtFraction(1.4)).toBe(23);
    expect(hourAtFraction(Number.NaN)).toBe(6);
  });
  it("places a range on the axis like the day strip", () => {
    expect(rangeGeometry({ fromHour: 6, toHour: 24 })).toEqual({ left: 0, width: 100 });
    expect(rangeGeometry({ fromHour: 15, toHour: 24 })).toEqual({ left: 50, width: 50 });
  });
});

describe("drag selection", () => {
  it("dragging from 6pm across to 9pm brushes 6pm to 10pm", () => {
    let s = pointerDown(start, 18, 0);
    expect(s.dragging).toBe(true);
    s = pointerMove(s, 19);
    s = pointerMove(s, 21);
    expect(pendingRange(s)).toEqual({ fromHour: 18, toHour: 22 });
    const up = pointerUp(s);
    expect(up.effect).toEqual({ type: "set", range: { fromHour: 18, toHour: 22 } });
    expect(up.state.dragging).toBe(false);
    expect(up.state.anchor).toBeNull();
  });
  it("dragging right to left gives the same stretch", () => {
    let s = pointerDown(start, 21, 2);
    s = pointerMove(s, 18);
    expect(pointerUp(s).effect).toEqual({ type: "set", range: { fromHour: 18, toHour: 22 } });
  });
  it("a click on one hour brushes that hour", () => {
    expect(pointerUp(pointerDown(start, 7, 0)).effect).toEqual({ type: "set", range: { fromHour: 7, toHour: 8 } });
  });
  it("a cancelled pointer (the page scrolled) brushes nothing", () => {
    const s = pointerCancel(pointerMove(pointerDown(start, 7, 0), 10));
    expect(s.dragging).toBe(false);
    expect(pendingRange(s)).toBeNull();
    expect(pointerUp(s).effect).toBeUndefined();
  });
  it("moving without a press only hovers", () => {
    expect(pointerMove(start, 20)).toBe(start);
  });
});

describe("keyboard selection", () => {
  it("Left and Right move the cursor and stop at the ends of the day", () => {
    expect(keys(start, [["ArrowRight"], ["ArrowRight"]]).s.hour).toBe(14);
    expect(keys(initialSelection(null, 6), [["ArrowLeft"]]).s.hour).toBe(6);
    expect(keys(initialSelection(null, 23), [["ArrowRight"]]).s.hour).toBe(23);
    expect(keys(start, [["End"]]).s.hour).toBe(23);
    expect(keys(start, [["Home"]]).s.hour).toBe(6);
  });
  it("Shift+Right extends and Enter brushes the stretch", () => {
    const at6pm = initialSelection(null, 18);
    const { s, effects } = keys(at6pm, [["ArrowRight", true], ["ArrowRight", true], ["ArrowRight", true], ["Enter"]]);
    expect(effects).toEqual([{ type: "set", range: { fromHour: 18, toHour: 22 } }]);
    expect(s.anchor).toBeNull();
  });
  it("Shift+Left extends backwards", () => {
    const { effects } = keys(initialSelection(null, 9), [["ArrowLeft", true], ["ArrowLeft", true], ["ArrowLeft", true], ["Enter"]]);
    expect(effects).toEqual([{ type: "set", range: { fromHour: 6, toHour: 10 } }]);
  });
  it("Enter with nothing pending brushes the cursor's hour", () => {
    expect(keys(initialSelection(null, 18), [["Enter"]]).effects).toEqual([{ type: "set", range: { fromHour: 18, toHour: 19 } }]);
  });
  it("a plain arrow after Shift drops the pending selection", () => {
    const { s } = keys(initialSelection(null, 18), [["ArrowRight", true], ["ArrowRight"]]);
    expect(s.anchor).toBeNull();
    expect(s.hour).toBe(20);
  });
  it("Escape cancels a pending selection first, then clears the brush", () => {
    const pending = keys(initialSelection(null, 18), [["ArrowRight", true]], true).s;
    const first = keyStep(pending, "Escape", { rows: 6, hasBrush: true });
    expect(first.effect).toBeUndefined();
    expect(first.state.anchor).toBeNull();
    const second = keyStep(first.state, "Escape", { rows: 6, hasBrush: true });
    expect(second.effect).toEqual({ type: "clear" });
  });
  it("Escape with no brush is left to the page", () => {
    expect(keyStep(start, "Escape", { rows: 6, hasBrush: false }).handled).toBe(false);
  });
  it("Up and Down move between rows within bounds", () => {
    expect(keys(start, [["ArrowDown"], ["ArrowDown"], ["ArrowUp"]]).s.row).toBe(1);
    expect(keyStep(start, "ArrowUp", { rows: 6, hasBrush: false }).handled).toBe(false);
  });
  it("ignores keys it does not own", () => {
    expect(keyStep(start, "j", { rows: 6, hasBrush: false }).handled).toBe(false);
  });
});
