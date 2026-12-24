/**
 * Finds personal data in text. The set is fixed and is listed in docs/guides/model-gateway.md, with
 * what is not found. Names are not guessed from free text: they are replaced where the data says
 * that they are names, by field or by the caller's list (anonymise.ts).
 *
 * Nothing here can be made slow by a hostile text: every pattern reads a bounded stretch from each
 * position, and there is no repetition inside a repetition.
 */
import { fold } from './fold.js';
import { accountSpans, numberSpans, spreadCardSpans } from './numbers.js';

export type PersonalKind = 'EMAIL' | 'PHONE' | 'CARD' | 'ACCOUNT' | 'NUMBER' | 'ID' | 'DATE' | 'PERSON' | 'ADDRESS' | 'SECRET' | 'LITERAL';

export interface Span {
  readonly start: number;
  readonly end: number;
  readonly kind: PersonalKind;
}

const AT = /@|%40/g;
const LOCAL_STOP = /[\s<>()[\]{},;:"'\\|=@/?&]/;
const DOMAIN_CHAR = /[\p{L}\p{M}\p{N}.-]/u;
const MAX_LOCAL = 256;
const MAX_DOMAIN = 255;

function* emailSpans(text: string): Generator<Span> {
  for (const match of text.matchAll(AT)) {
    let start = match.index;
    while (start > 0 && match.index - start < MAX_LOCAL && !LOCAL_STOP.test(text.charAt(start - 1))) start -= 1;
    const from = match.index + match[0].length;
    let end = from;
    while (end < text.length && end - from < MAX_DOMAIN && DOMAIN_CHAR.test(text.charAt(end))) end += 1;
    while (end > from && /[.-]/.test(text.charAt(end - 1))) end -= 1;
    if (start < match.index && /[^.]\.[^.]/.test(text.slice(from, end))) yield { start, end, kind: 'EMAIL' };
  }
}

/** A letter or two and at least six digits, as on passports and identity cards. */
function* idSpans(text: string): Generator<Span> {
  for (const match of text.matchAll(/(?<![A-Za-z0-9])[A-Za-z]{1,3}\d{6,12}[A-Za-z]{0,2}(?![A-Za-z0-9])/g)) yield { start: match.index, end: match.index + match[0].length, kind: 'ID' };
}

type Label = { readonly kind: PersonalKind; readonly minDigits: number };
const label = (kind: PersonalKind, minDigits: number, ...words: readonly string[]): [string, Label][] => words.map((word) => [word, { kind, minDigits }]);

/** Words that announce what follows them. With one, a much shorter number is enough. */
const LABELS: ReadonlyMap<string, Label> = new Map([
  ...label('ID', 4, 'passport', 'ssn', 'licence', 'license', 'identity', 'جواز', 'الجواز', 'هوية', 'الهوية', 'هويتي'),
  ...label('ACCOUNT', 4, 'account', 'acct', 'حساب', 'الحساب', 'حسابي'),
  ...label('PHONE', 5, 'phone', 'mobile', 'telephone', 'tel', 'cell', 'whatsapp', 'fax', 'هاتف', 'الهاتف', 'هاتفي', 'جوال', 'الجوال', 'جوالي', 'موبايل', 'واتساب'),
  ...label('CARD', 4, 'card', 'بطاقة', 'البطاقة', 'بطاقتي'),
  ...label('SECRET', 3, 'pin', 'cvv', 'cvc', 'otp', 'passcode'),
]);
const BIRTH = new Set(['born', 'birth', 'dob', 'birthdate', 'birthday', 'الميلاد', 'ميلاد', 'ميلادي', 'مواليد']);

/** Read from the end of the label, within `WINDOW`: a few signs, at most two joining words, then the value. */
const JOINING = '[^\\p{L}\\p{N}]{0,4}(?:(?:no|nr|number|num|id|is|was|on|رقم|رقمي|هو|هي|في)(?![\\p{L}\\p{N}])[^\\p{L}\\p{N}]{0,4}){0,2}';
const VALUE = new RegExp(`^${JOINING}((?:[A-Za-z0-9]|[-/. ](?=\\d)){3,32})`, 'u');
const DATE = new RegExp(`^${JOINING}(\\d{1,4}[-/. ](?:\\d{1,2}|\\p{L}{3,10})[-/. ]\\d{1,4})`, 'u');
const WINDOW = 80;

function* labelledSpans(text: string): Generator<Span> {
  for (const match of text.matchAll(/[\p{L}\p{M}]+/gu)) {
    const word = match[0].length <= 12 ? match[0].toLowerCase() : '';
    const found = LABELS.get(word);
    if (!found && !BIRTH.has(word)) continue;
    const from = match.index + match[0].length;
    const value = (found ? VALUE : DATE).exec(text.slice(from, from + WINDOW));
    const [whole, taken] = [value?.[0] ?? '', value?.[1] ?? ''];
    if (!value || (found && taken.replace(/\D/g, '').length < found.minDigits)) continue;
    yield { start: from + whole.length - taken.length, end: from + whole.length, kind: found?.kind ?? 'DATE' };
  }
}

/** Overlapping finds become one, so that no part of any of them is left standing. */
export function joined(spans: readonly Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const result: Span[] = [];
  for (const span of sorted) {
    const last = result.at(-1);
    if (last && span.start < last.end) result[result.length - 1] = { ...last, end: Math.max(last.end, span.end) };
    else result.push(span);
  }
  return result;
}

export interface DetectOptions {
  /** `false` leaves out what is only known by the word before it. For text that is already a serialised structure. */
  readonly labels?: boolean;
}

export function detectPersonalData(text: string, options: DetectOptions = {}): Span[] {
  // Without a digit or an at-sign there is nothing any of the patterns could find.
  const folded = fold(text);
  if (!/\d|@/.test(folded)) return [];
  const spans = [...emailSpans(folded), ...accountSpans(folded), ...numberSpans(folded), ...spreadCardSpans(folded), ...idSpans(folded)];
  if (options.labels !== false) spans.push(...labelledSpans(folded));
  return joined(spans);
}
