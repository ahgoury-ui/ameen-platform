/**
 * The grounding check: every number, date, time, link and name in an answer must be found in the
 * evidence of the turn. It reads forms, not meaning: what it cannot recognise as one of these it
 * cannot check. The guide lists what that leaves open.
 */
import { foldDigits } from '../text.js';
import { datesIn, timesIn } from './dates.js';
import { LINK, knowsLink, type Evidence } from './evidence.js';
import { DIGIT_RUN, NUMBER, canonicalNumber, canonicalOf, hundredth, numbersInWords } from './numbers.js';

export interface Ungrounded {
  readonly kind: 'number' | 'date' | 'time' | 'link' | 'name';
  readonly value: string;
}

export interface Verdict {
  readonly grounded: boolean;
  readonly problems: readonly Ungrounded[];
}

/** Words a sentence may begin with in a capital without being a name. */
const OPENERS = new Set(
  ('a an the this that these those it its there here you your yours we our i my me he she they their if when once while after before as at by for from in into of on to with without and but or so then also '
    + 'however please thank thanks sorry yes no not nothing none all both each every any some is are was were be been do does did can could will would shall should may might must have has had let '
    + 'what which who whom whose how where why note summary total result results details below above next first second third last finally currently now today hello hi dear sure certainly okay ok done '
    + 'unfortunately regarding according based overall altogether additionally meanwhile otherwise instead '
    // What a sentence that tells the customer to do something begins with.
    + 'see call track visit contact check use go open click tap reply send ask try wait expect keep make get find read choose select enter type confirm cancel pay view review remember bring take give tell show '
    + 'just only still already soon later per since until because although though whether either neither one two more most many much several few other another such same new old good great welcome').split(' '),
);
/** Words written with a capital wherever they stand. */
const ALWAYS = new Set(['i', 'ok']);
/** A title before a name, in Arabic script, where a name has no capital to know it by. */
const TITLE = /(?<![\p{L}])(?:السيد|السيدة|الأستاذ|الاستاذ|الأستاذة|الدكتور|الدكتورة|الشيخ|الآنسة|العميل|العميلة) ([\p{L}]{2,})/gu;
const CAPITAL = /\p{Lu}[\p{L}\p{M}]*(?:['’-]\p{L}+)*/gu;
const PERCENT = /^\s?(?:%|٪|percent\b|per cent\b|بالمئة|بالمائة|في المئة|في المائة)/iu;
/** `1.` or `2)` at the start of a line: the number of an item, not a figure. */
const LIST_MARK = /(^|\n)[ \t]*(?:[-*•][ \t]*)?\d{1,2}[.)](?=[ \t])/gu;
/** `1st`, `3rd`: a place in an order. */
const ORDINAL = /\b\d{1,2}(?:st|nd|rd|th)\b/giu;

const blank = (text: string, index: number, length: number): string => text.slice(0, index) + ' '.repeat(length) + text.slice(index + length);

function knowsNumber(evidence: Evidence, canonical: string, percent: boolean): boolean {
  return evidence.numbers.has(canonical) || (percent && evidence.numbers.has(hundredth(canonical)));
}

/** Links, dates and times: each is checked and then taken out, so that its digits are not read again as numbers. */
function checkForms(text: string, evidence: Evidence, problems: Ungrounded[]): string {
  let rest = text;
  for (const match of rest.matchAll(LINK)) {
    if (!knowsLink(evidence, match[0].replace(/[.,;:!?]+$/, ''))) problems.push({ kind: 'link', value: match[0] });
    rest = blank(rest, match.index, match[0].length);
  }
  for (const { index, length, forms } of datesIn(rest)) {
    if (!forms.some((form) => evidence.dates.has(form))) problems.push({ kind: 'date', value: rest.slice(index, index + length) });
    rest = blank(rest, index, length);
  }
  for (const { index, length, forms } of timesIn(rest)) {
    if (!evidence.times.has(forms[0] as string)) problems.push({ kind: 'time', value: rest.slice(index, index + length) });
    rest = blank(rest, index, length);
  }
  return rest;
}

function checkNumbers(text: string, evidence: Evidence, problems: Ungrounded[]): string {
  let rest = text.replace(LIST_MARK, (mark) => mark.replace(/\d/g, ' ')).replace(ORDINAL, (mark) => ' '.repeat(mark.length));
  for (const match of rest.matchAll(DIGIT_RUN)) {
    const run = match[0].replace(/\D/g, '');
    if (run.length >= 7 && !/^\+?\d+$/.test(match[0]) && (evidence.digits.has(run) || evidence.numbers.has(canonicalNumber(run) ?? ''))) rest = blank(rest, match.index, match[0].length);
  }
  for (const match of rest.matchAll(NUMBER)) {
    const canonical = canonicalNumber(match[0]);
    const percent = PERCENT.test(rest.slice(match.index + match[0].length, match.index + match[0].length + 12));
    if (canonical !== undefined && !knowsNumber(evidence, canonical, percent)) problems.push({ kind: 'number', value: match[0] });
  }
  for (const { index, length, value } of numbersInWords(rest)) {
    const canonical = canonicalOf(value);
    const percent = PERCENT.test(rest.slice(index + length, index + length + 12));
    if (canonical !== undefined && !knowsNumber(evidence, canonical, percent)) problems.push({ kind: 'number', value: rest.slice(index, index + length) });
  }
  return rest;
}

function opensSentence(text: string, index: number): boolean {
  const before = text.slice(0, index).replace(/[ \t"'“‘(*_#>•-]+$/u, '');
  return before === '' || /[.!?:؟\n]$/u.test(before);
}

function checkNames(text: string, evidence: Evidence, problems: Ungrounded[]): void {
  for (const match of text.matchAll(CAPITAL)) {
    const parts = match[0].toLowerCase().split(/['’-]/).filter((part) => part !== '');
    const known = (word: string): boolean => evidence.words.has(word) || ALWAYS.has(word) || /^(s|t|d|m|ll|re|ve)$/.test(word);
    if (parts.every(known)) continue;
    if (opensSentence(text, match.index) && parts.every((word) => known(word) || OPENERS.has(word))) continue;
    problems.push({ kind: 'name', value: match[0] });
  }
  for (const match of text.matchAll(TITLE)) {
    const [, word] = match;
    if (word !== undefined && !evidence.words.has(word.toLowerCase())) problems.push({ kind: 'name', value: word });
  }
}

/** Whether everything checkable in an answer traces to the evidence. */
export function verifyGrounding(answer: string, evidence: Evidence): Verdict {
  const problems: Ungrounded[] = [];
  const text = foldDigits(answer.normalize('NFKC'));
  const afterForms = checkForms(text, evidence, problems);
  const afterNumbers = checkNumbers(afterForms, evidence, problems);
  checkNames(afterNumbers, evidence, problems);
  return { grounded: problems.length === 0, problems };
}
