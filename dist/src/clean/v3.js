// The filter of one insight text or skill (AIP-E2). It only answers yes or no: a bad item is dropped, never rewritten. The
// server runs the same rules, without the names only this computer knows.
import { checkText, sentenceCount } from "./filter.js";
import { moneyHit } from "./money.js";
export const NO_V3_NAMES = { learned: [], blocklist: [], off: [] };
const MAX_SENTENCES = 3;
export function screenV3(text, names = NO_V3_NAMES) {
    const hits = checkText(text);
    if (hits.includes("injection"))
        return "injection_screen";
    if (hits.length > 0 || /\p{Cf}/u.test(text) || sentenceCount(text) > MAX_SENTENCES || moneyHit(text) || moneyHit(text.normalize("NFKC")))
        return "content_held";
    return nameHit(text, [...names.learned, ...names.off, ...names.blocklist]) ? "content_held" : null;
}
/** A name in any case, with any separator or none between its parts: quiet-lantern, Quiet_Lantern, QuietLantern. */
function nameHit(input, names) {
    const text = input.normalize("NFKC");
    return names.some((name) => {
        const parts = name.normalize("NFKC").replace(/([\p{Ll}\p{N}])(?=\p{Lu})/gu, "$1 ").match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
        if (parts.join("").length < 2)
            return false;
        return new RegExp(String.raw `(?<![\p{L}\p{N}])${parts.join(String.raw `[^\p{L}\p{N}]{0,3}`)}(?![\p{L}\p{N}])`, "iu").test(text);
    });
}
