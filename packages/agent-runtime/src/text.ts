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

/** Several texts in one sentence, with the comma of the language. */
export const listed = (texts: readonly string[], locale: Locale): string => texts.join(/^(?:ar|fa|ur)\b/.test(locale) ? '، ' : ', ');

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

const isSpace = (char: string | undefined): boolean => char === undefined || /\s/u.test(char);
const isLetterOrDigit = (char: string): boolean => /[\p{L}\p{N}]/u.test(char);
/** Where the digit stands that is nearest to a place on one side of it, with at most three characters that are neither letters nor digits between them. */
function digitNear(text: string, at: number, step: 1 | -1): number | undefined {
  for (let [place, gap] = [step === 1 ? at : at - 1, 0]; place >= 0 && place < text.length && gap <= 3; place += step, gap += 1) {
    const char = text[place] as string;
    if (/\p{N}/u.test(char)) return place;
    if (isLetterOrDigit(char)) return undefined;
  }
  return undefined;
}

const SENTENCE_END = new Set('.!?\u061f\u06d4\u2026');

/**
 * The start of a text, no longer than so many characters, that ends where nothing is cut in two: no run of characters
 * without a space in it (a word, a thing of the form of a secret, the two halves of one character), and no number
 * written in groups, which is digits with at most three other signs between one and the next, as the guard on card
 * numbers reads them. What is shown of a long text is then read by the guards as a whole, and is no half of a thing
 * they would have held back. It can be empty: one run that is longer than the room is not shown in part.
 *
 * Where that start holds the end of a sentence or of a line, it ends at the last of them: a value of several words
 * (`5 January 2026`) is then not cut in two. Signs of Latin and of Arabic writing end a sentence, with white space behind
 * them; between two groups of one number they end none.
 */
