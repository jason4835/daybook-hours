import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/edge-functions";
import { API_KEYS, SHARE_TOKEN, STORE_NAME } from "../functions/lib/keys.ts";
import { cardCacheTag, cardPng, metaTags, toPreview, withMeta, type PreviewShare } from "./lib/sheet-card.ts";

/**
 * Link previews for shared day sheets. A general manager gets /d/<token> in an email, Slack or a text message; the app
 * that shows it fetches the page and reads its head before anyone opens it. The page is a single-page app whose head
 * says only "Daybook", so this edge function puts the sheet's own title, description and card image into it, and
 * draws that card at /d/<token>/card.png.
 *
 * Only what the public page shows goes in: the hotel's name, the date its listings were read, and the hours. The page
 * itself is passed through untouched otherwise, reads and sets no cookie, and stays `noindex`. An unknown or withdrawn
 * token gets the page as it is (the app says the link is no longer active) and no card. Any failure bypasses this
 * function (`onError: "bypass"`), so the sheet always loads.
 *
 * The card is cached on Netlify's CDN under a tag derived from the token; withdrawing the link purges that tag
 * (netlify/functions/lib/sheets.ts), so a withdrawn sheet's card is gone at once rather than when the cache expires.
 */
async function loadShare(token: string): Promise<PreviewShare | null> {
  if (!SHARE_TOKEN.test(token)) return null;
  return ((await getStore(STORE_NAME).get(API_KEYS.sheet(token), { type: "json", consistency: "strong" })) as PreviewShare | null) ?? null;
}

const PUBLIC = { "x-robots-tag": "noindex, nofollow", "referrer-policy": "strict-origin-when-cross-origin" };

export default async (req: Request, context: Context): Promise<Response | undefined> => {
  const token = context.params.token ?? "";
  const url = new URL(req.url);
  const card = url.pathname.endsWith("/card.png");
  const share = await loadShare(token);

  if (card) {
    if (!share) return new Response("Not found", { status: 404, headers: { ...PUBLIC, "cache-control": "no-store" } });
    return new Response((await cardPng(toPreview(share))) as BodyInit, {
      headers: {
        ...PUBLIC,
        "content-type": "image/png",
        // Browsers and unfurlers may keep it a day; Netlify's CDN keeps it until the link is withdrawn (purged by tag).
        "cache-control": "public, max-age=3600",
        "netlify-cdn-cache-control": "public, durable, s-maxage=31536000",
        "netlify-cache-tag": await cardCacheTag(token),
      },
    });
  }

  const page = await context.next();
  if (!share || !page.headers.get("content-type")?.includes("text/html")) return page;
  const imageUrl = new URL(`/d/${token}/card.png`, url.origin).href;
  const headers = new Headers(page.headers);
  headers.delete("content-length");
  headers.set("cache-control", "private, no-store");
  for (const [name, value] of Object.entries(PUBLIC)) headers.set(name, value);
  return new Response(withMeta(await page.text(), metaTags(toPreview(share), imageUrl)), { status: page.status, headers });
};

export const config: Config = {
  path: ["/d/:token", "/d/:token/card.png"],
  method: "GET",
  // Responses say for themselves what may be cached: the card for long, the page not at all.
  cache: "manual",
  onError: "bypass",
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
