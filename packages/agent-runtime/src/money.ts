/**
 * What stands beside a figure: nothing, the currency of the action, or another one. Which currency
 * is the action's own, and every word for it, is said by its pack. What is here only tells that a
 * word names some currency.
 */
import { arabicFold } from './grounding/arabic.js';
import { foldDigits } from './text.js';

/** The currency a pack counts in, as its data says it. */
export interface CurrencyDef {
  readonly code: string;
  /** Codes, signs and words for it, in every language of the pack. */
  readonly words: readonly string[];
  /** Another currency whose name holds one of the words. */
  readonly others: readonly string[];
}

/** The same, ready to be looked for. */
export interface OwnMoney {
  readonly code: string;
  readonly after: RegExp;
  readonly before: RegExp;
  readonly othersAfter?: RegExp;
  readonly othersBefore?: RegExp;
}

/** Codes of ISO 4217 in wide use, and words and signs for money, English and Arabic (as `arabicFold` spells them). Language data: it says that a word names a currency, and nothing about any of them. */
const MONEY = String.raw`(?:\p{Sc}|(?:aed|usd|eur|gbp|sar|qar|kwd|bhd|omr|egp|jod|inr|pkr|bdt|php|lkr|npr|cny|jpy|chf|cad|aud|nzd|sgd|hkd|try|zar|rub|krw|myr|idr|thb|sek|nok|dkk|pln|mad|lbp|iqd|dollars?|bucks?|euros?|pounds?|quid|dirhams?|riyals?|rials?|dinars?|rupees?|yen|yuan|francs?|cents?|(?:بال|ال)?(?:درهما?|دراهم|دولارا?|دولارات|ريالا?|ريالات|دينارا?|دنانير|يورو|جنيها?|جنيهات|روبيه|روبيات))(?![\p{L}\p{N}]))`;
/** Money right after a figure, or after one word that says whose: "USD", "US dollars", "US$". */
const MONEY_AFTER = new RegExp(String.raw`^\s{0,2}(?:[\p{L}.]{1,12}\s{1,2})?${MONEY}|^\s{0,2}\p{L}{1,3}\p{Sc}`, 'iu');
const MONEY_NEXT = new RegExp(String.raw`^\s{0,2}${MONEY}`, 'iu');
const MONEY_BEFORE = /(\p{Sc}|(?<![\p{L}\p{N}])\p{L}+)[\s:=]{0,3}$/u;
const MONEY_WORD = new RegExp(String.raw`^${MONEY}$`, 'iu');

/** Any of the words, the longest first, with whatever spaces stand in it. */
function anyOf(words: readonly string[]): string {
  const folded = [...new Set(words.map((word) => arabicFold(word.normalize('NFKC').trim())))].sort((a, b) => b.length - a.length);
  return `(?:${folded.map((word) => word.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&').replace(/\s+/g, String.raw`\s{1,2}`)).join('|')})`;
}
const afterOf = (words: readonly string[]): RegExp => new RegExp(String.raw`^\s{0,2}${anyOf(words)}(?![\p{L}\p{N}])\.?`, 'iu');
const beforeOf = (words: readonly string[]): RegExp => new RegExp(String.raw`(?<![\p{L}\p{N}])${anyOf(words)}\.?[\s:=]{0,3}$`, 'iu');

export function ownMoney({ code, words, others }: CurrencyDef): OwnMoney {
  const own = [code, ...words];
  return { code, after: afterOf(own), before: beforeOf(own), ...(others.length > 0 ? { othersAfter: afterOf(others), othersBefore: beforeOf(others) } : {}) };
}

/**
 * The currency beside a figure, from the text before and after it. `named` is what the hint that
 * found the figure looks for: a currency in it is the action's own.
 */
export function moneyBeside(textBefore: string, textAfter: string, own?: OwnMoney, named = ''): 'none' | 'own' | 'other' {
  const [before, after] = [arabicFold(textBefore), arabicFold(textAfter)];
  if (own?.othersAfter?.test(after) || own?.othersBefore?.test(before)) return 'other';
  const [ownAfter, ownBefore] = [own?.after.exec(after), own?.before.exec(before)];
  const word = MONEY_BEFORE.exec(ownBefore ? before.slice(0, ownBefore.index) : before)?.[1]?.toLowerCase() ?? '';
  if (MONEY_WORD.test(word) && !named.toLowerCase().includes(word)) return 'other';
  if (ownAfter ? MONEY_NEXT.test(after.slice(ownAfter[0].length)) : MONEY_AFTER.test(after)) return 'other';
  return ownAfter || ownBefore ? 'own' : 'none';
}

/** An answer without the action's own currency on one side of its figure: "AED 500" and "500 AED" as "500". Anything else stays as it is, and is then no number. */
export function withoutOwn(written: string, own: OwnMoney | undefined): string {
  const text = arabicFold(foldDigits(written.normalize('NFKC'))).trim();
  if (!own) return written;
  const figure = /^\d[\d.,٬٫]*/u.exec(text)?.[0];
  if (figure !== undefined) return own.after.exec(text.slice(figure.length))?.[0] === text.slice(figure.length) ? figure : written;
  const start = text.search(/\d/u);
  return start > 0 && own.before.exec(text.slice(0, start))?.index === 0 ? text.slice(start) : written;
}
