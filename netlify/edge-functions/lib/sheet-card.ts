/**
 * The link preview of a shared day sheet: the meta tags a chat or mail app reads when /d/<token> is pasted, and the
 * 1200 x 630 PNG it shows. Both are made from what the public page itself shows (the hotel's name, the date its
 * listings were read, the hours sold by the day and the hours no site sells), never the sender, the note or replies.
 *
 * Runs at the edge (Deno) and in the tests (Node), so it imports nothing: no relative module (Deno needs extensions
 * the rest of the code base does not use) and no package. The PNG is drawn pixel by pixel with a small bitmap font
 * and compressed with the platform's own CompressionStream.
 */

/** The fields of a `DaySheetShare` (shared/types.ts) the preview reads; tests check the real type still fits. */
export interface PreviewShare {
  sheet: { name: string; capturedOn: string; soldHours: number; unsoldHours: number };
}

export interface Preview {
  name: string;
  /** "Dec 12" */
  readOn: string;
  sold: number;
  unsold: number;
}

/** The hours the product shows, 6am to midnight (DAY_START_HOUR, DAY_END_HOUR in shared/constants.ts). */
const DAY_START = 6;
const DAY_END = 24;
const DAY_MASK = ((1 << DAY_END) - 1) & ~((1 << DAY_START) - 1);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function toPreview(share: PreviewShare): Preview {
  const [, , month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(share.sheet.capturedOn) ?? [];
  return {
    name: share.sheet.name.trim(),
    readOn: month ? `${MONTHS[Number(month) - 1]} ${Number(day)}` : share.sheet.capturedOn,
    sold: share.sheet.soldHours & DAY_MASK,
    unsold: share.sheet.unsoldHours & DAY_MASK,
  };
}

/** 6 -> "6am", 12 -> "noon", 24 -> "midnight" (shared/hours.ts formatHour). */
export function hourName(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return "midnight";
  if (h === 12) return "noon";
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

/** Runs of consecutive hours in a mask, as [from, to). */
export function ranges(mask: number): [number, number][] {
  const out: [number, number][] = [];
  let open: number | null = null;
  for (let h = 0; h <= 24; h++) {
    const on = h < 24 && (mask & (1 << h)) !== 0;
    if (on && open === null) open = h;
    if (!on && open !== null) {
      out.push([open, h]);
      open = null;
    }
  }
  return out;
}

const spans = (mask: number) => {
  const parts = ranges(mask).map(([a, b]) => `${hourName(a)} to ${hourName(b)}`);
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
};

/** "For sale by the day from 9am to 5pm. No site sells 6am to 9am and 5pm to midnight. Public listings read Dec 12." */
export function hoursSentence(p: Preview): string {
  const sold = p.sold ? `For sale by the day from ${spans(p.sold)}.` : "No site lists hours for a day room here.";
  const unsold = p.unsold === 0 ? " Every hour from 6am to midnight is sold by the day on some site." : p.sold ? ` No site sells ${spans(p.unsold)}.` : "";
  return `${sold}${unsold} Public listings read ${p.readOn}.`;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The tags for the page head. `imageUrl` is absolute, as the Open Graph protocol requires. */
export function metaTags(p: Preview, imageUrl: string): string {
  const title = `${p.name}: daytime hours`;
  const description = hoursSentence(p);
  const alt = `A strip of the day from 6am to midnight: the hours ${p.name} is for sale by the day, and the hours no site sells.`;
  const tags: [string, string, string][] = [
    ["name", "description", description],
    ["name", "robots", "noindex, nofollow"],
    ["property", "og:type", "website"],
    ["property", "og:title", title],
    ["property", "og:description", description],
    ["property", "og:image", imageUrl],
    ["property", "og:image:type", "image/png"],
    ["property", "og:image:width", String(CARD_W)],
    ["property", "og:image:height", String(CARD_H)],
    ["property", "og:image:alt", alt],
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:title", title],
    ["name", "twitter:description", description],
    ["name", "twitter:image", imageUrl],
  ];
  return [`<title>${escapeHtml(title)}</title>`, ...tags.map(([attr, key, value]) => `<meta ${attr}="${key}" content="${escapeHtml(value)}" />`)].join("\n    ");
}

/** The app's page with its own title and description swapped for the sheet's. Unchanged if it has no head. */
export function withMeta(html: string, tags: string): string {
  if (!/<\/head>/i.test(html)) return html;
  return html
    .replace(/<title>[\s\S]*?<\/title>\s*/i, "")
    .replace(/<meta\s+name="description"[^>]*>\s*/i, "")
    .replace(/<\/head>/i, `    ${tags}\n  </head>`);
}

/** Cache tag of a sheet's card. Hashed, so a response header never carries the token itself; revoking purges it. */
export async function cardCacheTag(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`daybook:sheet-card:${token}`));
  return `sheet-card-${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24)}`;
}

// ---------------------------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------------------------

export const CARD_W = 1200;
export const CARD_H = 630;
const MARGIN = 72;
type Rgb = [number, number, number];
const WHITE: Rgb = [255, 255, 255];
const INK: Rgb = [0x0c, 0x1a, 0x2b];
const MUTED: Rgb = [0x5a, 0x6b, 0x7f];
const SKY: Rgb = [0x0d, 0x79, 0xb3];
const HATCH: Rgb = [0xcb, 0xd6, 0xe2];
const PAPER: Rgb = [0xf6, 0xf9, 0xfc];

/** 5 x 7 capitals, digits and the punctuation hotel names use. Anything else is drawn as a space. */
const FONT: Record<string, string> = {
  A: ".###.#...##...#######...##...##...#", B: "####.#...##...#####.#...##...#####.", C: ".###.#...##....#....#....#...#.###.",
  D: "####.#...##...##...##...##...#####.", E: "######....#....####.#....#....#####", F: "######....#....####.#....#....#....",
  G: ".###.#...##....#.####...##...#.####", H: "#...##...##...#######...##...##...#", I: ".###...#....#....#....#....#...###.",
  J: "..###...#....#....#....#.#..#..##..", K: "#...##..#.#.#..##...#.#..#..#.#...#", L: "#....#....#....#....#....#....#####",
  M: "#...###.###.#.##.#.##...##...##...#", N: "#...##...###..##.#.##..###...##...#", O: ".###.#...##...##...##...##...#.###.",
  P: "####.#...##...#####.#....#....#....", Q: ".###.#...##...##...##.#.##..#..##.#", R: "####.#...##...#####.#.#..#..#.#...#",
  S: ".#####....#.....###.....#....#####.", T: "#####..#....#....#....#....#....#..", U: "#...##...##...##...##...##...#.###.",
  V: "#...##...##...##...##...#.#.#...#..", W: "#...##...##...##.#.##.#.##.#.#.#.#.", X: "#...##...#.#.#...#...#.#.#...##...#",
  Y: "#...##...#.#.#...#....#....#....#..", Z: "#####....#...#...#...#...#....#####",
  "0": ".###.#...##..###.#.###..##...#.###.", "1": "..#...##....#....#....#....#...###.", "2": ".###.#...#....#...#...#...#...#####",
  "3": "#####...#...#.....#.....##...#.###.", "4": "...#...##..#.#.#..#.#####...#....#.", "5": "######....####.....#....##...#.###.",
  "6": "..##..#...#....####.#...##...#.###.", "7": "#####....#...#...#...#....#....#...", "8": ".###.#...##...#.###.#...##...#.###.",
  "9": ".###.#...##...#.####....#...#..##..", ".": "..........................##...##..", ",": ".....................##....#...#...",
  "-": "...............#####...............", "'": "..#....#...#.......................", "&": ".##..#..#.#.#...#...#.#.##..#..##.#",
  ":": "......##...##........##...##.......", "/": "....#...#....#...#...#....#...#....", "(": "...#...#...#....#....#.....#.....#.",
  ")": ".#.....#.....#....#....#...#...#...",
};

/** Upper case, accents dropped ("Hôtel" -> "HOTEL"), so every letter has a glyph. */
export function cardText(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[‘’]/g, "'").replace(/[–—]/g, "-").toUpperCase();
}

