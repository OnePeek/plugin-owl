// Money amounts (contract `InsightItem`, AIP-E2): the same pattern as the server's (backend leak_screen.py `_MONEY`), tested
// with the same examples. A currency sign, code or word beside a number, or a number word before a currency word. `RS256` is
// not rupees and a "dollar sign" is not money. Every repeat is bounded.
import { FORMAT_CHARS } from "./filter.js";

const GAP = String.raw`[ \t\r\n  -  -]{0,3}`;
const SIGN = String.raw`[$¢£¥₠-₿]`;
const CODE = "(?:usd|eur|gbp|inr|jpy|cny|aud|cad|chf|sgd|aed)";
const CURRENCY = String.raw`(?:(?:us|u\.s\.)[ -])?(?:dollars?|euros?|pounds?|rupees?|yen|cents?|paise)(?! signs?\b)`;
const SCALE = "(?:k|m|mn|bn|thousand|million|billion|lakhs?|crores?)?";
const NUMBER_WORD = "(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|lakhs?|crores?)";
const MONEY = new RegExp(
  [
    String.raw`${SIGN}${GAP}[0-9]`,
    String.raw`[0-9]${GAP}${SCALE}${GAP}${SIGN}`,
    String.raw`\b${CODE}[.:=]?${GAP}[0-9]`,
    String.raw`(?<![\w.-])(?!rs(?:256|384|512)\b)rs\.?${GAP}[0-9]`,
    String.raw`[0-9]${GAP}${SCALE}${GAP}(?:${CODE}|${CURRENCY}|lakhs?|crores?|lpa)\b`,
    String.raw`\b${NUMBER_WORD}(?: of)?${GAP}${CURRENCY}\b`,
  ].join("|"),
  "i",
);

export function moneyHit(text: string): boolean {
  return MONEY.test(text.replace(FORMAT_CHARS, ""));
}
