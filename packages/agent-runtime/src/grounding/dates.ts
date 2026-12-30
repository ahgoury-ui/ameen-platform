/** Dates and times in several written forms, each as one comparable form: `2027-01-05`, `01-05` without a year, `2027-01` without a day, `8:05` for a time. */

export const MONTHS: readonly (readonly string[])[] = [
  ['january', 'jan', 'يناير', 'كانون الثاني'], ['february', 'feb', 'فبراير', 'شباط'], ['march', 'mar', 'مارس', 'آذار'], ['april', 'apr', 'أبريل', 'ابريل', 'نيسان'],
  ['may', 'مايو', 'أيار'], ['june', 'jun', 'يونيو', 'حزيران'], ['july', 'jul', 'يوليو', 'تموز'], ['august', 'aug', 'أغسطس', 'اغسطس', 'آب'],
  ['september', 'sep', 'sept', 'سبتمبر', 'أيلول'], ['october', 'oct', 'أكتوبر', 'اكتوبر', 'تشرين الأول'], ['november', 'nov', 'نوفمبر', 'تشرين الثاني'], ['december', 'dec', 'ديسمبر', 'كانون الأول'],
];
const MONTH_OF = new Map(MONTHS.flatMap((names, index) => names.map((name) => [name, index + 1] as const)));
const NAME = `(${[...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|')})\\.?`;

const two = (value: number): string => String(value).padStart(2, '0');
const year = (written: string): number => (written.length <= 2 ? 2000 + Number(written) : Number(written));
const real = (month: number, day: number): boolean => month >= 1 && month <= 12 && day >= 1 && day <= 31;

export interface Found {
  readonly index: number;
  readonly length: number;
  /** The length of the date itself, where a time of day was written straight after it. */
  readonly dateLength?: number;
  /** The forms the text may mean. A numeric date gives both orders of day and month when both are possible. */
  readonly forms: readonly string[];
}

type Reader = (match: RegExpMatchArray) => readonly string[];

const FORMS: readonly (readonly [RegExp, Reader])[] = [
  [/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)(?<tail>[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/gu, ([, y = '', m = '', d = '']) => (real(Number(m), Number(d)) ? [`${y}-${two(Number(m))}-${two(Number(d))}`] : [])],
  [/(?<!\d)(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})(?!\d)/gu, ([, a = '', b = '', y = '']) => [[Number(b), Number(a)], [Number(a), Number(b)]].filter(([m = 0, d = 0]) => real(m, d)).map(([m = 0, d = 0]) => `${year(y)}-${two(m)}-${two(d)}`)],
  [new RegExp(`(?<![\\p{L}\\d])(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${NAME}(?:,? (\\d{4}))?(?![\\p{L}])`, 'giu'), ([, d = '', name = '', y]) => dayForms(y, MONTH_OF.get(name.toLowerCase()), Number(d))],
  [new RegExp(`(?<![\\p{L}])${NAME} (\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,? (\\d{4}))?`, 'giu'), ([, name = '', d = '', y]) => dayForms(y, MONTH_OF.get(name.toLowerCase()), Number(d))],
  [new RegExp(`(?<![\\p{L}])${NAME},? (\\d{4})(?!\\d)`, 'giu'), ([, name = '', y = '']) => [`${y}-${two(MONTH_OF.get(name.toLowerCase()) ?? 0)}`]],
];

function dayForms(y: string | undefined, month: number | undefined, day: number): string[] {
  if (month === undefined || !real(month, day)) return [];
  return [y === undefined ? `${two(month)}-${two(day)}` : `${y}-${two(month)}-${two(day)}`];
}

/** A text with spaces where the given places are. The places stand in their order and apart; the text is put together once. */
export function blanked(text: string, places: readonly { readonly index: number; readonly length: number }[]): string {
  const parts: string[] = [];
  let from = 0;
  for (const { index, length } of places) {
    parts.push(text.slice(from, index), ' '.repeat(length));
    from = index + length;
  }
  return parts.join('') + text.slice(from);
}

/** The dates a text holds, most exact form first. A later form does not read what an earlier one has taken. */
export function datesIn(text: string): Found[] {
  const found: Found[] = [];
  let rest = text;
  for (const [pattern, read] of FORMS) {
    const before = found.length;
    for (const match of rest.matchAll(pattern)) {
      const forms = read(match);
      const tail = match.groups?.['tail']?.length ?? 0;
      if (forms.length > 0) found.push({ index: match.index, length: match[0].length, forms, ...(tail > 0 ? { dateLength: match[0].length - tail } : {}) });
    }
    // What an earlier form took is blank already: only what this one found is taken out, in one pass.
    rest = blanked(rest, found.slice(before));
  }
  return found;
}

const two24 = (hour: number, minutes: string): string => `${hour}:${minutes}`;
const NOT_GLUED = String.raw`(?<![\p{L}\p{N}:.,/])`;
/** `7am`, `7 pm`, `7:30 p.m.`, `7 م`: an hour of twelve with the half of the day it lies in. */
const MERIDIEM = new RegExp(`${NOT_GLUED}(\\d{1,2})(?::(\\d{2}))?(?::\\d{2})?[ ]?(a\\.m\\.?|p\\.m\\.?|am|pm|صباح\u064B?ا\u064B?|مساء\u064B?|ص|م)(?![\\p{L}\\p{M}\\p{N}])`, 'giu');
const CLOCK = new RegExp(`${NOT_GLUED}(\\d{1,2}):(\\d{2})(?::\\d{2})?(?![\\p{L}\\p{N}:]|[.,/]\\d)`, 'gu');

/** Times of day on the clock of twenty-four hours, as `8:05` and `19:30`: `7:30 pm` is not `7:30`. */
export function timesIn(text: string): Found[] {
  const found: Found[] = [];
  let rest = text;
  for (const match of rest.matchAll(MERIDIEM)) {
    const [, h = '', m = '00', half = ''] = match;
    if (Number(h) < 1 || Number(h) > 12 || Number(m) > 59) continue;
    const late = /^(?:p|م)/iu.test(half);
    found.push({ index: match.index, length: match[0].length, forms: [two24((Number(h) % 12) + (late ? 12 : 0), m)] });
  }
  rest = blanked(rest, found);
  for (const match of rest.matchAll(CLOCK)) {
    const [, h = '', m = ''] = match;
    if (Number(h) < 24 && Number(m) < 60) found.push({ index: match.index, length: match[0].length, forms: [two24(Number(h), m)] });
  }
  return found;
}

/** Every form a full date may be written in by somebody who leaves the year or the day out, and the names of its month. */
export function shorterForms(full: string): { readonly forms: readonly string[]; readonly monthNames: readonly string[]; readonly year: string } {
  const [y = '', m = '', d = ''] = full.split('-');
  return { forms: [full, `${m}-${d}`, `${y}-${m}`], monthNames: MONTHS[Number(m) - 1] ?? [], year: y };
}

/** Weekday names, Sunday first. */
export const WEEKDAYS: readonly (readonly string[])[] = [
  ['sunday', 'sun', 'الأحد'], ['monday', 'mon', 'الاثنين', 'الإثنين'], ['tuesday', 'tue', 'tues', 'الثلاثاء'], ['wednesday', 'wed', 'الأربعاء'],
  ['thursday', 'thu', 'thur', 'thurs', 'الخميس'], ['friday', 'fri', 'الجمعة'], ['saturday', 'sat', 'السبت'],
];

/** The names of the weekday a full date falls on. */
export function weekdayNames(full: string): readonly string[] {
  const [y = 0, m = 0, d = 0] = full.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? [];
}
