import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NavLink, Outlet, ScrollRestoration, useLocation, useMatches, useNavigate } from "react-router-dom";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Keyboard, Lock, Search } from "lucide-react";
import { PHONE_HEADER_NAV, SECONDARY_NAV, withBrush } from "@/lib/nav";
import { APP_NAV, APP_PHONE_TAB_NAV, APP_PRIMARY_NAV, type ShellNavItem } from "./lucy/nav";
import { APP_NAME } from "@shared/constants";
import { leadsQuery, lucyQuery, radarQuery, useSession, useSummary } from "@/api/hooks";
import { parseFilters } from "@/lib/filters";
import { cn } from "@/lib/format";
import { hasModifier, isTypingTarget, modKey } from "@/lib/keys";
import { getPrefs, usePrefs } from "@/lib/prefs";
import { formatLocalDate, formatWhenNY } from "@/lib/time";
import { Kbd, Skeleton, Tip } from "./ui";
import { HoverTipLayer } from "./HoverTips";

// Loaded on first open so cmdk and the dialog stay out of the first paint.
const CommandPalette = lazy(() => import("./CommandPalette").then((m) => ({ default: m.CommandPalette })));
const ShortcutSheet = lazy(() => import("./ShortcutSheet").then((m) => ({ default: m.ShortcutSheet })));

/** Route chunk loaders by path (from router.tsx, passed in so this module does not import the router). */
type RouteLoaders = Record<string, () => Promise<unknown>>;

/**
 * A navigation target's path, and for Leads and Radar the query the screen asks for first (the hook's own
 * definition). Leads filters are read from the link's query string with the same parser the screen uses.
 */
export function preloadTarget(to: string) {
  const q = to.indexOf("?");
  const path = q === -1 ? to : to.slice(0, q);
  const leads = path === "/leads" ? leadsQuery(leadsArrivalFilters(new URLSearchParams(q === -1 ? "" : to.slice(q + 1)))) : undefined;
  const radar = path === "/radar" ? radarQuery() : undefined;
  const lucy = path === "/lucy" ? lucyQuery() : undefined;
  return {
    path,
    queryKey: (leads ?? radar ?? lucy)?.queryKey,
    prefetch: (qc: QueryClient) => (leads ? qc.prefetchQuery(leads) : radar ? qc.prefetchQuery(radar) : lucy ? qc.prefetchQuery(lucy) : Promise.resolve()),
  };
}

/** The filters Leads opens with for a link's query: the default zone (Settings) applies when the link has no filters. */
function leadsArrivalFilters(params: URLSearchParams) {
  const f = parseFilters(params);
  const zone = getPrefs().defaultZone;
  return params.size === 0 && zone ? { ...f, zone } : f;
}

/** Warms a navigation target on hover or focus: its code chunk and its first query. */
function usePreload(routeLoaders: RouteLoaders | undefined) {
  const qc = useQueryClient();
  return useCallback(
    (to: string) => {
      const { path, prefetch } = preloadTarget(to);
      routeLoaders?.[path]?.().catch(() => {});
      void prefetch(qc);
    },
    [qc, routeLoaders],
  );
}

interface ShellApi {
  openPalette: () => void;
  openShortcuts: () => void;
}
const ShellContext = createContext<ShellApi>({ openPalette: () => {}, openShortcuts: () => {} });
export const useShell = () => useContext(ShellContext);


/** The mark: a half sun on a day strip of five parts, one of them blue. Same drawing as public/favicon.svg. */
function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className}>
      <rect width="32" height="32" rx="8" fill="#0C1A2B" />
      <path d="M9 16.5a7 7 0 0 1 14 0Z" fill="#FFFFFF" />
      <rect x="6.0" y="19.5" width="3.2" height="4" rx="0.6" fill="#FFFFFF" />
      <rect x="10.2" y="19.5" width="3.2" height="4" rx="0.6" fill="#FFFFFF" />
      <rect x="14.4" y="19.5" width="3.2" height="4" rx="0.6" fill="#FFFFFF" />
      <rect x="18.6" y="19.5" width="3.2" height="4" rx="0.6" fill="#4FB3E8" />
      <rect x="22.8" y="19.5" width="3.2" height="4" rx="0.6" fill="#FFFFFF" />
    </svg>
  );
}

