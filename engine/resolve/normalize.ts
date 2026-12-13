/**
 * Name normalization. Turns "The Draper New York, Tapestry Collection by Hilton" into "draper" plus a
 * separately detected brand, so that names from different platforms compare on what actually identifies the hotel.
 */

/** Lowercase, strip accents, turn every non-alphanumeric run into one space. "Le Méridien" -> "le meridien". */
export function foldText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Phrases that only say who the brand belongs to. They are removed from the name; the brand itself is detected
 * separately (brands.ts). Longest first so "tapestry collection by hilton" wins over "by hilton".
 */
const BRAND_PHRASES = [
  "tapestry collection by hilton",
  "curio collection by hilton",
  "autograph collection",
  "tribute portfolio",
  "a tribute portfolio hotel",
  "the unbound collection by hyatt",
  "an ihg hotel",
  "by ihg",
  "by marriott",
  "by hilton",
  "by hyatt",
  "by wyndham",
  "by best western",
  "by radisson",
  "by choice hotels",
  "by sonesta",
  "by accor",
  "a marriott hotel",
].sort((a, b) => b.length - a.length);

/** Filler phrases (multi-word first). "new york city" must go before "new york". */
const FILLER_PHRASES = ["new york city", "new york", "nyc", "ny"];

/** Single filler tokens, dropped unless they are the only token left. */
const FILLER_TOKENS = new Set(["hotel", "the", "by", "an", "a", "at", "manhattan", "city"]);

function removePhrase(text: string, phrase: string): string {
  return ` ${text} `.replace(new RegExp(` ${phrase} `, "g"), " ").trim().replace(/\s+/g, " ");
}

/**
 * Comparison key for a hotel name: lowercase, accent-free, no punctuation, no filler words, no "by <parent>"
 * brand phrases. Falls back to the folded name when everything would be removed ("The Hotel" stays "the hotel").
 */
export function normalizeName(name: string): string {
  const folded = foldText(name);
  let text = folded;
  for (const phrase of BRAND_PHRASES) text = removePhrase(text, phrase);
  for (const phrase of FILLER_PHRASES) {
    const next = removePhrase(text, phrase);
    if (next) text = next;
  }
  const tokens = text.split(" ").filter(Boolean);
  const kept = tokens.filter((t) => !FILLER_TOKENS.has(t));
  if (kept.length > 0) return kept.join(" ");
  return tokens.length > 0 ? tokens.join(" ") : folded;
}

/** URL-safe slug. */
export function slugify(text: string): string {
  return foldText(text).replace(/\s+/g, "-").slice(0, 80).replace(/-+$/g, "");
}

/** Small stable non-cryptographic hash (FNV-1a, base 36). Used for ids that must not depend on array order. */
export function stableHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** The leading street number of an address ("49-53 Ann St" -> "49"), if any. */
export function streetNumber(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const m = address.trim().match(/^(\d+)[a-z]?\b/i);
  return m ? m[1] : undefined;
}
