import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { rangeMask } from "../../../shared/hours";
import type { DaySheetShare } from "../../../shared/types";
import {
  CARD_H,
  CARD_W,
  cardCacheTag,
  cardPng,
  crc32,
  drawCard,
  hoursSentence,
  metaTags,
  toPreview,
  withMeta,
  wrap,
  type PreviewShare,
} from "./sheet-card";

const store = vi.hoisted(() => ({ data: new Map<string, unknown>() }));
vi.mock("@netlify/blobs", () => ({ getStore: () => ({ get: async (key: string) => store.data.get(key) ?? null }) }));

const TOKEN = "Tk_abcdefghijklmnopqrstuvwxyz012";
const SOLD = rangeMask(9, 17);
const UNSOLD = rangeMask(6, 9) | rangeMask(17, 24);

function share(name = "Aliz Hotel Times Square"): DaySheetShare {
  return {
    token: TOKEN,
    hotelId: "aliz",
    createdAt: "2026-12-12T15:00:00Z",
    sender: { name: "Sender Person", title: "Founder", company: "Nappr", email: "sender@nappr.example" },
    note: "A private note for the manager",
    sheet: {
      hotelId: "aliz",
      name,
      zoneLabel: "Midtown",
      capturedOn: "2026-12-12",
      rows: [],
      soldHours: SOLD,
      unsoldHours: UNSOLD,
      unsoldRanges: [],
      neighbours: [],
      facts: [],
      checked: [],
    },
  };
}

// The real share type must keep fitting what the preview reads.
const fits: PreviewShare = share();
void fits;

describe("preview text", () => {
  it("says the hours sold and unsold, and when they were read", () => {
    expect(hoursSentence(toPreview(share()))).toBe(
      "For sale by the day from 9am to 5pm. No site sells 6am to 9am and 5pm to midnight. Public listings read Dec 12.",
    );
    const all = toPreview({ sheet: { ...share().sheet, soldHours: rangeMask(6, 24), unsoldHours: 0 } });
    expect(hoursSentence(all)).toContain("Every hour from 6am to midnight is sold by the day on some site.");
    const none = toPreview({ sheet: { ...share().sheet, soldHours: 0, unsoldHours: rangeMask(6, 24) } });
    expect(hoursSentence(none)).toBe("No site lists hours for a day room here. Public listings read Dec 12.");
  });

  it("puts only the hotel and its hours in the tags, escaped, with an absolute image URL", () => {
    const tags = metaTags(toPreview(share('The "Q" <Hotel> & Spa')), "https://daybook.example/d/x/card.png");
    expect(tags).toContain("<title>The &quot;Q&quot; &lt;Hotel&gt; &amp; Spa: daytime hours</title>");
    expect(tags).toContain('<meta property="og:image" content="https://daybook.example/d/x/card.png" />');
    expect(tags).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(tags).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(tags).not.toMatch(/Sender Person|sender@|private note|Nappr/);
  });

  it("replaces the app's own title and description in its real index.html", () => {
    const html = withMeta(readFileSync("index.html", "utf8"), metaTags(toPreview(share()), "https://x.example/c.png"));
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html).toContain("<title>Aliz Hotel Times Square: daytime hours</title>");
    expect(html.match(/name="description"/g)).toHaveLength(1);
    expect(html).toContain('<div id="root"></div>');
    expect(withMeta("no head here", "<title>x</title>")).toBe("no head here");
  });

  it("wraps long names into two lines and cuts the rest", () => {
    expect(wrap("Aliz Hotel Times Square", 7, 1056, 2)).toEqual(["Aliz Hotel Times Square"]);
    const long = wrap("The Very Long Name Of A Hotel Near The Airport With Many Words In It", 7, 1056, 2);
    expect(long).toHaveLength(2);
    expect(long[1].endsWith("...")).toBe(true);
  });

  it("tags the card by a hash, never the token", async () => {
    const tag = await cardCacheTag(TOKEN);
    expect(tag).toMatch(/^sheet-card-[0-9a-f]{24}$/);
    expect(tag).not.toContain(TOKEN);
    expect(await cardCacheTag(TOKEN)).toBe(tag);
    expect(await cardCacheTag(`${TOKEN}x`)).not.toBe(tag);
  });
});

