/**
 * Finds numbers that can identify a person: phone numbers, card numbers, account numbers and
 * national ids. There is no list of national formats to be complete about: any number of nine
 * digits or more is taken, however it is grouped. That also takes order numbers and the like, which
 * costs little, because every replacement is undone in the answer. Each position is looked at a
 * bounded number of times, whatever the text is.
 */
import type { PersonalKind, Span } from './detect.js';

interface Run {
  readonly start: number;
  readonly end: number;
}

const MIN_DIGITS = 9;
const MIN_INTERNATIONAL_DIGITS = 7;
const CARD_DIGITS = { min: 13, max: 19 };
/** What may stand between two groups of one number. */
const GAP = /^(?:[.·]|[ \t()+/_-]{1,3})$/;

export function luhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    const digit = digits.charCodeAt(digits.length - 1 - index) - 48;
    const value = index % 2 === 1 ? digit * 2 : digit;
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

const digitsIn = (runs: readonly Run[]): number => runs.reduce((sum, run) => sum + run.end - run.start, 0);
const textOfRuns = (text: string, runs: readonly Run[]): string => runs.map((run) => text.slice(run.start, run.end)).join('');

/** Whether three groups are a calendar date: 2026-12-24 or 24.12.2026. */
function isDate(text: string, runs: readonly Run[]): boolean {
  const [a, b, c] = runs;
  if (!a || !b || !c) return false;
  const [first, second, third] = [text.slice(a.start, a.end), text.slice(b.start, b.end), text.slice(c.start, c.end)];
  const gap = text.slice(a.end, b.start);
  if ((gap !== '-' && gap !== '.' && gap !== '/') || text.slice(b.end, c.start) !== gap) return false;
  const [year, day] = first.length === 4 ? [first, third] : [third, first];
  return /^(19|20)\d\d$/.test(year) && /^\d\d?$/.test(day) && Number(day) <= 31 && /^\d\d?$/.test(second) && Number(second) <= 31;
}

/** Groups of digits that stand close enough to be one number, with the dates among them taken out. */
function sequences(text: string): Run[][] {
  const runs = [...text.matchAll(/\d+/g)].map((match): Run => ({ start: match.index, end: match.index + match[0].length }));
  const found: Run[][] = [];
  let current: Run[] = [];
  const close = (): void => {
    if (current.length > 0) found.push(current);
    current = [];
  };
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index] as Run;
    const previous = current.at(-1);
    if (previous && (run.start - previous.end > 3 || !GAP.test(text.slice(previous.end, run.start)))) close();
    if (isDate(text, runs.slice(index, index + 3))) {
      close();
      index += 2;
      continue;
    }
    current.push(run);
  }
  close();
  return found;
}

/** The groups from `from` on that together are a card number, the longest that is one. */
function cardAt(text: string, runs: readonly Run[], from: number): number {
  let [total, best] = [0, 0];
  for (let index = from; index < runs.length; index += 1) {
    const run = runs[index] as Run;
    total += run.end - run.start;
    if (total > CARD_DIGITS.max) break;
    if (total >= CARD_DIGITS.min && luhn(textOfRuns(text, runs.slice(from, index + 1)))) best = index + 1 - from;
  }
  return best;
}

/** What a sequence of groups is, or `undefined` when it is ordinary figures. */
function kindOf(text: string, runs: readonly Run[]): PersonalKind | undefined {
  const [first, last] = [runs[0] as Run, runs.at(-1) as Run];
  const total = digitsIn(runs);
  const before = text.slice(Math.max(0, first.start - 2), first.start);
  if (/\+\(?$/.test(before)) return total >= MIN_INTERNATIONAL_DIGITS ? 'PHONE' : undefined;
  if (total < MIN_DIGITS) return undefined;
  const whole = text.slice(first.start, last.end);
  if (text.charAt(first.start) === '0' || /[()]/.test(whole)) return 'PHONE';
  if (runs.length === 1) return 'NUMBER';
  // One point between two groups is a decimal number.
  if (runs.length === 2 && text.slice(first.end, last.start) === '.') return first.end - first.start >= MIN_DIGITS ? 'NUMBER' : undefined;
  const words = runs.map((run) => text.slice(run.start, run.end));
  if (words.every((word) => /^(19|20)\d\d$/.test(word))) return undefined;
  const spacedOnly = /^[\d \t]+$/.test(whole);
  return !spacedOnly || words.some((word) => word.length >= 4) ? 'NUMBER' : undefined;
}

export function* numberSpans(text: string): Generator<Span> {
  for (const runs of sequences(text)) {
    let rest: Run[] = [];
    const settle = function* (): Generator<Span> {
      const kind = rest.length > 0 ? kindOf(text, rest) : undefined;
      if (kind) yield { start: (rest[0] as Run).start, end: (rest.at(-1) as Run).end, kind };
      rest = [];
    };
    for (let index = 0; index < runs.length; index += 1) {
      const card = cardAt(text, runs, index);
      if (card === 0) {
        rest.push(runs[index] as Run);
        continue;
      }
      yield* settle();
      yield { start: (runs[index] as Run).start, end: (runs[index + card - 1] as Run).end, kind: 'CARD' };
      index += card - 1;
    }
    yield* settle();
  }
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
const isAlphanumeric = (code: number): boolean => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const ACCOUNT_CHARS = { min: 15, max: 34 };

/** ISO 7064 mod 97-10, as ISO 13616 uses it: the first four characters count last. */
function passesCheck(chars: readonly number[]): boolean {
  let remainder = 0;
  for (const code of [...chars.slice(4), ...chars.slice(0, 4)]) {
    const value = letterValue(code);
    remainder = (remainder * (value > 9 ? 100 : 10) + value) % 97;
  }
  return remainder === 1;
}

/** International account numbers (ISO 13616): two letters, two check digits, and up to 30 more, grouped or not. */
export function* accountSpans(text: string): Generator<Span> {
  for (const match of text.matchAll(/(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}/g)) {
    const chars: number[] = [];
    let end = 0;
    for (let at = match.index; at < text.length && chars.length < ACCOUNT_CHARS.max; at += 1) {
      const code = text.charCodeAt(at);
      if (isAlphanumeric(code)) chars.push(code);
      else if ((code !== 32 && code !== 45) || !isAlphanumeric(text.charCodeAt(at + 1))) break;
      else continue;
      if (chars.length >= ACCOUNT_CHARS.min && !isAlphanumeric(text.charCodeAt(at + 1)) && passesCheck(chars)) end = at + 1;
    }
    if (end > 0) yield { start: match.index, end, kind: 'ACCOUNT' };
  }
}
