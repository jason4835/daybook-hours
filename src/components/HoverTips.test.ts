import { afterEach, describe, expect, it, vi } from "vitest";
import { focusTipTarget } from "./HoverTips";

/** Just enough of a DOM element for focusTipTarget: Vitest runs in Node, with no DOM. */
class FakeElement {
  constructor(
    private attrs: Record<string, string>,
    private focusVisible = false,
    private parent: FakeElement | null = null,
  ) {}
  getAttribute(name: string) {
    return this.attrs[name] ?? null;
  }
  matches(selector: string) {
    return selector === ":focus-visible" && this.focusVisible;
  }
  closest(selector: string): FakeElement | null {
    if (selector === "[data-tip]" && "data-tip" in this.attrs) return this;
    return this.parent?.closest(selector) ?? null;
  }
}

describe("the hover layer on keyboard focus", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("opens for an explained element that keyboard focus lands on", () => {
    vi.stubGlobal("Element", FakeElement);
    const tab = new FakeElement({ "data-tip": "Every lead" }, true);
    expect(focusTipTarget(tab as never)).toBe(tab);
  });

  it("opens for the explained element around a focused child", () => {
    vi.stubGlobal("Element", FakeElement);
    const cell = new FakeElement({ "data-tip": "Dayuse in Midtown: 4 listed" });
    const link = new FakeElement({}, true, cell);
    expect(focusTipTarget(link as never)).toBe(cell);
  });

  it("stays shut for focus from a click, for an element with no tip, and for a non-element", () => {
    vi.stubGlobal("Element", FakeElement);
    expect(focusTipTarget(new FakeElement({ "data-tip": "Every lead" }, false) as never)).toBeNull();
    expect(focusTipTarget(new FakeElement({ "data-tip": "" }, true) as never)).toBeNull();
    expect(focusTipTarget(new FakeElement({}, true) as never)).toBeNull();
    expect(focusTipTarget(null)).toBeNull();
  });
});
