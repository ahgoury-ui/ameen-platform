/**
 * The figures of a text, whichever way it says them: written (`1,250.00`, `2026-12-31`, `DS-20417`)
 * or as it is spoken (`1250`, `31 December 2026`, `D S, 2 0 4 1 7`). It knows nothing of how the
 * spoken form is made, so that the two can be held against each other.
 */
const MONTHS: ReadonlyMap<string, string> = new Map(['en', 'ar'].flatMap((language) => {
  const name = new Intl.DateTimeFormat(`${language}-u-nu-latn`, { month: 'long', timeZone: 'UTC' });
  return Array.from({ length: 12 }, (_none, index) => [name.format(Date.UTC(2026, index, 1)).toLowerCase(), String(index + 1).padStart(2, '0')] as const);
}));
const IN_WORDS = new RegExp(`(?<!\\d)(\\d{1,2}) (${[...MONTHS.keys()].join('|')}) (\\d{4})(?!\\d)`, 'giu');
const ARABIC_ZEROS = [0x0660, 0x06f0];

const latin = (text: string): string => text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  .replace(/[\u0660-\u0669\u06f0-\u06f9]/gu, (digit) => String((digit.codePointAt(0) as number) - (ARABIC_ZEROS.findLast((zero) => zero <= (digit.codePointAt(0) as number)) as number)))
  .replace(/\u066b/gu, '.').replace(/\u066c/gu, ',');

function plainNumber(written: string): string {
  const number = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(written) ? written.replaceAll(',', '') : written;
  // Zeros at the end of the decimals say nothing. They are taken as one run, from its beginning.
  return /\.\d*$/.test(number) ? number.replace(/(?<!0)0+$/, '').replace(/\.$/, '') : number;
}

/** Every figure in the order it stands there: dates, times and numbers, each in one spelling. An address of the web is not looked into. */
export function figuresOf(text: string): string[] {
  const written = latin(text)
    .replace(/https?:\/\/\S+/giu, ' ')
    .replace(IN_WORDS, (_whole, day: string, month: string, year: string) => `${year}-${MONTHS.get(month.toLowerCase())}-${day.padStart(2, '0')}`)
    // Digits said one by one.
    .replace(/(?<![\d.,:/-])\d(?: \d)+(?![\d:/-]|[.,]\d)/gu, (run) => run.replaceAll(' ', ''));
  const found: string[] = [];
  for (const [one] of written.matchAll(/\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?|\d+(?:[.,]\d+)*/gu)) {
    found.push(/^\d{4}-\d{2}-\d{2}$/.test(one) ? one : one.includes(':') ? one.replace(/^(\d{1,2}:\d{2}):00(?:\.0+)?$/, '$1') : plainNumber(one));
  }
  return found;
}
