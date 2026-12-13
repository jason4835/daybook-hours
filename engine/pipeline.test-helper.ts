/** Test helpers for crawls: String's Fetch and Search APIs played from the saved public pages. Not a test file. */
import { fixtureOrEmpty, hasFixture } from "./fixture-files.test-helper";

/** A saved public page, or "" when it is absent: tests that crawl from these pages skip themselves without them. */
export const fixture = fixtureOrEmpty;

/** Whether every saved page a crawl test plays from is present (they are not redistributed with the public copy). */
export const HAS_CRAWL_PAGES = hasFixture(
  "hotelsbyday-all.html",
  "byhours-listing.html",
  "byhours-search.json",
  "nappr-listing.html",
  "dayuse-s.html",
  "dayuse-hotel.html",
  "daybreak.html",
  "daybreak.md",
  "resortpass.md",
  "googlehotels-hotel.json",
);

/**
 * Answers a listing request instead of the saved page: a page body, a destination status (404, …) to answer with,
 * an Error to fail String's request at the network level (as a timeout does), or undefined for the default.
 * `attempt` counts this URL's requests (in this format) from 1.
 */
export type Serve = (url: string, attempt: number, format?: string) => string | number | Error | undefined;

/** Plays String's Fetch and Search APIs from the saved public pages. Every other destination answers 404. */
export function fakeStringApi(down: string[] = [], serve?: Serve) {
  const requests: { surface: string; url?: string; format?: string }[] = [];
  const attempts = new Map<string, number>();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const endpoint = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as { url?: string; format?: string; query?: string };
    if (endpoint.includes("/v1/integrations/")) {
      requests.push({ surface: "integration" });
      return Response.json({ error: "bad_request", message: "Invalid input" }, { status: 400 });
    }
    if (down.some((host) => body.url?.includes(host))) return new Response("upstream", { status: 503 });
    if (endpoint.endsWith("/v1/search")) {
      requests.push({ surface: "search" });
      return Response.json({ results: [] }, { headers: { "x-billed-request-type": "search" } });
    }
    requests.push({ surface: "fetch", url: body.url, format: body.format });
    const url = body.url ?? "";
    const key = `${body.format}:${url}`;
    attempts.set(key, (attempts.get(key) ?? 0) + 1);
    const served = serve?.(url, attempts.get(key)!, body.format);
    if (served instanceof Error) throw served;
    const page =
      typeof served === "string" ? served
      : typeof served === "number" ? undefined
      : url.includes("dayuse.com/s/") ? fixture("dayuse-s.html")
      : url.includes("dayuse.com/hotels/") ? fixture("dayuse-hotel.html")
      : url.includes("daybreakhotels.com") ? fixture(body.format === "markdown" ? "daybreak.md" : "daybreak.html")
      : url.includes("resortpass.com") ? fixture("resortpass.md")
      : undefined;
    const status = typeof served === "number" ? served : page ? 200 : 404;
    return new Response(page ?? "Not found", {
      headers: { "x-status-code": String(status), "x-final-url": url, "x-billed-request-type": "request_standard" },
    });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const NEXT_DATA = /(<script id="__NEXT_DATA__"[^>]*>)([\s\S]*?)(<\/script>)/;

/**
 * The saved Dayuse page's 50 hotels as five distinct pages of 10 (the saved page alone would repeat the same 50 on
 * every page). Hotels in `drop` are left out, as if they had left Dayuse.
 */
export function dayusePages(drop: string[] = []): string[] {
  const html = fixture("dayuse-s.html");
  if (!html) return [];
  const data = JSON.parse(NEXT_DATA.exec(html)![2]);
  const hotels = (data.props.pageProps.prefetchedHotels.hotels as { id: number }[]).filter((h) => !drop.includes(String(h.id)));
  const pages = [0, 1, 2, 3, 4].map((i) => hotels.slice(i * 10, i * 10 + 10));
  return pages.map((page, i) => {
    const copy = structuredClone(data);
    copy.props.pageProps.prefetchedHotels = { hotels: page, pagination: { page: i + 1, total: hotels.length, itemsPerPage: 10, lastPage: 5 } };
    return html.replace(NEXT_DATA, (_m, open: string, _json: string, close: string) => `${open}${JSON.stringify(copy)}${close}`);
  });
}

/** The Dayuse ids on each page of `dayusePages()`. */
export function dayusePageIds(drop: string[] = []): string[][] {
  return dayusePages(drop).map((html) => (JSON.parse(NEXT_DATA.exec(html)![2]).props.pageProps.prefetchedHotels.hotels as { id: number }[]).map((h) => String(h.id)));
}

/** Serves `pages` for Dayuse listing page N (from its `page=N`). */
export function serveDayuse(pages: string[], fail?: (page: number, attempt: number) => number | Error | undefined): Serve {
  return (url, attempt) => {
    const n = /dayuse\.com\/s\/.*[?&]page=(\d+)/.exec(url)?.[1];
    if (!n) return undefined;
    return fail?.(Number(n), attempt) ?? pages[Number(n) - 1];
  };
}

/** The saved DayBreakHotels page without its map markers (so it no longer lists every result). */
export function daybreakWithoutMap(): string {
  const re = /(<script[^>]*id="dbh-app-state"[^>]*>)([\s\S]*?)(<\/script>)/;
  const html = fixture("daybreak.html");
  const state = JSON.parse(re.exec(html)![2]);
  state.hotels.hotelsMarkersApiData[0].items = [];
  return html.replace(re, (_m, open: string, _json: string, close: string) => `${open}${JSON.stringify(state)}${close}`);
}
