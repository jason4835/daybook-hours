/**
 * Jared's rule: nothing commission-related is read or kept. Platform pages carry such fields anyway (Dayuse hotel
 * pages: `"dayCommission":14`, `"commissionable":false`, also backslash-escaped inside React flight payloads), so
 * every String response is scrubbed before it is cached or handed to a parser:
 * 1. any JSON member whose key contains "commission" (any case, any escape level) is removed, value and comma too,
 *    so the JSON around it stays valid;
 * 2. any remaining mention of the word (marketing copy such as "Earn 10% commission") is replaced by "[removed]".
 */

const KEY = /(\\*)"([^"\\]*commission[^"\\]*)\1"\s*:\s*/gi;
const WORD = /commission/gi;
export const SCRUBBED = "[removed]";

/** End index (exclusive) of the string that starts at `i`, quoted at escape level `level`. */
function skipString(text: string, i: number, level: number): number {
  const quote = `${"\\".repeat(level)}"`;
  let j = i + quote.length;
  if (level === 0) {
    while (j < text.length) {
      if (text[j] === "\\") j += 2;
      else if (text[j] === '"') return j + 1;
      else j++;
    }
    return text.length;
  }
  while (j < text.length) {
    const at = text.indexOf(quote, j);
    if (at < 0) return text.length;
    // A deeper-escaped quote (\\\" inside \") ends in the same characters: it is preceded by one more backslash.
    if (text[at - 1] !== "\\") return at + quote.length;
    j = at + quote.length;
  }
  return text.length;
}

/** End index (exclusive) of the JSON value that starts at `i`, or -1 when there is no recognisable value. */
function skipValue(text: string, i: number, level: number): number {
  const quote = `${"\\".repeat(level)}"`;
  if (text.startsWith(quote, i)) return skipString(text, i, level);
  const open = text[i];
  if (open === "{" || open === "[") {
    let depth = 0;
    let j = i;
    while (j < text.length) {
      if (text.startsWith(quote, j) && (level === 0 || text[j - 1] !== "\\")) {
        j = skipString(text, j, level);
        continue;
      }
      const ch = text[j];
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) return j + 1;
      }
      j++;
    }
    return -1;
  }
  const primitive = /^-?[\w.+-]+/.exec(text.slice(i, i + 64));
  return primitive ? i + primitive[0].length : -1;
}

/** Remove commission-keyed members, then any remaining mention of the word. Works on HTML, JSON and escaped JSON. */
export function scrubCommission(text: string): string {
  if (!/commission/i.test(text)) return text;
  let out = text;
  for (let guard = 0; guard < 10_000; guard++) {
    KEY.lastIndex = 0;
    const m = KEY.exec(out);
    if (!m) break;
    const level = m[1].length;
    const valueEnd = skipValue(out, m.index + m[0].length, level);
    if (valueEnd < 0) {
      // Not a JSON member after all: neutralise the key text and move on.
      out = out.slice(0, m.index) + out.slice(m.index, m.index + m[0].length).replace(WORD, SCRUBBED) + out.slice(m.index + m[0].length);
      continue;
    }
    let start = m.index;
    let end = valueEnd;
    const before = /,\s*$/.exec(out.slice(Math.max(0, start - 16), start));
    if (before) start -= before[0].length;
    else {
      const after = /^\s*,/.exec(out.slice(end, end + 16));
      if (after) end += after[0].length;
    }
    out = out.slice(0, start) + out.slice(end);
  }
  return out.replace(WORD, SCRUBBED);
}

/** The same for parsed JSON: commission keys deleted at any depth, strings scrubbed. */
export function scrubCommissionDeep<T>(value: T): T {
  if (typeof value === "string") return scrubCommission(value) as T;
  if (Array.isArray(value)) return value.map((v) => scrubCommissionDeep(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/commission/i.test(k)) continue;
      out[k] = scrubCommissionDeep(v);
    }
    return out as T;
  }
  return value;
}
