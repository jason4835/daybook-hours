/**
 * Preferences kept in this browser only (Settings → Preferences): one localStorage key, validated on every read.
 * Missing, unreadable or invalid data falls back to the defaults, field by field, and nothing here ever throws: with
 * localStorage unavailable (private windows, blocked storage, tests) the values live in memory for the visit.
 * Another tab's change arrives through the `storage` event, so two tabs agree.
 */
import { useSyncExternalStore } from "react";
import { z } from "zod";
import { zoneChoices } from "./filters";

export const PREFS_KEY = "daybook:prefs:v1";

export interface Prefs {
  /** Hover explanations: the shared `data-tip` layer and every Radix tooltip. Off unless someone turns them on. */
  hoverTips: boolean;
  /** Single-key shortcuts (g chords, j/k, /, a, s, e, h, ?). Cmd/Ctrl+K and Escape always work. */
  shortcuts: boolean;
  /** A Leads zone filter value applied on arriving at Leads without `?zone=`; null for every zone. */
  defaultZone: string | null;
}

export const DEFAULT_PREFS: Prefs = Object.freeze({ hoverTips: false, shortcuts: true, defaultZone: null });

/** Each field falls back on its own, so one bad value does not reset the others. */
const PrefsSchema = z.object({
  hoverTips: z.boolean().catch(DEFAULT_PREFS.hoverTips),
  shortcuts: z.boolean().catch(DEFAULT_PREFS.shortcuts),
  defaultZone: z
    .string()
    .nullable()
    .catch(null)
    .transform((v) => (v && zoneChoices().some((c) => c.value === v) ? v : null)),
});

/** Prefs from a stored string. Never throws. */
export function parsePrefs(raw: string | null | undefined): Prefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const r = PrefsSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readStored(): string | null {
  try {
    return storage()?.getItem(PREFS_KEY) ?? null;
  } catch {
    return null;
  }
}

let current: Prefs | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of [...listeners]) fn();
}

function onStorage(e: StorageEvent) {
  // `key` is null when another tab cleared the whole storage.
  if (e.key !== null && e.key !== PREFS_KEY) return;
  current = parsePrefs(readStored());
  emit();
}

/** Calls `fn` on every change, in this tab or (through the `storage` event) another. Returns the unsubscribe. */
export function subscribePrefs(fn: () => void) {
  listeners.add(fn);
  if (listeners.size === 1 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** The current preferences, for code outside React (key handlers read this at the moment of the key press). */
export function getPrefs(): Prefs {
  return (current ??= parsePrefs(readStored()));
}

const serverSnapshot = () => DEFAULT_PREFS;

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribePrefs, getPrefs, serverSnapshot);
}

/** Changes one preference: at once in this tab, saved when storage allows, and seen by other tabs. */
export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  const next = parsePrefs(JSON.stringify({ ...getPrefs(), [key]: value }));
  current = next;
  try {
    storage()?.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // Full or blocked storage: the value still holds for this visit.
  }
  emit();
}

/** Tests only: forget the in-memory copy so the next read comes from storage again. */
export function resetPrefsCache(): void {
  current = null;
}
