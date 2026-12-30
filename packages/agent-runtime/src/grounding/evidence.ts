/**
 * What an answer of a turn may state: what the results of the turn's actions hold, and what the
 * passages and approved answers it cites hold. Nothing else is evidence: not the engine's own
 * sentences, not the texts of a pack, not what the customer wrote, and not what an earlier turn
 * found. Decision 0042 lists every place that adds to it. Everything is kept in comparable forms,
 * so a figure is found however it is written. Texts are read with the reader that reads the answer.
 */
import type { JsonValue } from '@ameen/kernel';
import { digitRuns, fold, humanise, wordsOf } from '../text.js';
import { shorterForms, weekdayNames } from './dates.js';
import type { Item } from './forms.js';
import { canonicalOf } from './numbers.js';
import { read } from './reader.js';
import { basesOf, comparable, singular } from './wording.js';

const MAX_DEPTH = 32;
/** What a list without a field name is counted as. */
const UNNAMED = ['items'];

export interface Evidence {
  /** Every number, without its sign. */
  readonly numbers: Set<string>;
  /** The numbers that were negative. */
  readonly negatives: Set<string>;
  /** The numbers that stood without a minus. One that the evidence holds only as negative is told with its sign. */
  readonly positives: Set<string>;
  /** The numbers that were written as a percentage. */
  readonly percents: Set<string>;
  readonly dates: Set<string>;
  /** Days of the month of the dates. */
  readonly days: Set<string>;
  readonly times: Set<string>;
  readonly words: Set<string>;
  /** Plainer forms of the words: `ship` of `shipped`. */
  readonly stems: Set<string>;
  /** Digits of numbers written in groups, such as telephone numbers. */
  readonly digits: Set<string>;
  /** Identifiers as they stand, in lower case: `ab-1001`, `****4321`. A masked value gives no number. */
  readonly tokens: Set<string>;
  /** Addresses of pages and of mail. */
  readonly links: Set<string>;
  /** How many items the lists hold, under each word of the list's field name in the singular. */
  readonly counts: Map<string, Set<string>>;
  /** The digits of every run of digits in the texts, whatever stands between its groups: what the guard on card numbers compares with. */
  readonly runs: Set<string>;
  /** Whether nothing was added. */
  readonly empty: boolean;
  /** A result, a passage or any other data: its values and its field names. */
  add(value: JsonValue): void;
  addText(text: string): void;
}

type Sets = Omit<Evidence, 'add' | 'addText' | 'empty'>;

function addWord(sets: Sets, word: string): void {
  const plain = comparable(word);
  sets.words.add(word).add(plain);
  for (const base of basesOf(plain)) if (base.length >= 3) sets.stems.add(base);
}

/** The words of the names of a month or of a weekday. They are the same for every date, and are folded once. */
const NAME_WORDS = new Map<readonly string[], readonly string[]>();
function wordsOfNames(names: readonly string[]): readonly string[] {
  const known = NAME_WORDS.get(names);
  if (known !== undefined) return known;
  const words = names.flatMap((name) => wordsOf(name));
  // Only the fixed lists of names are kept: a list made for one call would be kept for nothing.
  if (names.length > 0) NAME_WORDS.set(names, words);
  return words;
}

/**
 * A date in every form somebody may write it who leaves the year or the day out, with the names of its month and of its
 * weekday. A form that was added before adds nothing, and is not gone through again: a result may hold tens of thousands of dates.
 */
function addDate(sets: Sets, form: string, seen: Set<string>): void {
  if (seen.has(form)) return;
  seen.add(form);
  const [first = '', second = '', third] = form.split('-');
  if (third === undefined) {
    sets.dates.add(form);
    const month = first.length === 4 ? second : first;
    for (const word of wordsOfNames(shorterForms(`0000-${month}-01`).monthNames)) addWord(sets, word);
    if (first.length === 4) sets.numbers.add(first);
    else sets.days.add(String(Number(second)));
    return;
  }
  const { forms, monthNames, year } = shorterForms(form);
  for (const shorter of forms) sets.dates.add(shorter);
  for (const word of [...wordsOfNames(monthNames), ...wordsOfNames(weekdayNames(form))]) addWord(sets, word);
  sets.numbers.add(year);
  sets.days.add(String(Number(third)));
}

