import { describe, expect, it } from "vitest";
import { placeTip } from "./tipPlacement";

const vp = { width: 1200, height: 800 };
const tip = { width: 200, height: 60 };
// 6 px offset + 5 px arrow.
const GAP = 11;

describe("hover tip placement", () => {
  it("sits centred above the element when it fits", () => {
    const p = placeTip({ left: 500, top: 400, width: 100, height: 20 }, tip, vp);
    expect(p.side).toBe("top");
    expect(p.top).toBe(400 - GAP - 60);
    expect(p.left).toBe(450);
    expect(p.arrowLeft).toBe(95); // centre 550 - left 450 - half arrow 5
  });

  it("flips below when there is no room above", () => {
    const p = placeTip({ left: 500, top: 30, width: 100, height: 20 }, tip, vp);
    expect(p.side).toBe("bottom");
    expect(p.top).toBe(30 + 20 + GAP);
  });

  it("stays above when neither side fits but above has more room", () => {
    const p = placeTip({ left: 500, top: 100, width: 100, height: 20 }, { width: 200, height: 700 }, { width: 1200, height: 160 });
    expect(p.side).toBe("top");
  });

  it("prefers below when asked, and flips above when below does not fit", () => {
    expect(placeTip({ left: 500, top: 100, width: 100, height: 20 }, tip, vp, "bottom").side).toBe("bottom");
    expect(placeTip({ left: 500, top: 760, width: 100, height: 20 }, tip, vp, "bottom").side).toBe("top");
  });

  it("clamps to 12 px from the left edge, the arrow still on the element", () => {
    const p = placeTip({ left: 0, top: 400, width: 40, height: 20 }, tip, vp);
    expect(p.left).toBe(12);
    expect(p.arrowLeft).toBe(8); // centre 20 - 12 - 5 = 3, kept off the rounded corner
  });

  it("clamps to 12 px from the right edge", () => {
    const p = placeTip({ left: 1180, top: 400, width: 20, height: 20 }, tip, vp);
    expect(p.left).toBe(1200 - 12 - 200);
    expect(p.arrowLeft).toBe(182); // centre 1190 - 988 - 5 = 197, kept off the rounded corner (200 - 8 - 10)
  });

  it("pins to the left padding when the tip is wider than the viewport", () => {
    const p = placeTip({ left: 100, top: 400, width: 20, height: 20 }, { width: 320, height: 40 }, { width: 300, height: 800 });
    expect(p.left).toBe(12);
  });
});