export function ModeBadge({ compact }: { compact?: boolean }) {
  const { data, isLoading } = useSession();
  if (isLoading) return <Skeleton className="h-[22px] w-24" />;
  if (!data) return null;
  const priv = data.mode === "private";
  return (
    <Tip
      content={
        priv
          ? "Private mode: Nappr’s side of every comparison comes from Jared’s uploaded inventory. Only visible to signed-in users."
          : "Demo data: everything shown comes from public listings. Nappr’s side is its public NYC listing."
      }
      side="right"
    >
      <NavLink
        to="/settings#data"
        className={cn(
          "inline-flex h-[22px] items-center gap-1 rounded-md text-[12px] font-semibold whitespace-nowrap",
          priv ? "bg-ink px-1.5 text-white" : "text-ink-2 hover:text-ink",
        )}
      >
        {priv ? <Lock className="size-3" aria-hidden /> : null}
        {priv ? "Private" : compact ? "Demo" : "Demo data"}
      </NavLink>
    </Tip>
  );
}

/** The data's age, in the one wording used everywhere: "Data last pulled Dec 11". */
export function listingsReadText(source: "seed" | "live", snapshotDate: string, capturedAt: string): string {
  return source === "seed" ? `Data last pulled ${formatLocalDate(snapshotDate)}` : `Data last pulled ${formatWhenNY(capturedAt)}`;
}

export function FreshnessLine({ className }: { className?: string }) {
  const { data, isLoading, isError } = useSummary();
  if (isLoading) return <Skeleton className={cn("h-3.5 w-36", className)} />;
  if (isError || !data) return <span className={cn("text-[12px] text-muted", className)}>Data freshness unknown</span>;
  const f = data.freshness;
  const text = listingsReadText(f.source, f.snapshotDate, f.capturedAt);
  return (
    <span className={cn("text-[12px] text-muted tnum", className)} title={`Snapshot ${f.snapshotDate}, captured ${new Date(f.capturedAt).toLocaleString()}`}>
      {text}
    </span>
  );
}

function RouteFallback() {
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8" aria-busy>
      <Skeleton className="h-8 w-72 max-w-full" />
      <Skeleton className="mt-3 h-4 w-96 max-w-full" />
      <Skeleton className="mt-8 h-72" />
    </div>
  );
}

/** Pages outside the shell (sign-in, a failure before the shell loads): the rail's brand lockup over a centred column. */
export function StandaloneFrame({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col bg-paper px-6 py-8 text-ink sm:px-10">
      <header className="flex items-center gap-2.5">
        <Mark className="size-8" />
        <div className="leading-tight">
          <div className="font-display text-[19px] text-ink">{APP_NAME}</div>
          <div className="text-[11px] text-muted">for Nappr</div>
        </div>
      </header>
      <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col justify-center py-16">{children}</div>
      {footer ? <footer className="text-center text-[12px] text-muted">{footer}</footer> : null}
    </main>
  );
}