class Canvas {
  readonly px = new Uint8Array(CARD_W * CARD_H * 3);
  constructor(bg: Rgb) {
    this.rect(0, 0, CARD_W, CARD_H, bg);
  }
  rect(x: number, y: number, w: number, h: number, c: Rgb, pattern?: (x: number, y: number) => boolean): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(CARD_W, Math.round(x + w));
    const y1 = Math.min(CARD_H, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        if (pattern && !pattern(xx, yy)) continue;
        const i = (yy * CARD_W + xx) * 3;
        this.px[i] = c[0];
        this.px[i + 1] = c[1];
        this.px[i + 2] = c[2];
      }
    }
  }
  /** Draws text at a scale (one font pixel is `scale` pixels square). Returns the width drawn. */
  text(x: number, y: number, text: string, scale: number, c: Rgb): number {
    let cx = x;
    for (const ch of cardText(text)) {
      const glyph = FONT[ch];
      if (glyph) for (let i = 0; i < 35; i++) if (glyph[i] === "#") this.rect(cx + (i % 5) * scale, y + Math.floor(i / 5) * scale, scale, scale, c);
      cx += 6 * scale;
    }
    return cx - x - scale;
  }
}

/** Width of `text` at `scale`. */
const textWidth = (text: string, scale: number) => Math.max(0, cardText(text).length * 6 * scale - scale);

