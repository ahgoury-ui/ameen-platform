/**
 * Card numbers in what a document says or what was read from a picture. Narrower than the net for
 * what a customer types (decision 0043): a document holds tables of rates, lists of telephone
 * numbers, sizes and prices, and every figure of them has to be told as it stands (decision 0077).
 * Found here is a number written as cards are written, and nothing that only could be read as one:
 *
 * - 13 to 19 digits that stand together, or
 * - the groups cards are printed in (4-4-4-4, 4-6-5, 4-6-4, 4-4-4-4-3, 4-4-5), parted by one kind of
 *   sign throughout: a space, a dash, a full stop or the line Arabic stretches a word with;
 * - in Latin, Arabic or Persian digits, or a mix of them;
 * - with the check digit of a card, and, where it has 13, 14 or 15 digits, with the first digits cards of that length have.
 *
 * An account identifier of ISO 13616 and a date are values of their own, here as in what a customer types: no digit of
 * them is read, also where the identifier is written in Arabic or Persian digits or with spaces that do not break.
 *
 * Never across a line end, a tab, a comma, a semicolon or a bar, which part the cells of a table, and never as a part
 * of a longer row of figures. Not found, and said so in the guide: a number parted otherwise, by more than one
 * sign or over lines, and a number with a mark of direction inside it.
 */
import { notCardSpans, passesCardCheck } from './text.js';

export interface DocumentCard {
  readonly start: number;
  readonly end: number;
  readonly digits: string;
}

/** One sign between two groups: a space, also the one that does not break, a dash of any kind, a full stop, the tatweel. */
const SIGN = '[ \\u00a0\\u2010-\\u2015.\\u0640-]';
/** The groups cards are printed in, the longest first, so that a shorter one is not found inside a longer. */
const SHAPES = [[4, 4, 4, 4, 3], [4, 4, 4, 4], [4, 6, 5], [4, 6, 4], [4, 4, 5]];
/** A number in groups is no part of a row of figures: no group of four or more digits stands before it or after it behind the same kind of sign. */
const grouped = (shape: readonly number[]): RegExp => new RegExp(`(?<!\\d)(?<!\\d{4}${SIGN})${shape.map((size, at) => `\\d{${size}}${at === 0 ? `(${SIGN})` : at < shape.length - 1 ? '\\1' : ''}`).join('')}(?!\\d)(?!${SIGN}\\d{4})`, 'g');
const PATTERNS = [/(?<!\d)\d{13,19}(?!\d)/g, ...SHAPES.map(grouped)];
/** Years and counts are no card: the first group of a number in groups is one a card begins with. No scheme issues below 2200. */
const FIRST_GROUP_FROM = 2200;

/**
 * The first digits that cards of the three short lengths have, by the schemes that issue those lengths; a bar code or
 * a number of a register of the same length that begins otherwise is none. Longer numbers begin with any digit but 0.
 */
const BEGINS: Readonly<Record<number, RegExp>> = { 13: /^(?:4|5[06-9]|6)/, 14: /^(?:30[0-5]|3095|3[689]|5[06-9]|6)/, 15: /^(?:1|2131|3[47]|5[06-9]|6)/ };
const beginsAsACard = (digits: string): boolean => (BEGINS[digits.length] ?? /^[1-9]/).test(digits);

/** The digits of Arabic and of Persian writing as the ten of Latin, each in its own place: the text keeps its length. */
const inLatinDigits = (text: string): string => text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) & 0xf));

/** Where whole card numbers stand in a text of a document, in the order they stand in. Places do not overlap. */
export function documentCards(text: string): DocumentCard[] {
  const latin = inLatinDigits(text);
  // Read as nothing: a card beside an identifier is no part of a row of figures because of it.
  const read = notCardSpans(latin.replace(/\u00a0/g, ' ')).reduce((kept, { start, end }) => `${kept.slice(0, start)}${'x'.repeat(end - start)}${kept.slice(end)}`, latin);
  const found: DocumentCard[] = [];
  for (const [at, pattern] of PATTERNS.entries()) {
    for (const match of read.matchAll(pattern)) {
      const [start, end] = [match.index, match.index + match[0].length];
      const digits = match[0].replace(/\D/g, '');
      if (!passesCardCheck(digits) || !beginsAsACard(digits) || (at > 0 && Number(digits.slice(0, 4)) < FIRST_GROUP_FROM)) continue;
      if (!found.some((one) => start < one.end && end > one.start)) found.push({ start, end, digits });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