describe("card PNG", () => {
  it("is a valid 1200 x 630 RGB PNG whose strip shows the sold hours in blue", async () => {
    const png = await cardPng(toPreview(share()));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer, png.byteOffset);
    expect(String.fromCharCode(...png.subarray(12, 16))).toBe("IHDR");
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([CARD_W, CARD_H]);
    expect(view.getUint32(29)).toBe(crc32(png.subarray(12, 29)));
    expect(crc32(new TextEncoder().encode("IEND"))).toBe(0xae426082);

    // Inflate the image data and read a pixel in the middle of noon (sold) and of 8pm (not sold).
    const idatLength = view.getUint32(33);
    expect(String.fromCharCode(...png.subarray(37, 41))).toBe("IDAT");
    const raw = inflateSync(png.subarray(41, 41 + idatLength));
    expect(raw.length).toBe(CARD_H * (CARD_W * 3 + 1));
    const pixel = (x: number, y: number) => [...raw.subarray(y * (CARD_W * 3 + 1) + 1 + x * 3, y * (CARD_W * 3 + 1) + 4 + x * 3)];
    const hourX = (h: number) => Math.round(72 + (h - 6 + 0.5) * (1056 / 18));
    expect(pixel(hourX(12), 400)).toEqual([0x0d, 0x79, 0xb3]);
    expect(pixel(hourX(20), 400)).not.toEqual([0x0d, 0x79, 0xb3]);
    expect(pixel(5, 5)).toEqual([255, 255, 255]);
  });

  it("draws a name with accents and unknown characters without failing", () => {
    expect(drawCard(toPreview(share("Hôtel Élysée № 5 ✦"))).length).toBe(CARD_W * CARD_H * 3);
  });
});

describe("edge function", () => {
  const handler = async () => (await import("../day-sheet-preview")).default;
  const context = (token: string, page = new Response("<html><head><title>Daybook</title></head><body></body></html>", { headers: { "content-type": "text/html; charset=utf-8" } })) =>
    ({ params: { token }, next: vi.fn(async () => page) }) as never;

  it("serves the card for a live link, cached by tag", async () => {
    store.data.set(`sheets/${TOKEN}`, share());
    const res = (await (await handler())(new Request(`https://d.example/d/${TOKEN}/card.png`), context(TOKEN)))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("netlify-cache-tag")).toBe(await cardCacheTag(TOKEN));
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("adds the sheet's tags to the page, which is never cached", async () => {
    store.data.set(`sheets/${TOKEN}`, share());
    const res = (await (await handler())(new Request(`https://d.example/d/${TOKEN}`), context(TOKEN)))!;
    const html = await res.text();
    expect(html).toContain(`content="https://d.example/d/${TOKEN}/card.png"`);
    expect(html).toContain("<title>Aliz Hotel Times Square: daytime hours</title>");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("passes the page through untouched for an unknown or withdrawn link, and has no card for it", async () => {
    store.data.clear();
    const page = new Response("<html><head><title>Daybook</title></head></html>", { headers: { "content-type": "text/html" } });
    const res = (await (await handler())(new Request(`https://d.example/d/${TOKEN}`), context(TOKEN, page)))!;
    expect(res).toBe(page);
    const card = (await (await handler())(new Request(`https://d.example/d/${TOKEN}/card.png`), context(TOKEN)))!;
    expect(card.status).toBe(404);
    const bad = (await (await handler())(new Request("https://d.example/d/short/card.png"), context("short")))!;
    expect(bad.status).toBe(404);
  });
});
