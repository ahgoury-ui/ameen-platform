/**
 * What the reader finds in a text, and the first pass of reading: the text in one comparable
 * writing, and the links, dates and times taken out of it so that their digits are not read again.
 */
import { foldDigits } from '../text.js';
import { blanked, datesIn, timesIn } from './dates.js';
import { linksIn } from './links.js';

interface Place {
  /** Where it stands in the prepared text. */
  readonly index: number;
  /** As it is written there. */
  readonly raw: string;
}
export interface LinkItem extends Place { readonly kind: 'link'; readonly value: string }
export interface DateItem extends Place { readonly kind: 'date'; readonly forms: readonly string[] }
export interface TimeItem extends Place { readonly kind: 'time'; readonly value: string }
export interface NumberItem extends Place {
  readonly kind: 'number';
  /** The canonical form, without its sign. */
  readonly value: string;
  readonly negative: boolean;
  readonly percent: boolean;
  /** `25th`, `third`: also the day of a month. */
  readonly ordinal: boolean;
  /** The words it is written in, when it is written in words. */
  readonly words: readonly string[];
}
/** Digits written in groups with spaces: a telephone number, or thousands apart. */
export interface DigitsItem extends Place { readonly kind: 'digits'; readonly digits: string; /** The number, when the groups are thousands. */ readonly value?: string }
/** Anything with a digit in it that is no number in a known form, a currency sign, or a sign of comparison: compared as it stands. */
export interface IdentifierItem extends Place { readonly kind: 'identifier'; readonly value: string }
export interface WordItem extends Place {
  readonly kind: 'word';
  /** Lower case. */
  readonly value: string;
  /** `any`: safe wording will do. `evidence`: a unit or a day, which only the evidence may give. `exact`: letters of several scripts, found as written or not at all. */
  readonly need: 'any' | 'evidence' | 'exact';
  readonly capital: boolean;
}
export type Item = LinkItem | DateItem | TimeItem | NumberItem | DigitsItem | IdentifierItem | WordItem;

const GLUED_BEFORE = /[\p{L}\p{N}_]$|[\p{L}\p{N}][-/.]$/u;
const GLUED_AFTER = /^[\p{L}\p{N}_]|^[-/:.,][\p{L}\p{N}]/u;

/** A text without the signs that end a sentence behind it. Walked from its end: a pattern would begin at every one of a long row of them. */
function withoutStops(text: string): string {
  let end = text.length;
  while (end > 0 && '.,;:!?'.includes(text[end - 1] as string)) end -= 1;
  return text.slice(0, end);
}
const edge = (char: string | undefined): boolean => char === undefined || /\s/.test(char);

/** Numerals that are no decimal digits, and symbols: a circled nine, a fraction, a raised two, a pictograph of a ten. Folding would make digits or letters of them; they stay as they are written and are compared as they stand. */
const AS_WRITTEN = /[\p{No}\p{Nl}\p{So}\p{Sk}]/u;

/** Compatibility forms folded, except for the characters that stay as they are written. */
function folded(original: string): string {
  if (!AS_WRITTEN.test(original)) return original.normalize('NFKC');
  let [text, plain] = ['', ''];
  for (const char of original) {
    if (!AS_WRITTEN.test(char)) plain += char;
    else {
      text += plain.normalize('NFKC') + char;
      plain = '';
    }
  }
  return text + plain.normalize('NFKC');
}

/**
 * One writing for comparing: compatibility forms and digits of every script folded, characters that
 * are not seen taken out, and every hyphen and minus as `-`. A long dash with space on both sides is
 * punctuation and stays; written onto a figure it is a minus.
 */
export function prepare(original: string): string {
  const text = foldDigits(folded(original)).replace(/\p{Cf}/gu, '').replace(/[\u2010\u2011\u2212]/g, '-');
  return text.replace(/[\u2012-\u2015]/g, (dash, at: number) => (edge(text[at - 1]) && edge(text[at + 1]) ? dash : '-'));
}

/** Whether a date is written onto something else, and so is part of a longer run that is no date. */
function glued(text: readonly string[], index: number, length: number): boolean {
  return GLUED_BEFORE.test(text.slice(Math.max(0, index - 2), index).join('')) || GLUED_AFTER.test(text.slice(index + length, index + length + 2).join(''));
}

/**
 * Takes the links, dates and times out of a prepared text. Returns the text with spaces where they stood. The text is
 * held as its characters while that is done, so that taking one thing out costs its own length and not the text's.
 */
export function takeForms(text: string, items: Item[]): string {
  const links = linksIn(text);
  for (const { index, text: whole } of links) {
    const raw = withoutStops(whole);
    items.push({ kind: 'link', index, raw, value: raw.toLowerCase() });
  }
  const rest = blanked(text, links.map(({ index, text: whole }) => ({ index, length: whole.length }))).split('');
  const written = (index: number, end: number): string => rest.slice(index, end).join('');
  for (const { index, length, dateLength, forms } of datesIn(rest.join(''))) {
    if (glued(rest, index, length)) continue;
    items.push({ kind: 'date', index, raw: written(index, index + (dateLength ?? length)), forms });
    const tail = dateLength === undefined ? '' : written(index + dateLength, index + length);
    const [, hour, minutes] = /(\d{1,2}):(\d{2})/.exec(tail) ?? [];
    if (hour !== undefined && minutes !== undefined) items.push({ kind: 'time', index: index + (dateLength ?? 0), raw: tail, value: `${Number(hour)}:${minutes}` });
    rest.fill(' ', index, index + length);
  }
  for (const { index, length, forms } of timesIn(rest.join(''))) {
    items.push({ kind: 'time', index, raw: written(index, index + length), value: forms[0] as string });
    rest.fill(' ', index, index + length);
  }
  return rest.join('');
}
