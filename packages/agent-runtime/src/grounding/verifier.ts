/**
 * The grounding check. It fails closed: an answer is read into links, dates, times, numbers,
 * identifiers and words, and each of them must be found in the evidence of the turn. Only words on
 * a closed list of wording that carries no figure pass without the evidence. What the reader cannot
 * classify is an identifier and must stand in the evidence as written. The guide lists what stays
 * open: a true value under the wrong label, and claims that hold no value at all.
 */
import { knowsLink, knowsWord, type Evidence } from './evidence.js';
import type { DigitsItem, Item, NumberItem, WordItem } from './forms.js';
import { hundredth } from './numbers.js';
import { read, type Reading } from './reader.js';
import { isSafe, singular } from './wording.js';

export interface Ungrounded {
  readonly kind: 'number' | 'date' | 'time' | 'link' | 'name' | 'word' | 'identifier';
  readonly value: string;
}

export interface Verdict {
  readonly grounded: boolean;
  readonly problems: readonly Ungrounded[];
}

/** Words written with a capital wherever they stand. */
const ALWAYS = new Set(['i', 'ok']);

function opensSentence(text: string, index: number): boolean {
  const before = text.slice(0, index).replace(/[ \t"'“‘(*_#>•-]+$/u, '');
  return before === '' || /[.!?:؟\n]$/u.test(before);
}

/** A count of a list is grounded only beside a word of the list's name: `Orders: 2`, `2 orders`. */
function isCount(item: NumberItem, at: number, reading: Reading, evidence: Evidence): boolean {
  const [before, after] = [reading.items[at - 1], reading.items[at + 1]];
  const counted = (word: Item | undefined, between: string, allowed: RegExp): boolean =>
    word?.kind === 'word' && allowed.test(between) && evidence.counts.get(singular(word.value))?.has(item.value) === true;
  const label = before === undefined ? '' : reading.text.slice(before.index + before.raw.length, item.index);
  const noun = after === undefined ? '' : reading.text.slice(item.index + item.raw.length, after.index);
  return counted(before, label, /^: ?$/) || counted(after, noun, /^ $/);
}

function knowsNumber(item: NumberItem, at: number, reading: Reading, evidence: Evidence): boolean {
  const among = (set: ReadonlySet<string>): boolean => set.has(item.value) || (item.percent && set.has(hundredth(item.value)));
  // A debit may be told as an amount; an amount may not be told as a debit.
  if (item.negative) return among(evidence.negatives);
  if (among(evidence.numbers) || (item.ordinal && evidence.days.has(item.value))) return true;
  // The evidence said the very word: "one moment", "the first".
  if (item.words.length === 1 && evidence.words.has(item.words[0] as string)) return true;
  if (/^\d{7,}$/.test(item.value) && evidence.digits.has(item.value)) return true;
  return !item.percent && isCount(item, at, reading, evidence);
}

function knowsDigits(item: DigitsItem, evidence: Evidence): boolean {
  if (item.value !== undefined && evidence.numbers.has(item.value)) return true;
  return evidence.digits.has(item.digits) || evidence.tokens.has(item.digits) || (!item.digits.startsWith('0') && evidence.numbers.has(item.digits));
}

/** A word must be in the evidence or be safe wording. Written with a capital inside a sentence it is a name, and only the evidence may give a name. */
function checkWord(item: WordItem, reading: Reading, evidence: Evidence): Ungrounded | undefined {
  if (item.need === 'exact' ? evidence.words.has(item.value) : knowsWord(evidence, item.value)) return undefined;
  const named = item.capital && !ALWAYS.has(item.value) && !opensSentence(reading.text, item.index);
  if (item.need === 'any' && !named && isSafe(item.value)) return undefined;
  return { kind: item.capital ? 'name' : 'word', value: item.raw };
}

function check(item: Item, at: number, reading: Reading, evidence: Evidence): Ungrounded | undefined {
  const problem = (kind: Ungrounded['kind']): Ungrounded => ({ kind, value: item.raw });
  switch (item.kind) {
    case 'link': return knowsLink(evidence, item.value) ? undefined : problem('link');
    case 'date': return item.forms.some((form) => evidence.dates.has(form)) ? undefined : problem('date');
    case 'time': return evidence.times.has(item.value) ? undefined : problem('time');
    case 'number': return knowsNumber(item, at, reading, evidence) ? undefined : problem('number');
    case 'digits': return knowsDigits(item, evidence) ? undefined : problem('number');
    case 'identifier': return evidence.tokens.has(item.value) || (/^\d+$/.test(item.value) && evidence.digits.has(item.value)) ? undefined : problem('identifier');
    default: return checkWord(item, reading, evidence);
  }
}

/** Characters that are not seen, and numerals that are no decimal digits: neither can be compared, so neither may be sent. */
function unreadable(answer: string): Ungrounded[] {
  const text = answer.normalize('NFKC');
  const hidden = /\p{Cf}/u.exec(text);
  const numerals = text.match(/[\p{No}\p{Nl}]+/gu) ?? [];
  return [...(hidden === null ? [] : [{ kind: 'word', value: `U+${(hidden[0].codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}` } as const]), ...numerals.map((value) => ({ kind: 'number', value }) as const)];
}

/** Whether everything in an answer traces to the evidence or is safe wording. */
export function verifyGrounding(answer: string, evidence: Evidence): Verdict {
  const reading = read(answer);
  const problems = [...unreadable(answer), ...reading.items.flatMap((item, at) => check(item, at, reading, evidence) ?? [])];
  return { grounded: problems.length === 0, problems };
}
