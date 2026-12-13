/**
 * Brand detection. Jared's relationship signal depends on who can sign: an independent's owner, a franchisee's
 * GM, or a big managed chain's regional office. The table covers the brands that appear in the NYC day-use market.
 */
import type { BrandInfo, BrandKind } from "../../shared/types";
import { foldText } from "./normalize";

interface BrandRule {
  /** Folded words as they appear in a hotel name. */
  pattern: string;
  name: string;
  parent: string;
  kind: Exclude<BrandKind, "independent" | "unknown">;
  /** Extra folded words to strip from the name when this brand matches (e.g. the parent name). */
  strip?: string[];
}

const r = (pattern: string, name: string, parent: string, kind: BrandRule["kind"], strip?: string[]): BrandRule => ({
  pattern,
  name,
  parent,
  kind,
  strip,
});

const RULES: BrandRule[] = [
  // Hilton
  r("hilton garden inn", "Hilton Garden Inn", "Hilton", "franchise"),
  r("hampton inn and suites", "Hampton Inn", "Hilton", "franchise"),
  r("hampton inn", "Hampton Inn", "Hilton", "franchise"),
  r("hampton", "Hampton Inn", "Hilton", "franchise", ["inn"]),
  r("doubletree", "DoubleTree", "Hilton", "franchise", ["suites"]),
  r("homewood suites", "Homewood Suites", "Hilton", "franchise"),
  r("home2 suites", "Home2 Suites", "Hilton", "franchise"),
  r("embassy suites", "Embassy Suites", "Hilton", "franchise"),
  r("tru by hilton", "Tru", "Hilton", "franchise"),
  r("tapestry collection", "Tapestry Collection", "Hilton", "soft_brand"),
  r("curio collection", "Curio Collection", "Hilton", "soft_brand"),
  r("canopy", "Canopy", "Hilton", "soft_brand"),
  r("motto", "Motto", "Hilton", "soft_brand"),
  r("conrad", "Conrad", "Hilton", "managed_chain"),
  r("waldorf astoria", "Waldorf Astoria", "Hilton", "managed_chain"),
  r("hilton", "Hilton", "Hilton", "managed_chain"),
  // Marriott
  r("courtyard", "Courtyard", "Marriott", "franchise", ["marriott"]),
  r("fairfield inn and suites", "Fairfield Inn", "Marriott", "franchise", ["marriott"]),
  r("fairfield inn", "Fairfield Inn", "Marriott", "franchise", ["marriott"]),
  r("residence inn", "Residence Inn", "Marriott", "franchise", ["marriott"]),
  r("springhill suites", "SpringHill Suites", "Marriott", "franchise", ["marriott"]),
  r("towneplace suites", "TownePlace Suites", "Marriott", "franchise", ["marriott"]),
  r("four points", "Four Points", "Marriott", "franchise", ["sheraton"]),
  r("aloft", "Aloft", "Marriott", "franchise", ["marriott"]),
  r("moxy", "Moxy", "Marriott", "franchise", ["marriott"]),
  r("ac hotel", "AC Hotels", "Marriott", "franchise", ["marriott"]),
  r("autograph collection", "Autograph Collection", "Marriott", "soft_brand"),
  r("tribute portfolio", "Tribute Portfolio", "Marriott", "soft_brand"),
  r("le meridien", "Le Méridien", "Marriott", "managed_chain"),
  r("renaissance", "Renaissance", "Marriott", "managed_chain"),
  r("sheraton", "Sheraton", "Marriott", "managed_chain"),
  r("westin", "Westin", "Marriott", "managed_chain"),
  r("jw marriott", "JW Marriott", "Marriott", "managed_chain"),
  r("ritz carlton", "Ritz-Carlton", "Marriott", "managed_chain"),
  r("marriott marquis", "Marriott", "Marriott", "managed_chain"),
  r("marriott", "Marriott", "Marriott", "managed_chain"),
  // IHG
  r("holiday inn express", "Holiday Inn Express", "IHG", "franchise", ["ihg"]),
  r("holiday inn", "Holiday Inn", "IHG", "franchise", ["ihg"]),
  r("crowne plaza", "Crowne Plaza", "IHG", "franchise", ["ihg"]),
  r("staybridge suites", "Staybridge Suites", "IHG", "franchise", ["ihg"]),
  r("candlewood suites", "Candlewood Suites", "IHG", "franchise", ["ihg"]),
  r("hotel indigo", "Hotel Indigo", "IHG", "franchise", ["ihg"]),
  r("even hotel", "EVEN Hotels", "IHG", "franchise", ["ihg"]),
  r("avid hotel", "avid", "IHG", "franchise", ["ihg"]),
  r("garner", "Garner", "IHG", "franchise", ["ihg"]),
  r("intercontinental", "InterContinental", "IHG", "managed_chain", ["ihg"]),
  r("kimpton", "Kimpton", "IHG", "managed_chain", ["ihg"]),
  // Hyatt
  r("hyatt place", "Hyatt Place", "Hyatt", "franchise"),
  r("hyatt house", "Hyatt House", "Hyatt", "franchise"),
  r("hyatt centric", "Hyatt Centric", "Hyatt", "franchise"),
  r("hyatt regency", "Hyatt Regency", "Hyatt", "managed_chain"),
  r("grand hyatt", "Grand Hyatt", "Hyatt", "managed_chain"),
  r("andaz", "Andaz", "Hyatt", "managed_chain"),
  r("unbound collection", "The Unbound Collection", "Hyatt", "soft_brand"),
  r("hyatt", "Hyatt", "Hyatt", "managed_chain"),
  // Wyndham
  r("wyndham garden", "Wyndham Garden", "Wyndham", "franchise"),
  r("tryp", "TRYP", "Wyndham", "franchise", ["wyndham"]),
  r("la quinta inn and suites", "La Quinta", "Wyndham", "franchise", ["wyndham"]),
  r("la quinta", "La Quinta", "Wyndham", "franchise", ["wyndham", "inn", "suites"]),
  r("days inn", "Days Inn", "Wyndham", "franchise", ["wyndham"]),
  r("super 8", "Super 8", "Wyndham", "franchise", ["wyndham"]),
  r("ramada", "Ramada", "Wyndham", "franchise", ["wyndham"]),
  r("wingate", "Wingate", "Wyndham", "franchise", ["wyndham"]),
  r("baymont", "Baymont", "Wyndham", "franchise", ["wyndham"]),
  r("microtel", "Microtel", "Wyndham", "franchise", ["wyndham"]),
  r("travelodge", "Travelodge", "Wyndham", "franchise", ["wyndham"]),
  r("howard johnson", "Howard Johnson", "Wyndham", "franchise", ["wyndham"]),
  r("wyndham", "Wyndham", "Wyndham", "franchise"),
  // Choice
  r("comfort inn", "Comfort Inn", "Choice", "franchise"),
  r("comfort suites", "Comfort Suites", "Choice", "franchise"),
  r("quality inn", "Quality Inn", "Choice", "franchise"),
  r("clarion", "Clarion", "Choice", "franchise"),
  r("sleep inn", "Sleep Inn", "Choice", "franchise"),
  r("econo lodge", "Econo Lodge", "Choice", "franchise"),
  r("rodeway inn", "Rodeway Inn", "Choice", "franchise"),
  r("cambria", "Cambria", "Choice", "franchise"),
  r("mainstay suites", "MainStay Suites", "Choice", "franchise"),
  r("ascend", "Ascend Collection", "Choice", "soft_brand"),
  // Best Western
  r("best western premier", "Best Western Premier", "Best Western", "franchise"),
  r("best western plus", "Best Western Plus", "Best Western", "franchise"),
  r("best western", "Best Western", "Best Western", "franchise"),
  r("aiden", "Aiden", "Best Western", "soft_brand", ["best", "western"]),
  r("surestay", "SureStay", "Best Western", "franchise"),
  // Others
  r("country inn and suites", "Country Inn & Suites", "Radisson", "franchise", ["radisson"]),
  r("radisson", "Radisson", "Radisson", "franchise"),
  r("sonesta select", "Sonesta Select", "Sonesta", "franchise"),
  r("sonesta", "Sonesta", "Sonesta", "managed_chain"),
  r("m social", "M Social", "Millennium", "managed_chain"),
  r("millennium", "Millennium", "Millennium", "managed_chain"),
  r("red roof", "Red Roof", "Red Roof", "franchise", ["plus", "inn"]),
  r("knights inn", "Knights Inn", "Sonesta", "franchise"),
  r("motel 6", "Motel 6", "G6", "franchise"),
  r("novotel", "Novotel", "Accor", "franchise"),
  r("sofitel", "Sofitel", "Accor", "managed_chain"),
  r("ibis", "ibis", "Accor", "franchise"),
];


