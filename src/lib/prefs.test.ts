import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFS, getPrefs, parsePrefs, PREFS_KEY, resetPrefsCache, setPref, subscribePrefs } from "./prefs";
import { PRIORITY_ZONES_VALUE } from "./filters";

function fakeWindow(init: Record<string, string> = {}, opts: { throwOnSet?: boolean; throwOnAccess?: boolean } = {}) {
  const map = new Map(Object.entries(init));
  const handlers = new Map<string, (e: unknown) => void>();
  const localStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (opts.throwOnSet) throw new Error("QuotaExceededError");
      map.set(k, String(v));
    },
  };
  const win = {
    addEventListener: (type: string, fn: (e: unknown) => void) => handlers.set(type, fn),
    removeEventListener: (type: string) => handlers.delete(type),
  } as Record<string, unknown>;
  Object.defineProperty(win, "localStorage", {
    get: () => {
      if (opts.throwOnAccess) throw new Error("SecurityError");
      return localStorage;
    },
  });
  return { win, map, handlers };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetPrefsCache();
});

describe("parsePrefs", () => {
  it("falls back to the defaults for missing, broken or wrongly shaped data", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("{not json")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("[1,2]")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("null")).toEqual(DEFAULT_PREFS);
  });

  it("keeps each valid field and replaces only the bad ones", () => {
    expect(parsePrefs(JSON.stringify({ hoverTips: false, shortcuts: "no", defaultZone: 4 }))).toEqual({ hoverTips: false, shortcuts: true, defaultZone: null });
    expect(parsePrefs(JSON.stringify({ hoverTips: true, shortcuts: false, extra: 1 }))).toEqual({ hoverTips: true, shortcuts: false, defaultZone: null });
    expect(parsePrefs(JSON.stringify({ shortcuts: false }))).toEqual({ hoverTips: false, shortcuts: false, defaultZone: null });
  });

  it("accepts only zones the Leads zone filter offers", () => {
    expect(parsePrefs(JSON.stringify({ defaultZone: "midtown" })).defaultZone).toBe("midtown");
    expect(parsePrefs(JSON.stringify({ defaultZone: PRIORITY_ZONES_VALUE })).defaultZone).toBe(PRIORITY_ZONES_VALUE);
    expect(parsePrefs(JSON.stringify({ defaultZone: "atlantis" })).defaultZone).toBeNull();
    expect(parsePrefs(JSON.stringify({ defaultZone: "midtown,penn" })).defaultZone).toBeNull();
  });
});

describe("the preference store", () => {
  it("works without a window or storage: defaults, then values kept in memory", () => {
    expect(getPrefs()).toEqual(DEFAULT_PREFS);
    setPref("hoverTips", false);
    expect(getPrefs().hoverTips).toBe(false);
  });

  it("never throws when storage access itself throws", () => {
    vi.stubGlobal("window", fakeWindow({}, { throwOnAccess: true }).win);
    expect(getPrefs()).toEqual(DEFAULT_PREFS);
    expect(() => setPref("shortcuts", false)).not.toThrow();
    expect(getPrefs().shortcuts).toBe(false);
  });

  it("reads and writes one versioned key", () => {
    const { win, map } = fakeWindow({ [PREFS_KEY]: JSON.stringify({ hoverTips: false }) });
    vi.stubGlobal("window", win);
    expect(getPrefs()).toEqual({ hoverTips: false, shortcuts: true, defaultZone: null });
    setPref("defaultZone", "penn");
    expect(JSON.parse(map.get(PREFS_KEY)!)).toEqual({ hoverTips: false, shortcuts: true, defaultZone: "penn" });
  });

  it("keeps a value for the visit when storage is full", () => {
    vi.stubGlobal("window", fakeWindow({}, { throwOnSet: true }).win);
    setPref("shortcuts", false);
    expect(getPrefs().shortcuts).toBe(false);
  });

  it("tells subscribers about changes here and in another tab", () => {
    const { win, map, handlers } = fakeWindow();
    vi.stubGlobal("window", win);
    const fn = vi.fn();
    const off = subscribePrefs(fn);
    setPref("hoverTips", false);
    expect(fn).toHaveBeenCalledTimes(1);
    // Another tab turns shortcuts off.
    map.set(PREFS_KEY, JSON.stringify({ hoverTips: true, shortcuts: false }));
    handlers.get("storage")!({ key: "unrelated" });
    expect(fn).toHaveBeenCalledTimes(1);
    handlers.get("storage")!({ key: PREFS_KEY });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(getPrefs()).toEqual({ hoverTips: true, shortcuts: false, defaultZone: null });
    off();
    expect(handlers.has("storage")).toBe(false);
  });
});
