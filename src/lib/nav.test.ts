import { describe, expect, it } from "vitest";
import { SHORTCUT_GROUPS } from "@/components/ShortcutSheet";
import { NAV, paletteLinks, PHONE_HEADER_NAV, PHONE_TAB_NAV, PRIMARY_NAV, RESERVED_KEYS, SECONDARY_NAV } from "./nav";

describe("navigation", () => {
  it("leads with the four working screens and keeps Settings and About in a quiet group at the end", () => {
    expect(PRIMARY_NAV.map((n) => n.label)).toEqual(["Today", "Leads", "Radar", "Runs"]);
    expect(SECONDARY_NAV.map((n) => n.label)).toEqual(["Settings", "About"]);
    expect(NAV.map((n) => n.label)).toEqual(["Today", "Leads", "Radar", "Runs", "Settings", "About"]);
  });

  it("never uses a reserved key such as h for a chord, and every chord is unique", () => {
    const keys = NAV.map((n) => n.key);
    for (const k of RESERVED_KEYS) expect(keys).not.toContain(k);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("lists the clock keys in the shortcut sheet, with h reserved for the clock", () => {
    const clock = SHORTCUT_GROUPS.find((g) => g.title === "Clock");
    expect(clock).toBeDefined();
    const keys = clock!.items.map(([k]) => k.join(" "));
    expect(keys).toEqual(["h", "← →", "Shift ← →", "Enter", "Esc"]);
    const anywhere = SHORTCUT_GROUPS.find((g) => g.title === "Anywhere")!;
    expect(anywhere.items.some(([k]) => k.includes("h"))).toBe(false);
    expect(anywhere.items.map(([, label]) => label)).toContain("Go to About");
  });
});

describe("phone navigation", () => {
  it("has four bottom tabs and puts Settings and About in the header group", () => {
    expect(PHONE_TAB_NAV.map((n) => n.label)).toEqual(["Today", "Leads", "Radar", "Runs"]);
    expect(PHONE_HEADER_NAV.map((n) => n.to)).toEqual(["/settings", "/about"]);
  });
});

describe("command palette views", () => {
  it("names the Radar hours tab Hours and uses the agreed words", () => {
    const links = paletteLinks(true);
    expect(links).toContainEqual(expect.objectContaining({ label: "Radar · Hours", to: "/radar?tab=hours" }));
    for (const l of links) expect(`${l.label} ${l.value}`).not.toMatch(/slot|time band|dearer|less competitive/i);
    for (const g of SHORTCUT_GROUPS) for (const [, label] of g.items) expect(label).not.toMatch(/slot|dearer/i);
  });

  it("offers the clock and the two hour filters to everyone", () => {
    const links = paletteLinks(false);
    expect(links).toContainEqual(expect.objectContaining({ label: "Open the market clock", to: "/radar?tab=clock" }));
    expect(links).toContainEqual(expect.objectContaining({ label: "Hotels that would fill evenings (6pm to 10pm)", to: "/leads?hours=18-22" }));
    expect(links).toContainEqual(expect.objectContaining({ label: "Hotels that would fill early mornings (6am to 9am)", to: "/leads?hours=6-9" }));
  });

  it("offers the supplier trace only when the session may see suppliers", () => {
    expect(paletteLinks(false).some((l) => l.to === "/radar?tab=suppliers")).toBe(false);
    expect(paletteLinks(undefined).some((l) => l.to === "/radar?tab=suppliers")).toBe(false);
    expect(paletteLinks(true)).toContainEqual({ value: expect.any(String), label: "Supplier trace", to: "/radar?tab=suppliers" });
    const values = paletteLinks(true).map((l) => l.value);
    expect(new Set(values).size).toBe(values.length);
  });
});