/** The shell's outline while the session is checked: static markup, no data components, no requests. */
export function ShellSkeleton() {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[232px_1fr]" role="status" aria-label="Checking your session">
      <div className="hidden border-r border-line bg-surface lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col">
        <div className="flex items-center gap-2.5 px-5 pt-5 pb-4">
          <Mark className="size-7" />
          <div className="leading-tight">
            <div className="font-display text-[19px] text-ink">{APP_NAME}</div>
            <div className="text-[11px] text-muted">for Nappr</div>
          </div>
        </div>
        <div className="px-3"><div className="h-9 rounded-lg border border-line bg-paper" /></div>
        <div className="mt-4 space-y-0.5 px-3">
          {APP_PRIMARY_NAV.map((n) => (
            <div key={n.to} className="flex h-9 items-center gap-2.5 px-2.5">
              <Skeleton className="size-4" />
              <Skeleton className="h-3 w-20" />
            </div>
          ))}
        </div>
      </div>
      <div className="border-b border-line bg-surface lg:hidden">
        <div className="flex h-14 items-center gap-2 border-b border-line px-4">
          <Mark className="size-6" />
          <span className="font-display text-[18px]">{APP_NAME}</span>
        </div>
        <div className="grid h-11 grid-flow-col auto-cols-[minmax(64px,1fr)] items-center">
          {APP_PHONE_TAB_NAV.map((n) => (
            <div key={n.to} className="flex justify-center"><Skeleton className="h-3 w-12" /></div>
          ))}
        </div>
      </div>
      <div className="min-w-0"><RouteFallback /></div>
    </div>
  );
}

function RailLink({ n, quiet, preload }: { n: ShellNavItem; quiet?: boolean; preload: (to: string) => void }) {
  const { search } = useLocation();
  const shortcuts = usePrefs().shortcuts;
  const to = withBrush(n.to, search);
  return (
    <NavLink
      to={to}
      end={n.end}
      onPointerEnter={() => preload(to)}
      onFocus={() => preload(to)}
      className={({ isActive }) =>
        cn(
          "group relative flex items-center gap-2.5 rounded-lg px-2.5 font-medium transition-colors",
          quiet ? "h-8 text-[13px]" : "h-9 text-[14px]",
          isActive ? "bg-sky-wash text-ink" : quiet ? "text-muted hover:bg-hover hover:text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
        )
      }
    >
      {({ isActive }) => (
        <>
          <n.icon
            className={cn(quiet ? "size-4" : "size-[18px]", isActive ? "text-sky-ink" : "text-muted group-hover:text-ink-2")}
            aria-hidden
            strokeWidth={1.9}
          />
          {n.label}
          {shortcuts ? (
            // Rolls up on hover like the next face of a cube (unhurried) and drops away at once when the pointer leaves.
            <span className="ml-auto inline-flex [perspective:240px]" aria-hidden>
              <span className="nav-keys inline-flex items-center gap-1 text-[12px] font-normal text-muted">
                <Kbd>G</Kbd>
                then
                <Kbd>{n.key.toUpperCase()}</Kbd>
              </span>
            </span>
          ) : null}
        </>
      )}
    </NavLink>
  );
}