function collect(sets: Sets, item: Item, seen: Set<string>): void {
  if (item.kind === 'link') sets.links.add(item.value);
  else if (item.kind === 'date') for (const form of item.forms) addDate(sets, form, seen);
  else if (item.kind === 'time') sets.times.add(item.value);
  else if (item.kind === 'identifier') sets.tokens.add(item.value);
  else if (item.kind === 'word') addWord(sets, item.value);
  else if (item.kind === 'digits') {
    sets.digits.add(item.digits);
    if (item.value !== undefined) sets.numbers.add(item.value).size > 0 && sets.positives.add(item.value);
  } else {
    sets.numbers.add(item.value);
    (item.negative ? sets.negatives : sets.positives).add(item.value);
    if (item.percent) sets.percents.add(item.value);
  }
}

function addCount(sets: Sets, names: readonly string[], length: number): void {
  for (const name of names) {
    const key = singular(name);
    sets.counts.set(key, (sets.counts.get(key) ?? new Set<string>()).add(String(length)));
  }
}

export function createEvidence(): Evidence {
  const sets: Sets = {
    numbers: new Set(), negatives: new Set(), positives: new Set(), percents: new Set(), dates: new Set(), days: new Set(), times: new Set(), words: new Set(), stems: new Set(), digits: new Set(), tokens: new Set(), links: new Set(), counts: new Map(), runs: new Set(),
  };
  let added = 0;
  const seen = new Set<string>();
  const addText = (text: string): void => {
    added += 1;
    for (const run of digitRuns(text)) sets.runs.add(run.digits);
    for (const word of wordsOf(text)) addWord(sets, word);
    for (const item of read(text).items) collect(sets, item, seen);
  };
  const add = (value: JsonValue, names: readonly string[], depth: number): void => {
    if (typeof value === 'string') addText(value);
    else if (typeof value === 'number') {
      added += 1;
      const canonical = canonicalOf(value);
      if (canonical !== undefined) sets.numbers.add(canonical);
      if (canonical !== undefined) (value < 0 ? sets.negatives : sets.positives).add(canonical);
    } else if (Array.isArray(value)) {
      added += 1;
      addCount(sets, names, value.length);
      if (depth < MAX_DEPTH) for (const item of value) add(item as JsonValue, names, depth + 1);
    } else if (typeof value === 'object' && value !== null && depth < MAX_DEPTH) {
      for (const [key, item] of Object.entries(value)) {
        const words = wordsOf(humanise(key));
        added += 1;
        for (const word of words) addWord(sets, word);
        add(item as JsonValue, words, depth + 1);
      }
    }
  };
  return { ...sets, add: (value) => add(value, UNNAMED, 0), addText, get empty() { return added === 0; } };
}

/** An address without the slashes at its end. Walked from its end: a pattern would begin at every one of a long row of them. */
function withoutSlashes(link: string): string {
  let end = link.length;
  while (end > 0 && link[end - 1] === '/') end -= 1;
  return link.slice(0, end);
}

/** Whether a link of an answer is one the evidence holds: the same address, or one that only adds or drops a trailing slash, or leaves the scheme out. */
export function knowsLink(evidence: Evidence, link: string): boolean {
  const plain = withoutSlashes(fold(link));
  return [...evidence.links].map(withoutSlashes).some((known) => known === plain || known.replace(/^https?:\/\//, '') === plain);
}

/** Whether the evidence holds a word, lower case: itself, or a plain form of it. */
export function knowsWord(evidence: Evidence, word: string): boolean {
  const plain = comparable(word);
  if (evidence.words.has(word) || evidence.words.has(plain) || evidence.stems.has(plain)) return true;
  return basesOf(plain).some((base) => evidence.words.has(base) || evidence.stems.has(base));
}
