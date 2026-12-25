/** Dates and times in several written forms, each as one comparable form: `2027-01-05`, `01-05` without a year, `2027-01` without a day, `8:05` for a time. */

const MONTHS: readonly (readonly string[])[] = [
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
  /** The forms the text may mean. A numeric date gives both orders of day and month when both are possible. */
  readonly forms: readonly string[];
}

type Reader = (match: RegExpMatchArray) => readonly string[];

const FORMS: readonly (readonly [RegExp, Reader])[] = [
  [/(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/gu, ([, y = '', m = '', d = '']) => (real(Number(m), Number(d)) ? [`${y}-${two(Number(m))}-${two(Number(d))}`] : [])],
  [/(?<!\d)(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})(?!\d)/gu, ([, a = '', b = '', y = '']) => [[Number(b), Number(a)], [Number(a), Number(b)]].filter(([m = 0, d = 0]) => real(m, d)).map(([m = 0, d = 0]) => `${year(y)}-${two(m)}-${two(d)}`)],
  [new RegExp(`(?<![\\p{L}\\d])(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${NAME}(?:,? (\\d{4}))?(?![\\p{L}])`, 'giu'), ([, d = '', name = '', y]) => dayForms(y, MONTH_OF.get(name.toLowerCase()), Number(d))],
  [new RegExp(`(?<![\\p{L}])${NAME} (\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,? (\\d{4}))?`, 'giu'), ([, name = '', d = '', y]) => dayForms(y, MONTH_OF.get(name.toLowerCase()), Number(d))],
  [new RegExp(`(?<![\\p{L}])${NAME},? (\\d{4})(?!\\d)`, 'giu'), ([, name = '', y = '']) => [`${y}-${two(MONTH_OF.get(name.toLowerCase()) ?? 0)}`]],
];

function dayForms(y: string | undefined, month: number | undefined, day: number): string[] {
  if (month === undefined || !real(month, day)) return [];
  return [y === undefined ? `${two(month)}-${two(day)}` : `${y}-${two(month)}-${two(day)}`];
}

/** The dates a text holds, most exact form first. A later form does not read what an earlier one has taken. */
export function datesIn(text: string): Found[] {
  const found: Found[] = [];
  let rest = text;
  for (const [pattern, read] of FORMS) {
    for (const match of rest.matchAll(pattern)) {
      const forms = read(match);
      if (forms.length > 0) found.push({ index: match.index, length: match[0].length, forms });
    }
    for (const { index, length } of found) rest = rest.slice(0, index) + ' '.repeat(length) + rest.slice(index + length);
  }
  return found;
}

/** Times of day as `8:05`. */
export function timesIn(text: string): Found[] {
  return [...text.matchAll(/(?<![\d:])(\d{1,2}):(\d{2})(?::\d{2})?(?![\d:])/gu)]
    .filter(([, h = '', m = '']) => Number(h) < 24 && Number(m) < 60)
    .map((match) => ({ index: match.index, length: match[0].length, forms: [`${Number(match[1])}:${match[2]}`] }));
}

/** Every form a full date may be written in by somebody who leaves the year or the day out, and the names of its month. */
export function shorterForms(full: string): { readonly forms: readonly string[]; readonly monthNames: readonly string[]; readonly year: string } {
  const [y = '', m = '', d = ''] = full.split('-');
  return { forms: [full, `${m}-${d}`, `${y}-${m}`], monthNames: MONTHS[Number(m) - 1] ?? [], year: y };
}
