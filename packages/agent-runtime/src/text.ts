/** Small text helpers the engine shares. Nothing here knows a language beyond digits, spaces and letters. */
import type { JsonValue, Locale, LocalizedText } from '@ameen/kernel';

const DIGIT_ZEROES = [0x0660, 0x06f0, 0x0966, 0xff10] as const;

/** Decimal digits of the Arabic-Indic, Persian, Devanagari and full-width forms as `0` to `9`. Every character stays one character. */
export function foldDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\uff10-\uff19]/g, (digit) => {
    const code = digit.charCodeAt(0);
    const zero = DIGIT_ZEROES.find((start) => code >= start && code <= start + 9) as number;
    return String(code - zero);
  });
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

/** Card numbers in a text, written in one run or in groups: each as it stands and as digits. */
export function cardNumbersIn(text: string): { readonly found: string; readonly digits: string }[] {
  const folded = foldDigits(text);
  const found: { found: string; digits: string }[] = [];
  for (const match of folded.matchAll(/\d(?:[ -]?\d){12,18}/g)) {
    const digits = match[0].replace(/\D/g, '');
    if (passesCardCheck(digits)) found.push({ found: text.slice(match.index, match.index + match[0].length), digits });
  }
  return found;
}