export function AppShell({ routeLoaders }: { routeLoaders?: RouteLoaders }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const gPending = useRef<number | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const preload = usePreload(routeLoaders);
  // Keep the dialogs mounted after first use so their close animation and state survive.
  const paletteMounted = useRef(false);
  const shortcutsMounted = useRef(false);
  if (paletteOpen) paletteMounted.current = true;
  if (shortcutsOpen) shortcutsMounted.current = true;

  const api = useMemo<ShellApi>(() => ({ openPalette: () => setPaletteOpen(true), openShortcuts: () => setShortcutsOpen(true) }), []);

  const onKey = useCallback(
    (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      // Settings can turn single-key shortcuts off; the palette's Cmd/Ctrl+K above always works.
      if (!getPrefs().shortcuts) return;
      if (isTypingTarget(e.target) || hasModifier(e)) return;
      if (document.querySelector("[role=dialog]")) return;
      if ((e.target as Element | null)?.closest?.("[role=menu],[role=listbox]")) return;
      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (e.key === "g") {
        gPending.current = window.setTimeout(() => (gPending.current = null), 900);
        return;
      }
      if (gPending.current) {
        const item = APP_NAV.find((n) => n.key === e.key);
        window.clearTimeout(gPending.current);
        gPending.current = null;
        if (item) {
          e.preventDefault();
          navigate(withBrush(item.to, window.location.search));
        }
      }
    },
    [navigate],
  );

  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);

  // The phone's tab strip only scrolls when its tabs do not fit; then the active one is kept in view.
  const tabsRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = tabsRef.current;
    if (!list || list.scrollWidth <= list.clientWidth) return;
    const active = list.querySelector<HTMLElement>("[aria-current=page]");
    if (active) list.scrollTo({ left: active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2 });
  }, [location.pathname]);

  // Focus moves to the page only when the section changes (Leads and Runs keep focus while their id changes).
  const section = location.pathname.split("/")[1];
  const prevSection = useRef(section);
  useEffect(() => {
    if (prevSection.current !== section) {
      prevSection.current = section;
      mainRef.current?.focus({ preventScroll: true });
    }
  }, [section]);

  // Page title per section, and for an address no route knows (set here, not by the page: this effect runs after the
  // page's and would overwrite it). Day sheet previews set their own (the hotel's name).
  const notFound = useMatches().some((m) => (m.handle as { notFound?: boolean } | undefined)?.notFound);
  useEffect(() => {
    if (notFound) {
      document.title = `Not found · ${APP_NAME}`;
      return;
    }
    if (location.pathname.startsWith("/sheet/")) return;
    const item = [...APP_NAV].reverse().find((n) => (n.to === "/" ? location.pathname === "/" : location.pathname.startsWith(n.to)));
    document.title = item ? `${item.label} · ${APP_NAME}` : APP_NAME;
  }, [location.pathname, notFound]);

  return (
    <ShellContext.Provider value={api}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-ink focus:px-3 focus:py-2 focus:text-white"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        Skip to content
      </a>
      <div className="min-h-dvh lg:grid lg:grid-cols-[232px_1fr]">
        {/* Desktop rail */}
        <aside className="hidden border-r border-line bg-surface lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col">
          <div className="flex items-center gap-2.5 px-5 pt-5 pb-4">
            <Mark className="size-7" />
            <div className="leading-tight">
              <div className="font-display text-[19px] text-ink">{APP_NAME}</div>
              <div className="text-[11px] text-muted">for Nappr</div>
            </div>
          </div>
          <div className="px-3">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-paper px-2.5 text-[13px] text-muted transition-colors hover:border-line-strong hover:text-ink"
            >
              <Search className="size-4" aria-hidden />
              Search or jump to…
              <Kbd className="ml-auto">{modKey}K</Kbd>
            </button>
          </div>
          <nav aria-label="Main" className="mt-4 flex min-h-0 flex-1 flex-col px-3">
            <ul className="space-y-0.5">
              {APP_PRIMARY_NAV.map((n) => (
                <li key={n.to}>
                  <RailLink n={n} preload={preload} />
                </li>
              ))}
            </ul>
            <ul className="nav-secondary mt-auto space-y-0.5 pt-4 pb-3" aria-label="Reference">
              {SECONDARY_NAV.map((n) => (
                <li key={n.to}>
                  <RailLink n={n} quiet preload={preload} />
                </li>
              ))}
            </ul>
          </nav>
          <div className="space-y-2 border-t border-line px-5 py-4">
            <div className="flex items-center gap-2">
              <ModeBadge />
              <button type="button" onClick={() => setShortcutsOpen(true)} className="ml-auto rounded-md p-1 text-muted hover:bg-hover hover:text-ink" aria-label="Keyboard shortcuts">
                <Keyboard className="size-4" aria-hidden />
              </button>
            </div>
            <FreshnessLine className="block" />
            <p className="text-[11px] leading-snug text-muted">No email goes out without a person’s approval.</p>
          </div>
        </aside>

        {/* Mobile / tablet top bar and, under it, the main tabs. Both stay at the top: the hosting badge owns the bottom-right corner. */}
        <div className="sticky top-0 z-30 [@media(max-height:480px)]:static border-b border-line bg-surface/95 backdrop-blur lg:hidden">
          <header className="flex h-14 items-center gap-2 border-b border-line pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))]">
            {/* Settings, About and Search keep 44 px targets; under 360 px wide that leaves no room for the name. */}
            <Mark className="size-6 shrink-0" />
            <span className="font-display text-[18px] max-[359px]:sr-only">{APP_NAME}</span>
            <div className="ml-2">
              <ModeBadge compact />
            </div>
            <div className="ml-auto flex items-center">
              {PHONE_HEADER_NAV.map((n) => (
                <NavLink
                  key={n.to}
                  to={n.to}
                  aria-label={n.label}
                  title={n.label}
                  className={({ isActive }) =>
                    cn("inline-flex size-11 items-center justify-center rounded-lg hover:bg-hover", isActive ? "text-sky-ink" : "text-ink-2")
                  }
                >
                  <n.icon className="size-5" aria-hidden strokeWidth={1.9} />
                </NavLink>
              ))}
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="inline-flex size-11 items-center justify-center rounded-lg text-ink-2 hover:bg-hover"
                aria-label="Search or jump to"
              >
                <Search className="size-5" aria-hidden />
              </button>
            </div>
          </header>
          {/* Five tabs share the width. At 320 px each is 64 px wide; icon, 4 px gap and the longest label ("Today",
              13 px) take about 56. If a future label does not fit, the strip scrolls sideways (no visible scrollbar)
              instead of shrinking the text, and the active tab is scrolled into view. */}
          <nav aria-label="Main" className="pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
            <ul ref={tabsRef} className="grid auto-cols-[minmax(64px,1fr)] grid-flow-col overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {APP_PHONE_TAB_NAV.map((n) => (
                <li key={n.to} className="min-w-0">
                  <NavLink
                    to={withBrush(n.to, location.search)}
                    end={n.end}
                    onPointerEnter={() => preload(withBrush(n.to, location.search))}
                    onFocus={() => preload(withBrush(n.to, location.search))}
                    className={({ isActive }) =>
                      cn(
                        "flex h-11 items-center justify-center gap-1 border-b-2 px-1 text-[13px] font-medium whitespace-nowrap transition-colors",
                        isActive ? "border-sky text-sky-ink" : "border-transparent text-muted hover:text-ink",
                      )
                    }
                  >
                    <n.icon className="size-4" aria-hidden strokeWidth={1.9} />
                    {n.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>

        {/* Bottom padding keeps every page's last content clear of the hosting badge in the bottom-right corner.
            Leads at lg is a fixed-height grid whose own scroll panes carry that padding instead. Lucy has none: her request
            field sits on the bottom edge of the screen, as in a chat app. The side padding is the
            notch on a phone held sideways (zero everywhere else); each page keeps its own px-4 / md:px-8 inside it. */}
        <main
          id="main"
          ref={mainRef}
          tabIndex={-1}
          className={cn(
            "min-w-0 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] outline-none",
            !location.pathname.startsWith("/lucy") && "pb-[calc(96px+env(safe-area-inset-bottom))]",
            location.pathname.startsWith("/leads") && "lg:pb-0",
          )}
        >
          <Suspense fallback={<RouteFallback />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      {/* One scroll position per path. On phones a lead or a run is its own screen, opened from its list: it starts at
          the top, and Back returns the list to where it was. At lg Leads is a fixed-height grid (the window never
          scrolls); a run's detail sits beside the history, starting at its top, so a run picked far down the list
          would open with its heading above the viewport if the position were kept. */}
      <ScrollRestoration getKey={(l) => l.pathname} />
      {/* The one hover tooltip for elements that carry `data-tip` (lead rows on Leads, Today and Lucy). */}
      <HoverTipLayer />
      <Suspense fallback={null}>
        {paletteOpen || paletteMounted.current ? (
          <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} onShowShortcuts={() => setShortcutsOpen(true)} />
        ) : null}
        {shortcutsOpen || shortcutsMounted.current ? <ShortcutSheet open={shortcutsOpen} onOpenChange={setShortcutsOpen} /> : null}
      </Suspense>
    </ShellContext.Provider>
  );
}
