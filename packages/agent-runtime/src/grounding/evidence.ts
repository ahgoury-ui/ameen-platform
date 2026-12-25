/**
 * What an answer of a turn may state: the results of the turn's actions, passages it cites, what
 * the customer said, and fixed texts of the pack and the engine. Everything is kept in comparable
 * forms, so a figure is found however it is written.
 */
import type { JsonValue } from '@ameen/kernel';
import { fold, foldDigits, humanise, wordsOf } from '../text.js';
import { datesIn, shorterForms, timesIn } from './dates.js';
import { DIGIT_RUN, NUMBER, canonicalNumber, canonicalOf } from './numbers.js';

const MAX_DEPTH = 32;
/** Addresses of pages and of mail, as they are written in running text. */
export const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+/giu;

export interface Evidence {
  readonly numbers: Set<string>;
  readonly dates: Set<string>;
  readonly times: Set<string>;
  readonly words: Set<string>;
  /** Digits of numbers written in groups, such as telephone numbers. */
  readonly digits: Set<string>;
  /** Addresses of pages and of mail. */
  readonly links: Set<string>;
  /** A result, a passage or any other data: its values, its field names, and how many items its lists hold. */
  add(value: JsonValue): void;
  addText(text: string): void;
}

const blank = (text: string, index: number, length: number): string => text.slice(0, index) + ' '.repeat(length) + text.slice(index + length);

/** The figures, dates, times and links of a text, and what is left of the text without them. */
export function readText(original: string): { readonly numbers: string[]; readonly dates: string[][]; readonly times: string[]; readonly digits: string[]; readonly links: string[]; readonly rest: string } {
  let rest = foldDigits(original.normalize('NFKC'));
  const links = [...rest.matchAll(LINK)].map((match) => {
    rest = blank(rest, match.index, match[0].length);
    return match[0].toLowerCase().replace(/[.,;:!?]+$/, '');
  });
  const dates = datesIn(rest).map(({ index, length, forms }) => {
    rest = blank(rest, index, length);
    return [...forms];
  });
  const times = timesIn(rest).map(({ index, length, forms }) => {
    rest = blank(rest, index, length);
    return forms[0] as string;
  });
  const digits: string[] = [];
  for (const match of rest.matchAll(DIGIT_RUN)) {
    const run = match[0].replace(/\D/g, '');
    // Only what is written in groups: one unbroken number is read as a number below.
    if (run.length < 7 || /^\+?\d+$/.test(match[0])) continue;
    digits.push(run);
  }
  const numbers = [...rest.matchAll(NUMBER)].flatMap((match) => canonicalNumber(match[0]) ?? []);
  return { numbers, dates, times, digits, links, rest };
}

export function createEvidence(): Evidence {
  const evidence = { numbers: new Set<string>(), dates: new Set<string>(), times: new Set<string>(), words: new Set<string>(), digits: new Set<string>(), links: new Set<string>() };
  const addText = (text: string): void => {
    const read = readText(text);
    for (const number of read.numbers) evidence.numbers.add(number);
    for (const run of read.digits) evidence.digits.add(run);
    for (const time of read.times) evidence.times.add(time);
    for (const link of read.links) evidence.links.add(link);
    for (const forms of read.dates) {
      for (const full of forms) {
        const shorter = shorterForms(full);
        for (const form of shorter.forms) evidence.dates.add(form);
        for (const name of shorter.monthNames) for (const word of wordsOf(name)) evidence.words.add(word);
        if (shorter.year.length === 4) evidence.numbers.add(shorter.year);
      }
    }
    for (const word of wordsOf(text)) evidence.words.add(word);
  };
  const add = (value: JsonValue, depth = 0): void => {
    if (typeof value === 'string') addText(value);
    else if (typeof value === 'number') {
      const canonical = canonicalOf(value);
      if (canonical !== undefined) evidence.numbers.add(canonical);
    } else if (Array.isArray(value)) {
      evidence.numbers.add(String(value.length));
      if (depth < MAX_DEPTH) for (const item of value) add(item as JsonValue, depth + 1);
    } else if (typeof value === 'object' && value !== null && depth < MAX_DEPTH) {
      for (const [key, item] of Object.entries(value)) {
        for (const word of wordsOf(humanise(key))) evidence.words.add(word);
        add(item as JsonValue, depth + 1);
      }
    }
  };
  return { ...evidence, add: (value) => add(value), addText };
}

/** Whether a link of an answer is one the evidence holds: the same address, or one that only adds or drops a trailing slash. */
export function knowsLink(evidence: Evidence, link: string): boolean {
  const plain = fold(link).replace(/\/+$/, '');
  return [...evidence.links].some((known) => known.replace(/\/+$/, '') === plain);
}
