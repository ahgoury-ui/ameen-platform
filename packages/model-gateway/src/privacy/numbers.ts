/**
 * Finds numbers that can identify a person: phone numbers, card numbers, account numbers and
 * national ids. There is no list of national formats to be complete about: nine digits or more are
 * taken, whatever the size of their groups. That also takes order numbers and large amounts, which
 * costs little, because every replacement is undone in the answer. Each function reads the text
 * once and does a bounded amount of work for each character.
 */
import type { PersonalKind, Span } from './detect.js';

const MIN_DIGITS = 9;
const MIN_INTERNATIONAL_DIGITS = 7;
const CARD_DIGITS = { min: 13, max: 19 };
const MAX_GAP = 3;

const isDigit = (code: number): boolean => code >= 48 && code <= 57;
/** Space, tab, brackets, plus, slash, underscore, dash: up to three of them can stand between two groups of one number. */
const GAP_CODES: ReadonlySet<number> = new Set([32, 9, 40, 41, 43, 47, 95, 45]);
const [POINT, MIDDLE_POINT, PLUS] = [46, 183, 43];

/** Groups of digits, as places in the text. */
interface Groups {
  readonly text: string;
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

function groupsOf(text: string): Groups {
  const [starts, ends]: [number[], number[]] = [[], []];
  for (let at = 0; at < text.length; at += 1) {
    if (!isDigit(text.charCodeAt(at))) continue;
    starts.push(at);
    while (at < text.length && isDigit(text.charCodeAt(at))) at += 1;
    ends.push(at);
  }
  return { text, starts, ends };
}

const start = (groups: Groups, index: number): number => groups.starts[index] as number;
const end = (groups: Groups, index: number): number => groups.ends[index] as number;
const size = (groups: Groups, index: number): number => end(groups, index) - start(groups, index);
const wordAt = (groups: Groups, index: number): string => groups.text.slice(start(groups, index), end(groups, index));

/** Whether a group and the one before it can be one number. */
function joins(groups: Groups, index: number): boolean {
  if (index === 0 || index >= groups.starts.length) return false;
  const [from, to] = [end(groups, index - 1), start(groups, index)];
  if (to - from > MAX_GAP) return false;
  const first = groups.text.charCodeAt(from);
  if (to - from === 1 && (first === POINT || first === MIDDLE_POINT)) return true;
  for (let at = from; at < to; at += 1) if (!GAP_CODES.has(groups.text.charCodeAt(at))) return false;
  return true;
}

/** The sign between a group and the one before it, when it is a single one. */
const signBefore = (groups: Groups, index: number): string =>
  index > 0 && index < groups.starts.length && start(groups, index) - end(groups, index - 1) === 1 ? groups.text.charAt(end(groups, index - 1)) : '';

const isYear = (text: string): boolean => /^(?:19|20)\d\d$/.test(text);

/** Whether three groups are a calendar date that stands by itself: 2026-12-24, 24.12.2026 or 24/12/2026. */
function isDate(groups: Groups, index: number): boolean {
  if (index + 2 >= groups.starts.length || size(groups, index + 1) > 2) return false;
  const [first, third] = [size(groups, index), size(groups, index + 2)];
  if (!(first === 4 && third <= 2) && !(third === 4 && first <= 2)) return false;
  const sign = signBefore(groups, index + 1);
  if (!'-./'.includes(sign) || sign === '' || signBefore(groups, index + 2) !== sign) return false;
  // More groups after the same sign: a number that happens to look like a date in one place.
  if (signBefore(groups, index) === sign || signBefore(groups, index + 3) === sign) return false;
  const [year, day] = first === 4 ? [index, index + 2] : [index + 2, index];
  return isYear(wordAt(groups, year)) && Number(wordAt(groups, day)) <= 31 && Number(wordAt(groups, index + 1)) <= 31;
}

/** Check digits of card numbers over any stretch of a sequence, each in a fixed number of steps. */
class CheckDigits {
  /** Sums from the beginning: once with the even places doubled, once with the odd ones. */
  readonly #sums: readonly [number[], number[]] = [[0], [0]];
  /** How many digits stand before each group. */
  readonly offsets: number[] = [0];

  constructor(groups: Groups, from: number, to: number) {
    let place = 0;
    for (let index = from; index < to; index += 1) {
      for (let at = start(groups, index); at < end(groups, index); at += 1) {
        const digit = groups.text.charCodeAt(at) - 48;
        const doubled = digit > 4 ? digit * 2 - 9 : digit * 2;
        for (const plain of [0, 1] as const) this.#sums[plain].push((this.#sums[plain][place] as number) + (place % 2 === plain ? digit : doubled));
        place += 1;
      }
      this.offsets.push(place);
    }
  }

  /** Whether the groups from one to before another are a card number. */
  isCard(from: number, to: number): boolean {
    const [first, last] = [this.offsets[from] as number, this.offsets[to] as number];
    const sums = this.#sums[((last - 1) % 2) as 0 | 1];
    return last - first >= CARD_DIGITS.min && last - first <= CARD_DIGITS.max && ((sums[last] as number) - (sums[first] as number)) % 10 === 0;
  }

