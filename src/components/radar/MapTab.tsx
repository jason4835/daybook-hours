/**
 * Radar map. Lazy-loaded with maplibre-gl so the main bundle stays small.
 * Basemap: OpenFreeMap Positron (keyless). If it can't load, hotels and zones still draw on a plain background.
 */
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AttributionControl, Map as MlMap, Marker, NavigationControl, Popup, setWorkerUrl, type GeoJSONSource, type GeoJSONSourceSpecification, type StyleSpecification } from "maplibre-gl";
// MapLibre finds its worker next to its own module, which bundlers move. Point it at the emitted file explicitly.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { MapHotel, RadarResponse } from "@shared/api";
import type { HourRange } from "@shared/hours";
import type { NapprStatus } from "@shared/types";
import { PRIORITY_ZONES, ZONE_GEO, ZONES } from "@shared/constants";
import { EmptyState, Panel } from "@/components/ui";
import { useClock } from "@/api/hooks";
import { MarketClock, MarketClockError, MarketClockSkeleton } from "@/components/clock/MarketClock";
import { brushLabel, brushMask, useHourBrush } from "@/lib/brush";
import { cn, count, money } from "@/lib/format";
import { withBrush } from "@/lib/nav";
import { napprStatusText } from "@/lib/platform";
import { priorityZoneFeatures } from "@/lib/zonesGeo";

setWorkerUrl(workerUrl);

const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "bg", type: "background", paint: { "background-color": "#EEF3F8" } }],
};

/**
 * The one Nappr blue, read from the design token (--color-p-nappr) so the map's dots match every day strip and the
 * clock. MapLibre needs a literal colour, hence the read; the fallback is the token's value.
 */
function token(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
const NAPPR_BLUE = token("--color-p-nappr", "#0D79B3");

/** The ring round a "direct" dot, so it differs from "via aggregator" by more than a shade of blue. */
const RING_INK = "#0C1A2B";

const COLORS: Record<NapprStatus, string> = {
  not_on_nappr: "#0C1A2B",
  via_aggregator: NAPPR_BLUE,
  direct: "#095F8C",
};

let styleText: Promise<string | null> | undefined;

/** The base style, fetched once per page load; a failed fetch is retried on the next mount. Each map gets its own copy. */
async function loadStyle(): Promise<StyleSpecification | null> {
  styleText ??= fetchStyle().then((text) => {
    if (text === null) styleText = undefined;
    return text;
  });
  const text = await styleText;
  return text === null ? null : (JSON.parse(text) as StyleSpecification);
}

async function fetchStyle(): Promise<string | null> {
  const ac = new AbortController();
  const t = window.setTimeout(() => ac.abort(), 6000);
  try {
    const r = await fetch(STYLE_URL, { signal: ac.signal });
    if (!r.ok) return null;
    const text = await r.text();
    JSON.parse(text); // a broken body is a failed fetch, not a cached one
    return text;
  } catch {
    return null;
  } finally {
    window.clearTimeout(t);
  }
}

/** Dot colours while hours are brushed: dark = Nappr does not sell the hotel in those hours, sky = it does. */
const BRUSH_COLORS = { dark: "#0C1A2B", sky: NAPPR_BLUE } as const;

export interface BrushedSplit {
  /** Hotels sold on the market or on Nappr in some brushed hour. */
  shown: MapHotel[];
  dark: number;
  sky: number;
}

/** Which hotels the map shows for a brush: `hours.market | hours.nappr` meets the range. Rows without hours never do. */
export function splitByBrush(hotels: MapHotel[], range: HourRange): BrushedSplit {
  const mask = brushMask(range);
  const shown: MapHotel[] = [];
  let dark = 0;
  let sky = 0;
  for (const h of hotels) {
    if (!h.hours || ((h.hours.market | h.hours.nappr) & mask) === 0) continue;
    shown.push(h);
    if ((h.hours.nappr & mask) !== 0) sky++;
    else dark++;
  }
  return { shown, dark, sky };
}

/** "262 of 277 hotels have a position on the map" (the denominator stated once, from the data). */
export function positionText(placed: number, total: number | undefined): string {
  if (total == null || total < placed) return `${count(placed)} ${placed === 1 ? "hotel is" : "hotels are"} on the map`;
  return `${count(placed)} of ${count(total)} hotels are on the map`;
}

function hotelFeatures(hotels: MapHotel[], range: HourRange | null) {
  const list = range ? splitByBrush(hotels, range).shown : hotels;
  const mask = range ? brushMask(range) : 0;
  return {
    type: "FeatureCollection" as const,
    features: list.map((h) => {
      const napprInRange = range ? ((h.hours?.nappr ?? 0) & mask) !== 0 : null;
      return {
        type: "Feature" as const,
        properties: {
          id: h.id,
          name: h.name,
          status: h.napprStatus,
          score: h.score ?? null,
          price: h.fromPrice ?? null,
          platforms: h.platforms.join(","),
          color: napprInRange === null ? COLORS[h.napprStatus] : napprInRange ? BRUSH_COLORS.sky : BRUSH_COLORS.dark,
          inRange: napprInRange === null ? "" : napprInRange ? "yes" : "no",
          // The ink ring that tells "direct" from "via aggregator" (not by shade alone); the brushed colours have no ring.
          ring: napprInRange === null ? h.napprStatus : "",
        },
        geometry: { type: "Point" as const, coordinates: [h.lng, h.lat] },
      };
    }),
  };
}

/** The nearest-rank value at fraction `p` of an ascending list. */
function quantile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
}