/** Chain strings platforms use for "no chain". */
const NO_CHAIN = new Set(["", "other", "autre", "independent", "none"]);

export interface BrandMatch {
  brand: BrandInfo;
  /** Folded words to remove from a name to get its distinctive core. */
  stripTokens: string[];
}

/**
 * The brand is the earliest brand phrase in the name, the longest one at that position: "TRYP By Wyndham" is TRYP,
 * "Hilton Garden Inn" is Hilton Garden Inn, "The Bernic Hotel, Tapestry Collection By Hilton" is Tapestry.
 */
function findRule(folded: string): BrandRule | undefined {
  const padded = ` ${folded} `;
  let best: { rule: BrandRule; at: number } | undefined;
  for (const rule of RULES) {
    const at = padded.indexOf(` ${rule.pattern} `);
    if (at < 0) continue;
    if (!best || at < best.at || (at === best.at && rule.pattern.length > best.rule.pattern.length)) best = { rule, at };
  }
  return best?.rule;
}

function ruleMatch(rule: BrandRule): BrandMatch {
  return {
    brand: { name: rule.name, parent: rule.parent, kind: rule.kind },
    stripTokens: [...rule.pattern.split(" "), ...(rule.strip ?? [])],
  };
}

/**
 * Brand from the hotel name first; when the name carries no brand, from the raw chain / brand / group strings a
 * platform gives (Dayuse sends chain "TAPESTRY COLLECTION" for "The Bernic Hotel"). No brand anywhere means
 * independent; a chain string we do not recognise means unknown.
 */
export function detectBrand(name: string, hints: { brand?: string; chain?: string; group?: string }[] = []): BrandMatch {
  const fromName = findRule(foldText(name));
  if (fromName) return ruleMatch(fromName);
  for (const hint of hints) {
    for (const raw of [hint.brand, hint.chain]) {
      const folded = foldText(raw ?? "");
      if (NO_CHAIN.has(folded)) continue;
      const rule = findRule(folded);
      if (rule) return ruleMatch(rule);
    }
  }
  const named = hints.map((h) => h.chain ?? h.brand ?? "").find((c) => !NO_CHAIN.has(foldText(c)));
  if (named) {
    const group = hints.map((h) => h.group ?? "").find((g) => !NO_CHAIN.has(foldText(g)));
    return { brand: { name: titleCase(named), parent: group ? titleCase(group) : undefined, kind: "unknown" }, stripTokens: [] };
  }
  return { brand: { kind: "independent" }, stripTokens: [] };
}

/** True when the name or a platform category marks the property as a motel. */
export function isMotel(name: string, categories: string[] = []): boolean {
  return [name, ...categories].some((text) => /\bmotel\b/.test(foldText(text)));
}

function titleCase(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\b([a-z])/g, (c) => c.toUpperCase());
}
