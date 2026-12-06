// The filter of one insight text or skill (AIP-E2). It only answers yes or no: a bad item is dropped, never rewritten. The
// server runs the same rules, without the names only this computer knows.
import { checkText, sentenceCount, type Names } from "./filter.js";
import { moneyHit } from "./money.js";
import { properHit } from "./proper.js";

export type Answer = "content_held" | "injection_screen";

export interface V3Names extends Names {
  /** Names of projects the person left out. */
  off: string[];
}
export const NO_V3_NAMES: V3Names = { learned: [], blocklist: [], off: [] };
const MAX_SENTENCES = 3;

/** What the whole answer adds to the screen of one of its texts (LLD 4e "Private names"); device only, never stored. */
export interface Whole {
  /** The private names Claude declared with this answer. */
  declared: readonly string[];
  /** The answer's screened skills, when the text is an item: the unknown capitalised name rule then runs. A skill is read without it. */
  skills?: readonly string[];
}

export function screenV3(text: string, names: V3Names = NO_V3_NAMES, whole?: Whole): Answer | null {
  const hits = checkText(text);
  if (hits.includes("injection")) return "injection_screen";
  if (hits.length > 0 || /\p{Cf}/u.test(text) || sentenceCount(text) > MAX_SENTENCES || moneyHit(text) || moneyHit(text.normalize("NFKC"))) return "content_held";
  if (nameHit(text, [...names.learned, ...names.off, ...names.blocklist, ...(whole?.declared ?? [])])) return "content_held";
  return whole?.skills !== undefined && properHit(text, whole.skills) ? "content_held" : null;
}

/** One answer's items and skills through the whole screen: the skills first, so only a skill that passed can vouch for a name in a text. */
export function screenWhole<I extends { text: string }>(items: readonly I[], skills: readonly string[], declared: readonly string[], names: V3Names = NO_V3_NAMES): { items: I[]; skills: string[] } {
  const kept = skills.filter((s) => screenV3(s, names, { declared }) === null);
  return { items: items.filter((i) => screenV3(i.text, names, { declared, skills: kept }) === null), skills: kept };
}

/** A name in any case, with any separator or none between its parts: quiet-lantern, Quiet_Lantern, QuietLantern. */
function nameHit(input: string, names: string[]): boolean {
  const text = input.normalize("NFKC");
  return names.some((name) => {
    const parts = name.normalize("NFKC").replace(/([\p{Ll}\p{N}])(?=\p{Lu})/gu, "$1 ").match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
    if (parts.join("").length < 2) return false;
    return new RegExp(String.raw`(?<![\p{L}\p{N}])${parts.join(String.raw`[^\p{L}\p{N}]{0,3}`)}(?![\p{L}\p{N}])`, "iu").test(text);
  });
}