/**
 * The first view: the 5th to 95th percentile of longitude and latitude, so a few outliers (New Jersey, Westchester)
 * do not shrink Manhattan to a small cluster. With fewer than 20 hotels, every hotel.
 */
export function fitExtent(hotels: readonly Pick<MapHotel, "lat" | "lng">[]): [[number, number], [number, number]] {
  const lngs = hotels.map((h) => h.lng).sort((a, b) => a - b);
  const lats = hotels.map((h) => h.lat).sort((a, b) => a - b);
  const [lo, hi] = hotels.length < 20 ? [0, 1] : [0.05, 0.95];
  return [
    [quantile(lngs, lo), quantile(lats, lo)],
    [quantile(lngs, hi), quantile(lats, hi)],
  ];
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export default function MapTab({ data }: { data: RadarResponse }) {
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [basemap, setBasemap] = useState<"loading" | "ok" | "fallback" | "partial" | "unsupported">("loading");
  const hotels = data.map;
  const brush = useHourBrush();
  const range = brush.range;
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const mapRef = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const split = useMemo(() => (range ? splitByBrush(hotels, range) : null), [hotels, range]);
  const hotelsTotal = useClock().data?.clock.hotelsTotal;
  const counts = useMemo(() => {
    const c: Record<NapprStatus, number> = { not_on_nappr: 0, via_aggregator: 0, direct: 0 };
    for (const h of hotels) c[h.napprStatus]++;
    return c;
  }, [hotels]);

  useEffect(() => {
    if (!ref.current || hotels.length === 0) return;
    let map: MlMap | null = null;
    let cancelled = false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    (async () => {
      const style = await loadStyle();
      if (cancelled || !ref.current) return;
      setBasemap(style ? "ok" : "fallback");
      try {
        map = new MlMap({
          container: ref.current,
          style: style ?? FALLBACK_STYLE,
          center: [-73.92, 40.73],
          zoom: 10.4,
          attributionControl: false,
          cooperativeGestures: true,
        });
      } catch {
        // No WebGL2 (an old browser, or graphics acceleration switched off): say so instead of an empty grey box.
        setBasemap("unsupported");
        return;
      }
      map.addControl(new NavigationControl({ showCompass: false }), "top-right");
      // Top-left, not the default bottom-right: the hosting badge sits over the viewport's bottom-right corner.
      map.addControl(new AttributionControl({ compact: true }), "top-left");
      map.on("error", () => setBasemap((b) => (b === "ok" ? "partial" : b)));

      mapRef.current = map;
      map.on("load", () => {
        if (!map) return;
        map.addSource("zones", { type: "geojson", data: priorityZoneFeatures() as unknown as GeoJSONSourceSpecification["data"] });
        map.addLayer({ id: "zones-fill", type: "fill", source: "zones", paint: { "fill-color": NAPPR_BLUE, "fill-opacity": 0.06 } });
        map.addLayer({ id: "zones-line", type: "line", source: "zones", paint: { "line-color": "#095F8C", "line-width": 1.25, "line-dasharray": [3, 2] } });

        map.addSource("hotels", { type: "geojson", data: hotelFeatures(hotels, rangeRef.current) as unknown as GeoJSONSourceSpecification["data"] });
        map.addLayer({
          id: "hotels",
          type: "circle",
          source: "hotels",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 5, 13, 9],
            "circle-color": ["get", "color"],
            "circle-stroke-color": ["case", ["==", ["get", "ring"], "direct"], RING_INK, "#ffffff"],
            "circle-stroke-width": ["case", ["==", ["get", "ring"], "direct"], 2.5, 1.5],
          },
        });

        // Zone labels as HTML markers so they render even without the basemap's glyphs.
        for (const z of PRIORITY_ZONES) {
          const el = document.createElement("div");
          el.className = "rounded-md bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-sky-ink shadow-[0_0_0_1px_#B5E1F7]";
          el.textContent = ZONES[z].label;
          el.setAttribute("aria-hidden", "true");
          const g = ZONE_GEO[z as keyof typeof ZONE_GEO] as { lat?: number; lng?: number };
          const [lng, lat] = g.lat != null && g.lng != null ? [g.lng, g.lat] : ZONES[z].center;
          new Marker({ element: el, anchor: z === "penn" ? "top" : "center" }).setLngLat([lng, lat]).addTo(map);
        }

        const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 10, maxWidth: "260px" });
        map.on("mouseenter", "hotels", (e) => {
          if (!map) return;
          map.getCanvas().style.cursor = "pointer";
          const f = e.features?.[0];
          if (!f) return;
          const p = f.properties as { name: string; status: NapprStatus; score: number | null; price: number | null; inRange?: string };
          const r = rangeRef.current;
          const hoursLine =
            r && p.inRange
              ? `<div style="color:#2A3A4E;margin-top:2px">${p.inRange === "yes" ? "On Nappr" : "Not on Nappr"} from ${escapeHtml(brushLabel(r))}</div>`
              : "";
          const coords = (f.geometry as unknown as { coordinates: [number, number] }).coordinates;
          popup
            .setLngLat(coords)
            .setHTML(
              `<div style="font-size:13px;line-height:1.35"><div style="font-weight:600;color:#0C1A2B">${escapeHtml(p.name)}</div><div style="color:#5A6B7F;margin-top:2px">${escapeHtml(
                napprStatusText(p.status),
              )}${p.score != null ? `, score ${p.score}` : ""}${p.price != null ? `, from ${money(p.price)}` : ""}</div>${hoursLine}<div style="color:#095F8C;margin-top:4px">Click to open the lead</div></div>`,
            )
            .addTo(map);
        });
        map.on("mouseleave", "hotels", () => {
          if (!map) return;
          map.getCanvas().style.cursor = "";
          popup.remove();
        });
        map.on("click", "hotels", (e) => {
          const id = (e.features?.[0]?.properties as { id?: string } | undefined)?.id;
          // The lead opens with the hours the map is filtered to, as every other link to a brush screen does. Read at
          // click time: the map is built once and the brush changes under it.
          if (id) navigate(withBrush(`/leads/${id}`, window.location.search));
        });

        if (hotels.length > 1) {
          // On a wide screen the clock card floats over the map's bottom edge, so the hotels are framed above it.
          const floating = window.matchMedia("(min-width: 768px)").matches;
          map.fitBounds(fitExtent(hotels), { padding: { top: 48, right: 56, left: 48, bottom: floating ? 200 : 48 }, maxZoom: 13, duration: reduced ? 0 : 600 });
        }
        setReady(true);
      });
    })();

    return () => {
      cancelled = true;
      setReady(false);
      mapRef.current = null;
      map?.remove();
    };
  }, [hotels, navigate]);

  // The brush recolours and filters the dots in place; the map itself is not rebuilt.
  useEffect(() => {
    const src = ready ? (mapRef.current?.getSource("hotels") as GeoJSONSource | undefined) : undefined;
    src?.setData(hotelFeatures(hotels, range) as unknown as Parameters<GeoJSONSource["setData"]>[0]);
  }, [ready, hotels, range]);

  if (hotels.length === 0) {
    return (
      <Panel>
        <EmptyState title="No hotels with coordinates yet">
          The map plots every hotel the crawl located. It fills in after the first crawl.
        </EmptyState>
      </Panel>
    );
  }

  const statusLegend = (
    <ul className="flex flex-wrap items-center gap-3 text-[12px] text-ink-2" aria-label="Legend">
      {(["not_on_nappr", "via_aggregator", "direct"] as NapprStatus[]).filter((st) => counts[st] > 0).map((st) => (
        <li key={st} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn("size-2.5 rounded-full", st === "direct" ? "ring-2 ring-ink" : "ring-2 ring-white")}
            style={{ background: COLORS[st] }}
          />
          {napprStatusText(st)} <span className="text-muted tnum">{counts[st]}</span>
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className="h-2.5 w-4 rounded-[2px] border border-dashed border-sky-ink bg-sky-wash" />
        Priority zone
      </li>
    </ul>
  );
  const brushLegend =
    range && split ? (
      <ul className="flex flex-wrap items-center gap-3 text-[12px] text-ink-2" aria-label="Legend">
        {split.dark > 0 ? (
          <li className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-full ring-2 ring-white" style={{ background: BRUSH_COLORS.dark }} />
            Not on Nappr in those hours <span className="text-muted tnum">{count(split.dark)}</span>
          </li>
        ) : null}
        {split.sky > 0 ? (
          <li className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-full ring-2 ring-white" style={{ background: BRUSH_COLORS.sky }} />
            On Nappr in those hours <span className="text-muted tnum">{count(split.sky)}</span>
          </li>
        ) : null}
      </ul>
    ) : null;

  const title = range ? `Hotels sold from ${brushLabel(range)}` : "Hotels by Nappr status";
  const summary =
    range && split
      ? `${count(split.shown.length)} of ${count(hotels.length)} hotels sell a room in those hours`
      : `${positionText(hotels.length, hotelsTotal)}. Click one to open its lead.`;

  // The map is the page: it runs from under the tabs to the bottom of the screen, and the hour clock and the key sit in
  // one card over its lower edge (below the map on a phone, where there is no room to float).
  return (
    <section aria-labelledby="map-h">
      <h2 id="map-h" className="sr-only">
        {title}
      </h2>
      <p aria-live="polite" className="mb-2 text-[13px] text-ink-2">
        {summary}
      </p>
      <div className="relative overflow-hidden rounded-[10px] border border-line">
        <div
          ref={ref}
          role="region"
          aria-label={
            range && split
              ? `Map of the ${split.shown.length} hotels that sell a room from ${brushLabel(range)}: ${split.dark} not on Nappr in those hours, ${split.sky} on Nappr in those hours.`
              : `Map of ${hotels.length} hotels in New York: ${counts.not_on_nappr} not on Nappr, ${counts.via_aggregator + counts.direct} on Nappr. Leads lists the same hotels as text.`
          }
          className="h-[max(480px,calc(100dvh-220px))] w-full bg-[#EEF3F8]"
        />
        {basemap === "unsupported" ? (
          <div className="absolute inset-x-3 top-3 rounded-lg border border-line bg-surface/95 px-3 py-2 text-[13px] text-ink-2">
            This browser can’t draw the map: it needs WebGL, which is missing or switched off here. <Link to="/leads" className="link">Leads lists the same hotels</Link>.
          </div>
        ) : null}
        {basemap === "fallback" || basemap === "partial" ? (
          <div className="absolute top-3 left-12 rounded-lg border border-line bg-surface/95 px-3 py-2 text-[12px] text-ink-2">
            {basemap === "fallback" ? "The street map didn’t load. Hotels and zones are drawn on a plain background." : "Some map tiles didn’t load. Hotel positions are still accurate."}
          </div>
        ) : null}
        <div className="z-10 border-t border-line bg-surface p-3 md:absolute md:bottom-3 md:left-3 md:w-[min(600px,calc(100%-24px))] md:rounded-lg md:border md:shadow-[0_8px_28px_rgba(12,26,43,0.14)]">
          <MapScrubber />
          <div className="mt-2">{brushLegend ?? statusLegend}</div>
        </div>
      </div>
      {range ? <p className="mt-2 text-[12px] text-muted">Clear the hours on the clock to see every hotel.</p> : null}
    </section>
  );
}

/** The compact clock over the map: drag across it to show only the hotels sold in those hours. */
function MapScrubber() {
  const q = useClock();
  return (
    <div>
      {q.isLoading ? (
        <MarketClockSkeleton size="sm" />
      ) : q.isError || !q.data ? (
        <MarketClockError onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : (
        <MarketClock clock={q.data.clock} size="sm" />
      )}
    </div>
  );
}
