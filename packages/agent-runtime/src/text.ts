/** Small text helpers the engine shares. Nothing here knows a language beyond digits, spaces and letters. */
import type { JsonValue, Locale, LocalizedText } from '@ameen/kernel';

const DECIMAL_DIGIT = /\p{Nd}/u;

/** The value of a decimal digit of any script: its place in the run of digits it stands in, which are always tens of `0` to `9`. */
function digitValue(code: number): number {
  let start = code;
  while (code - start < 100 && DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))) start -= 1;
  return (code - start) % 10;
}

/** Decimal digits of every script (`\p{Nd}`) as `0` to `9`. Other characters stay as they are. */
export function foldDigits(text: string): string {
  return text.replace(/[^\u0000-\u007f]/gu, (char) => (DECIMAL_DIGIT.test(char) ? String(digitValue(char.codePointAt(0) as number)) : char));
}

/** Lower case, compatibility forms folded, digits folded, spaces single. For comparing, never for showing. */
export function fold(text: string): string {
  return foldDigits(text.normalize('NFKC')).toLowerCase().replace(/\s+/g, ' ').trim();
}

/** The words of a text: runs of letters and digits, folded. */
export function wordsOf(text: string): string[] {
  return fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** `availableBalance` and `available_balance` as `available balance`. */
export function humanise(name: string): string {
  return name.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
}

/** The text for a locale: the locale itself, its language, the fallback, then whatever there is. */
export function localized(text: LocalizedText | undefined, locale: Locale, fallback: Locale = 'en'): string {
  if (!text) return '';
  const language = locale.split('-')[0] ?? locale;
  return text[locale] ?? text[language] ?? text[fallback] ?? text[fallback.split('-')[0] ?? fallback] ?? Object.values(text)[0] ?? '';
}

export function isRecord(value: unknown): value is Readonly<Record<string, JsonValue>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An object whose keys are all language tags and whose values are all texts, such as `{ "en": "…", "ar": "…" }`. */
export function isLocalizedText(value: unknown): value is LocalizedText {
  if (!isRecord(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([key, text]) => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(key) && typeof text === 'string');
}

export function cut(text: string, chars: number): string {
  return text.length <= chars ? text : text.slice(0, chars);
}

/** Whether 13 to 19 digits have the check digit of a payment card. */
export function passesCardCheck(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = digits.charCodeAt(digits.length - 1 - index) - 48;
    if (index % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

/** Digits that stand together, with their places in the text. */
export interface DigitRun {
  readonly digits: string;
  /** Where each digit begins in the text, and where it ends. */
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

/** What may stand between two groups of one number: spaces of every kind, line ends, comma, full stop, dashes of every kind, slashes, underscore, and dots and bars used as bullets. Not a colon and not a plus: those are a time and a sum. */
const BETWEEN = /[\s,.\p{Pd}\u2212/\\_\u00b7\u2022|]/u;
/** How many such characters at most. */
const MAX_BETWEEN = 3;

/** The digit a character is: a decimal digit of any script, or a compatibility form of one, such as a circled or a raised digit. */
function digitOf(char: string): string | undefined {
  if (char >= '0' && char <= '9') return char;
  if (char < '\u0080') return undefined;
  const plain = foldDigits(char.normalize('NFKC'));
  return /^\d$/.test(plain) ? plain : undefined;
}

/**
 * The runs of digits in a text: digits with at most three separating characters between one and
 * the next. A letter, any other sign, or a longer gap ends a run.
 */
export function digitRuns(text: string): DigitRun[] {
  const runs: DigitRun[] = [];
  let digits = '';
  let starts: number[] = [];
  let ends: number[] = [];
  let gap = 0;
  const close = (): void => {
    if (digits !== '') runs.push({ digits, starts, ends });
    digits = '';
    starts = [];
    ends = [];
  };
  let at = 0;
  for (const char of text) {
    const digit = digitOf(char);
    if (digit !== undefined) {
      digits += digit;
      starts.push(at);
      ends.push(at + char.length);
      gap = 0;
    } else if (digits !== '' && (!BETWEEN.test(char) || (gap += 1) > MAX_BETWEEN)) close();
    at += char.length;
  }
  close();
  return runs;
}

/** A place in a text where a card number stands, and its digits. */
export interface CardSpan {
  readonly start: number;
  readonly end: number;
  readonly digits: string;
}

const CARD_DIGITS = { min: 13, max: 19 };

/**
 * Every stretch of 13 to 19 digits of a run that has the check digit of a payment card and does
 * not begin with a zero, wherever in the run it stands: a card number is found with an amount
 * before it and an expiry date or a security code after it. A longer number of another kind of
 * which such a stretch is a part is found with it; see decision 0043 for what that costs.
 */
export function cardWindows(text: string): CardSpan[] {
  const found: CardSpan[] = [];
  for (const run of digitRuns(text)) {
    for (let from = 0; from + CARD_DIGITS.min <= run.digits.length; from += 1) {
      if (run.digits[from] === '0') continue;
      for (let size = CARD_DIGITS.min; size <= CARD_DIGITS.max && from + size <= run.digits.length; size += 1) {
        const digits = run.digits.slice(from, from + size);
        if (passesCardCheck(digits)) found.push({ start: run.starts[from] as number, end: run.ends[from + size - 1] as number, digits });
      }
    }
  }
  return found;
}