/** Words into at most `lines` lines of `width` pixels; the last line ends in "..." when the text does not fit. */
export function wrap(text: string, scale: number, width: number, lines: number): string[] {
  const out: string[] = [];
  let line = "";
  const words = text.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (textWidth(next, scale) <= width) {
      line = next;
      continue;
    }
    if (out.length === lines - 1) {
      let cut = line || words[i];
      while (cut && textWidth(`${cut}...`, scale) > width) cut = cut.slice(0, -1);
      out.push(`${cut.trimEnd()}...`);
      return out;
    }
    if (line) out.push(line);
    line = words[i];
  }
  if (line) out.push(line);
  return out;
}

const AXIS = [6, 9, 12, 15, 18, 21, 24];
const axisLabel = (h: number) => (h === 12 ? "NOON" : h === 24 ? "12AM" : h < 12 ? `${h}AM` : `${h - 12}PM`);

/** The card's pixels, RGB. Exported for the tests, which read colours back from it. */
export function drawCard(p: Preview): Uint8Array {
  const c = new Canvas(WHITE);
  const width = CARD_W - 2 * MARGIN;
  c.text(MARGIN, MARGIN, `Daytime hours, public listings of ${p.readOn}`, 3, MUTED);

  // The name in up to two lines, a size smaller when it does not fit in two at the larger one.
  const scale = wrap(p.name, 7, width, 2).some((l) => l.endsWith("...")) ? 6 : 7;
  wrap(p.name, scale, width, 2).forEach((line, i) => c.text(MARGIN, 120 + i * (7 * scale + 18), line, scale, INK));

  // The strip: one column per hour from 6am to midnight. Sold hours solid, hours no site sells hatched.
  const top = 340;
  const height = 120;
  const hourW = width / (DAY_END - DAY_START);
  const x = (h: number) => MARGIN + (h - DAY_START) * hourW;
  c.rect(MARGIN, top, width, height, PAPER);
  for (const [a, b] of ranges(p.unsold)) c.rect(x(a), top, x(b) - x(a), height, HATCH, (xx, yy) => (xx + yy) % 14 < 3);
  for (const [a, b] of ranges(p.sold)) c.rect(x(a), top, x(b) - x(a), height, SKY);
  // A white rule between hours, so each hour reads as one cell.
  for (let h = DAY_START + 1; h < DAY_END; h++) c.rect(x(h) - 1, top, 2, height, WHITE);
  for (const h of AXIS) {
    const label = axisLabel(h);
    const w = textWidth(label, 3);
    const left = Math.min(Math.max(x(h) - w / 2, MARGIN), CARD_W - MARGIN - w);
    c.text(left, top + height + 16, label, 3, MUTED);
  }

  // Legend.
  const legend = (y: number, swatch: (x: number, y: number) => void, label: string) => {
    swatch(MARGIN, y);
    c.text(MARGIN + 40, y + 2, label, 3, INK);
  };
  legend(530, (lx, ly) => c.rect(lx, ly, 26, 26, SKY), "For sale by the day on at least one site");
  legend(572, (lx, ly) => {
    c.rect(lx, ly, 26, 26, PAPER);
    c.rect(lx, ly, 26, 26, HATCH, (xx, yy) => (xx + yy) % 14 < 3);
  }, "No site sells these hours by the day");
  return c.px;
}

// ---------------------------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** zlib-wrapped deflate, which is what PNG's IDAT holds and what CompressionStream("deflate") writes. */
async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** An 8-bit RGB PNG of `px` (width x height x 3), every row unfiltered. */
export async function encodePng(px: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  const raw = new Uint8Array(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) raw.set(px.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function cardPng(p: Preview): Promise<Uint8Array> {
  return encodePng(drawCard(p), CARD_W, CARD_H);
}