  digits(from: number, to: number): number {
    return (this.offsets[to] as number) - (this.offsets[from] as number);
  }
}

/** What a sequence of groups is, or `undefined` when it is ordinary figures. */
function kindOf(groups: Groups, from: number, to: number, digits: number): PersonalKind | undefined {
  const { text } = groups;
  const [begin, last] = [start(groups, from), end(groups, to - 1)];
  const before = text.charCodeAt(begin - 1) === 40 ? begin - 2 : begin - 1;
  if (text.charCodeAt(before) === PLUS) return digits >= MIN_INTERNATIONAL_DIGITS ? 'PHONE' : undefined;
  if (digits < MIN_DIGITS) return undefined;
  if (to - from === 2 && signBefore(groups, from + 1) === '.' && size(groups, from) < MIN_DIGITS && size(groups, from + 1) <= 2) return undefined;
  let years = to - from > 1;
  for (let index = from; years && index < to; index += 1) years = isYear(wordAt(groups, index));
  if (years) return undefined;
  return text.charAt(begin) === '0' || /[()]/.test(text.slice(begin, last)) ? 'PHONE' : 'NUMBER';
}

interface Segment {
  readonly from: number;
  readonly to: number;
  readonly card: boolean;
}

/** Cards, and what stands between them. A rest too short to be a number of its own goes with the card beside it, as a security code does. */
function segmentsOf(check: CheckDigits, count: number): Segment[] {
  const found: Segment[] = [];
  let rest = 0;
  const settle = (to: number, next?: Segment): void => {
    const previous = found.at(-1);
    if (to > rest && check.digits(rest, to) >= MIN_DIGITS) found.push({ from: rest, to, card: false });
    else if (to > rest && previous?.card) found[found.length - 1] = { ...previous, to };
    else if (to > rest && !next) found.push({ from: rest, to, card: false });
    if (next) found.push(to > rest && !previous?.card && check.digits(rest, to) < MIN_DIGITS ? { ...next, from: rest } : next);
  };
  for (let index = 0; index < count; index += 1) {
    let best = 0;
    for (let to = index + 1; to <= count && check.digits(index, to) <= CARD_DIGITS.max; to += 1) if (check.isCard(index, to)) best = to;
    if (best === 0) continue;
    settle(index, { from: index, to: best, card: true });
    rest = best;
    index = best - 1;
  }
  settle(count);
  return found;
}

function* spansOf(groups: Groups, from: number, to: number): Generator<Span> {
  if (to === from) return;
  const check = new CheckDigits(groups, from, to);
  for (const segment of segmentsOf(check, to - from)) {
    const kind = segment.card ? 'CARD' : kindOf(groups, from + segment.from, from + segment.to, check.digits(segment.from, segment.to));
    if (kind) yield { start: start(groups, from + segment.from), end: end(groups, from + segment.to - 1), kind };
  }
}

export function* numberSpans(text: string): Generator<Span> {
  const groups = groupsOf(text);
  let from = 0;
  for (let index = 0; index < groups.starts.length; index += 1) {
    if (index > from && !joins(groups, index)) {
      yield* spansOf(groups, from, index);
      from = index;
    }
    if (!isDate(groups, index)) continue;
    yield* spansOf(groups, from, index);
    from = index + 3;
    index += 2;
  }
  yield* spansOf(groups, from, groups.starts.length);
}

export function luhn(digits: string): boolean {
  return new CheckDigits({ text: digits, starts: [0], ends: [digits.length] }, 0, 1).isCard(0, 1);
}

/**
 * Card numbers whose groups are further apart, as over several lines or in a list: the groups printed
 * on a card, any signs between them, and a check digit that is right.
 */
const SPREAD_CARD = /(?<!\d)(?:[3-6]\d{3}(?:[^\p{L}\p{N}]{1,6}\d{4}){3}(?:[^\p{L}\p{N}]{1,6}\d{3})?|3[47]\d\d[^\p{L}\p{N}]{1,6}\d{6}[^\p{L}\p{N}]{1,6}\d{5})(?!\d)/gu;

export function* spreadCardSpans(text: string): Generator<Span> {
  for (const match of text.matchAll(SPREAD_CARD)) {
    const digits = match[0].replace(/\D/g, '');
    // With a last group of three that does not belong to it, the first four can still be a number.
    const own = luhn(digits) ? match[0] : luhn(digits.slice(0, 16)) ? match[0].replace(/\D+\d{3}$/, '') : '';
    if (own !== '') yield { start: match.index, end: match.index + own.length, kind: 'CARD' };
  }
}

const letterValue = (code: number): number => (code >= 97 ? code - 87 : code >= 65 ? code - 55 : code - 48);
const isAlphanumeric = (code: number): boolean => isDigit(code) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const ACCOUNT_CHARS = { min: 15, max: 34 };
/** ISO 7064 mod 97-10, one character further. */
const further = (remainder: number, code: number): number => (remainder * (isDigit(code) ? 10 : 100) + letterValue(code)) % 97;

/** The next character of an account number: letters and digits, with up to three spaces, dashes or line ends between two of them. */
function nextOf(text: string, at: number): number {
  let next = at;
  while (next - at < 3 && ' -\t\r\n'.includes(text.charAt(next) || 'x')) next += 1;
  return isAlphanumeric(text.charCodeAt(next)) ? next : -1;
}

/** International account numbers (ISO 13616): two letters, two check digits, and up to 30 more, grouped or not. The first four count last. */
export function* accountSpans(text: string): Generator<Span> {
  for (const match of text.matchAll(/(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}/g)) {
    let [remainder, count, found] = [0, 4, 0];
    for (let at = nextOf(text, match.index + 4); at >= 0 && count < ACCOUNT_CHARS.max; at = nextOf(text, at + 1)) {
      remainder = further(remainder, text.charCodeAt(at));
      count += 1;
      if (count < ACCOUNT_CHARS.min || isAlphanumeric(text.charCodeAt(at + 1))) continue;
      let whole = remainder;
      for (let head = 0; head < 4; head += 1) whole = further(whole, match[0].charCodeAt(head));
      if (whole === 1) found = at + 1;
    }
    if (found > 0) yield { start: match.index, end: found, kind: 'ACCOUNT' };
  }
}
