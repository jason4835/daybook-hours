import { describe, expect, it } from "vitest";
import { brushLabel, brushMask, brushQuery, clampToDay, readBrush, sameRange, writeBrush } from "./brush";

describe("hour brush in the URL", () => {
  it("reads ?hours=18-22 as 6pm to 10pm", () => {
    const r = readBrush(new URLSearchParams("hours=18-22"));
    expect(r).toEqual({ fromHour: 18, toHour: 22 });
    expect(brushLabel(r!)).toBe("6pm to 10pm");
  });

  it("round-trips through the URL and keeps every other parameter", () => {
    const base = new URLSearchParams("tab=map&zone=midtown&q=moxy");
    const next = writeBrush(base, { fromHour: 6, toHour: 9 });
    expect(next.get("hours")).toBe("6-9");
    expect(next.get("tab")).toBe("map");
    expect(next.get("zone")).toBe("midtown");
    expect(next.get("q")).toBe("moxy");
    expect(readBrush(next)).toEqual({ fromHour: 6, toHour: 9 });
    // the original is not mutated
    expect(base.has("hours")).toBe(false);
  });

  it("clearing removes only the brush", () => {
    const next = writeBrush(new URLSearchParams("hours=18-22&view=week"), null);
    expect(next.toString()).toBe("view=week");
  });

  it("treats invalid and off-day values as no brush, and clamps to 6am..midnight", () => {
    expect(readBrush(new URLSearchParams("hours=22-18"))).toBeNull();
    expect(readBrush(new URLSearchParams("hours=evening"))).toBeNull();
    expect(readBrush(new URLSearchParams("hours=1-5"))).toBeNull();
    expect(readBrush(new URLSearchParams("hours=4-8"))).toEqual({ fromHour: 6, toHour: 8 });
    expect(readBrush(new URLSearchParams(""))).toBeNull();
    expect(clampToDay({ fromHour: 23, toHour: 24 })).toEqual({ fromHour: 23, toHour: 24 });
  });

  it("builds links that carry the brush", () => {
    expect(brushQuery(null)).toBe("");
    expect(brushQuery({ fromHour: 18, toHour: 22 })).toBe("?hours=18-22");
    expect(brushQuery({ fromHour: 18, toHour: 22 }, { zone: "penn", tab: undefined })).toBe("?zone=penn&hours=18-22");
  });

  it("compares ranges and turns them into hour masks", () => {
    expect(sameRange({ fromHour: 6, toHour: 9 }, { fromHour: 6, toHour: 9 })).toBe(true);
    expect(sameRange(null, null)).toBe(true);
    expect(sameRange({ fromHour: 6, toHour: 9 }, null)).toBe(false);
    expect(brushMask({ fromHour: 18, toHour: 20 })).toBe((1 << 18) | (1 << 19));
  });
});
