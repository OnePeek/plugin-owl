// Money amounts (contract `InsightItem`, AIP-E2): the same pattern as the server's (backend leak_screen.py `_MONEY`), tested
// with the same examples. A number, in digits or words, beside a currency sign, code or word, on either side. `RS256` is not
// rupees, and a "dollar sign", "3 CAD files" and "one pound key" are not money. A use that could be either is held. Every
// repeat is bounded.
import { FORMAT_CHARS } from "./filter.js";

const GAP = String.raw`[ \t\r\n  -  -]{0,3}`;
const SIGN = String.raw`[$¢£¥₠-₿]`;
// A thing followed by one of these is a price again ("one pound key deposit").
const NO_PRICE = String.raw`(?![ -]{1,3}(?:money|deposits?|fees?|costs?|prices?|charges?|bills?|bonus(?:es)?|budgets?|payments?|refunds?|discounts?|licen[cs]es?|worth)\b)`;
const CODE_ONLY = String.raw`(?:usd|eur|gbp|inr|jpy|cny|aud|cad|chf|sgd|aed)`;
const CODE = String.raw`(?:(?!cad[ -](?:files|drawings|models)\b${NO_PRICE}|sgd[ -](?:steps|epochs|iterations)\b${NO_PRICE}|usd[ -](?:files|scenes)\b${NO_PRICE})${CODE_ONLY})`;
const CURRENCY_ONLY = String.raw`(?:(?:us|u\.s\.)[ -])?(?:dollars?|euros?|pounds?|rupees?|yen|cents?|paise)`;
const CURRENCY = String.raw`${CURRENCY_ONLY}(?! signs?\b| symbols?\b${NO_PRICE})`;
const SCALE = String.raw`(?:k|m|mn|bn|thousand|million|billion|lakhs?|crores?)?`;
const NUMBER_WORD = String.raw`(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|tens|dozens?|hundreds?|thousands?|millions?|billions?|trillions?|lakhs?|crores?)`;
// One or two things, not the end of a bigger number ("21 pound keys", "twenty-one pound keys" are held).
const NOT_FEW = String.raw`(?!(?<![0-9.,])(?<!ty[ -])(?<!red[ -])(?<!and[ -])(?<!ion[ -])(?:(?:one|1)[ -](?:pound key|cad (?:file|drawing|model)|aud claim)|(?:two|2)[ -](?:pound keys|aud claims))\b${NO_PRICE})`;
const MONEY = new RegExp(
  [
    String.raw`${SIGN}${GAP}(?:[0-9]|${NUMBER_WORD}\b)`,
    String.raw`[0-9]${GAP}${SCALE}${GAP}${SIGN}`,
    String.raw`\b${CODE_ONLY}[.:=]?${GAP}[0-9]`,
    String.raw`\b${CODE_ONLY}[:=]?${GAP}${NUMBER_WORD}\b`,
    String.raw`(?<![\w.-])(?!rs(?:256|384|512)\b)rs\.?${GAP}(?:[0-9]|${NUMBER_WORD}\b)`,
    String.raw`\b${CURRENCY_ONLY}[:=]?${GAP}(?:[0-9]|${NUMBER_WORD}\b)`,
    String.raw`${NOT_FEW}[0-9]${GAP}${SCALE}${GAP}(?:${CODE}|${CURRENCY}|lakhs?|crores?|lpa)\b`,
    String.raw`\b${NOT_FEW}${NUMBER_WORD}(?: of)?${GAP}(?:${CODE}|${CURRENCY}|lakhs?|crores?|lpa)\b`,
  ].join("|"),
  "i",
);

export function moneyHit(text: string): boolean {
  return MONEY.test(text.replace(FORMAT_CHARS, ""));
}