export function wholeStart(text: string, most: number): string {
  if (text.length <= most) return text;
  let end = Math.max(0, most);
  for (let before = -1; end > 0 && end !== before;) {
    before = end;
    while (end > 0 && !isSpace(text[end - 1]) && !isSpace(text[end])) end -= 1;
    // Between two groups of one number: back to where that number begins.
    for (let digit = digitNear(text, end, -1); digit !== undefined && digitNear(text, end, 1) !== undefined; digit = digitNear(text, end, -1)) end = digit;
  }
  for (let at = end; at > 0; at -= 1) {
    const ends = text[at] === '\n' || (SENTENCE_END.has(text[at - 1] as string) && isSpace(text[at]));
    if (ends && !(digitNear(text, at, -1) !== undefined && digitNear(text, at, 1) !== undefined)) return text.slice(0, at);
  }
  return text.slice(0, end);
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

/**
 * What may stand between two groups of one number: spaces of every kind, line ends, comma, full stop, dashes of every kind, slashes, underscore, and dots and bars used as bullets;
 * and as Arabic is typed: its comma, its signs for thousands and for decimals, and the line that stretches a word, which is typed for a dash. Not a colon and not a plus: those are a time and a sum.
 */
const BETWEEN = /[\s,.\p{Pd}\u2212/\\_\u00b7\u2022|\u060c\u066b\u066c\u0640]/u;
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
 * the next. A letter, any other sign, a longer gap, or a place in `skip` ends a run.
 */
export function digitRuns(text: string, skip: readonly { readonly start: number; readonly end: number }[] = []): DigitRun[] {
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
    const here = at;
    const digit = skip.some(({ start, end }) => here >= start && here < end) ? undefined : digitOf(char);
    if (digit === undefined && digits !== '' && skip.some(({ start }) => here === start)) close();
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

/** A place in a text. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

const ID_START = /(?<![\p{L}\p{N}])[A-Za-z]{2}\d{2}(?=[ A-Za-z0-9])/gu;
/** How long an account identifier of each country in the register of ISO 13616 is, all characters counted. */
export const ACCOUNT_ID_LENGTHS: ReadonlyMap<string, number> = new Map([
  'AL28 AD24 AT20 AZ28 BH22 BY28 BE16 BA20 BR29 BG22 BI27 CR22 HR21 CY28 CZ24 DK18 DJ27 DO28 EG29 SV28 EE20 FK18 FO18 FI18 FR27 GE22 DE22 GI23 GR27 GL18',
  'GT28 HN28 HU28 IS26 IQ23 IE22 IL23 IT27 JO30 KZ20 XK20 KW30 LV21 LB28 LY25 LI21 LT20 LU20 MT31 MR27 MU30 MD24 MC27 MN20 ME22 NL18 NI28 MK19 NO15 OM23',
  'PK24 PS29 PL28 PT25 QA29 RO24 RU33 LC32 SM27 ST25 SA24 RS22 SC31 SK24 SI19 SO23 ES24 SD18 SE24 CH21 TL23 TN24 TR26 UA29 AE23 GB22 VA22 VG24 YE30',
].join(' ').split(' ').map((entry) => [entry.slice(0, 2), Number(entry.slice(2))]));

/** The check of ISO 7064 (mod 97-10) that an account identifier of ISO 13616 carries: country letters and check digits moved to the end, letters read as 10 to 35. */
function passesMod97(compact: string): boolean {
  let rest = 0;
  for (const char of `${compact.slice(4)}${compact.slice(0, 4)}`.toUpperCase()) {
    const value = char >= 'A' ? char.charCodeAt(0) - 55 : Number(char);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest === 1;
}

/**
 * Account identifiers of ISO 13616 in a text: a country of the standard's register, two check
 * digits, and as many more letters and digits as that country's identifiers have, written together
 * or in groups with one space between them, that pass the check of the standard. The length is the
 * country's own, so that a card number typed after an identifier is never read as part of it. Such
 * an identifier is a value of its own kind: no stretch of its digits is a card number.
 */
export function accountIdSpans(text: string): Span[] {
  const found: Span[] = [];
  let from = 0;
  for (const head of text.matchAll(ID_START)) {
    const length = ACCOUNT_ID_LENGTHS.get(head[0].slice(0, 2).toUpperCase());
    if (length === undefined || head.index < from) continue;
    let compact = '';
    let at = head.index;
    for (; at < text.length && compact.length < length; at += 1) {
      const char = text[at] as string;
      if (/[A-Za-z0-9]/.test(char)) compact += char;
      else if (char !== ' ' || text[at - 1] === ' ') break;
    }
    if (compact.length === length && !/[A-Za-z0-9]/.test(text[at] ?? '') && passesMod97(compact)) found.push({ start: head.index, end: (from = at) });
  }
  return found;
}

/** Dates written with slashes or as year-month-day: values of their own, of which no digit is part of a card number. An expiry date beside a card is one. */
const DATES = /(?<![\p{N}/])\p{Nd}{1,2}\/\p{Nd}{1,2}(?:\/\p{Nd}{2,4})?(?![\p{N}/])|(?<![\p{N}/])\p{Nd}{1,2}\/\p{Nd}{4}(?![\p{N}/])|(?<![\p{N}-])\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2}(?![\p{N}-])/gu;

/** What stands where no card number can be: account identifiers of ISO 13616 and dates. */
export function notCardSpans(text: string): Span[] {
  return [...accountIdSpans(text), ...[...text.matchAll(DATES)].map((date) => ({ start: date.index, end: date.index + date[0].length }))];
}

/** A comma or a full stop with a space after it: there one value ends and another begins, unless the groups of one number are written so. */
const VALUE_END = /[,.،]\s/u;

/**
 * The stretches of 13 to 19 digits of a run that have the check digit of a payment card and do
 * not begin with a zero, wherever in the run they stand: a card number is found with an amount
 * before it and a security code after it. Two rules keep a neighbouring value out of it. A stretch
 * that begins where a group of digits begins and ends where one ends comes first: a stretch that
 * cuts through a group counts only where it touches no such stretch. And of two such stretches of
 * which one lies inside the other, the outer one is dropped when it crosses more ends of a value.
 * Nothing in `skip` is read. See decision 0043 for what this costs.
 */
export function cardWindows(text: string, skip: readonly Span[] = []): CardSpan[] {
  const whole: (CardSpan & { readonly breaks: number })[] = [];
  const cut: CardSpan[] = [];
  for (const run of digitRuns(text, skip)) {
    const { digits, starts, ends } = run;
    const gap = (at: number): string => (at <= 0 || at >= digits.length ? ' ' : text.slice(ends[at - 1], starts[at]));
    const breaksTo = [0];
    for (let at = 1; at < digits.length; at += 1) breaksTo.push((breaksTo[at - 1] as number) + (VALUE_END.test(gap(at)) ? 1 : 0));
    for (let from = 0; from + CARD_DIGITS.min <= digits.length; from += 1) {
      if (digits[from] === '0') continue;
      for (let size = CARD_DIGITS.min; size <= CARD_DIGITS.max && from + size <= digits.length; size += 1) {
        const stretch = digits.slice(from, from + size);
        if (!passesCardCheck(stretch)) continue;
        const span = { start: starts[from] as number, end: ends[from + size - 1] as number, digits: stretch };
        if (gap(from) !== '' && gap(from + size) !== '') whole.push({ ...span, breaks: (breaksTo[from + size - 1] as number) - (breaksTo[from] as number) });
        else cut.push(span);
      }
    }
  }
  const kept = whole.filter((outer) => !whole.some((inner) => inner !== outer && inner.start >= outer.start && inner.end <= outer.end && inner.breaks < outer.breaks));
  return [...kept, ...cut.filter((one) => !kept.some((other) => one.start < other.end && other.start < one.end))];
}
