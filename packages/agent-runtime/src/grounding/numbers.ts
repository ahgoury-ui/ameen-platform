/** One form for a number however it is written: digits of several scripts, separators, signs, percentages, and numbers in words. */

/** `12,500.00`, `12500` and `-12500.0` are all `12500`. Text that is no number gives `undefined`. */
export function canonicalNumber(written: string): string | undefined {
  const plain = written.replace(/[,٬'\s\u00a0]/g, '').replace('٫', '.').replace(/^[-+−]/, '');
  if (!/^\d+(\.\d+)?$/.test(plain)) return undefined;
  const [whole = '0', fraction = ''] = plain.split('.');
  const digits = whole.replace(/^0+(?=\d)/, '');
  const rest = fraction.replace(/0+$/, '');
  return rest === '' ? digits : `${digits}.${rest}`;
}

/** A JSON number in the same form, without its sign: an amount that left an account is still that amount. */
export function canonicalOf(value: number): string | undefined {
  if (!Number.isFinite(value)) return undefined;
  return canonicalNumber(Math.abs(value).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 }));
}

/** A canonical number divided by a hundred, exactly: what `2.5%` is as a share. */
export function hundredth(canonical: string): string {
  const [whole = '0', fraction = ''] = canonical.split('.');
  const padded = whole.padStart(3, '0');
  return canonicalNumber(`${padded.slice(0, -2)}.${padded.slice(-2)}${fraction}`) as string;
}

/** Digits with thousands separated by commas, and a decimal point. Letters before or after do not hide them. */
export const NUMBER = /\d{1,3}(?:[,٬]\d{3})+(?:[.٫]\d+)?|\d+(?:[.٫]\d+)?/gu;
/** Seven digits or more in groups, as telephone and reference numbers are written. */
export const DIGIT_RUN = /\+?\d[\d ()\u00a0-]{5,}\d/gu;

const UNITS: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Readonly<Record<string, number>> = { hundred: 100, thousand: 1000, million: 1_000_000, billion: 1_000_000_000 };
const WORD = `(?:${[...Object.keys(UNITS), ...Object.keys(SCALES)].join('|')})`;
const ENGLISH = new RegExp(`\\b${WORD}(?:(?:[ -]| and )${WORD})*\\b`, 'giu');

function englishValue(words: readonly string[]): number {
  let total = 0;
  let current = 0;
  for (const word of words) {
    if (word in UNITS) current += UNITS[word] as number;
    else if (word === 'hundred') current = (current || 1) * 100;
    else if (word in SCALES) {
      total += (current || 1) * (SCALES[word] as number);
      current = 0;
    }
  }
  return total + current;
}

const ARABIC_UNITS: Readonly<Record<string, number>> = {
  صفر: 0, واحد: 1, واحدة: 1, اثنان: 2, اثنين: 2, اثنتان: 2, اثنتين: 2, ثلاثة: 3, ثلاث: 3, أربعة: 4, أربع: 4, اربعة: 4, اربع: 4, خمسة: 5, خمس: 5, ستة: 6, ست: 6, سبعة: 7, سبع: 7,
  ثمانية: 8, ثماني: 8, ثمان: 8, تسعة: 9, تسع: 9, عشرة: 10, عشر: 10, أحد: 1, احد: 1, إحدى: 1, احدى: 1, اثنا: 2, اثني: 2, اثنتا: 2,
  عشرون: 20, عشرين: 20, ثلاثون: 30, ثلاثين: 30, أربعون: 40, أربعين: 40, اربعون: 40, اربعين: 40, خمسون: 50, خمسين: 50, ستون: 60, ستين: 60, سبعون: 70, سبعين: 70,
  ثمانون: 80, ثمانين: 80, تسعون: 90, تسعين: 90, مئة: 100, مائة: 100, مئتان: 200, مئتين: 200, مائتان: 200, مائتين: 200,
  ثلاثمئة: 300, ثلاثمائة: 300, أربعمئة: 400, أربعمائة: 400, اربعمئة: 400, اربعمائة: 400, خمسمئة: 500, خمسمائة: 500, ستمئة: 600, ستمائة: 600, سبعمئة: 700, سبعمائة: 700,
  ثمانمئة: 800, ثمانمائة: 800, تسعمئة: 900, تسعمائة: 900,
};
const ARABIC_SCALES: Readonly<Record<string, number>> = { ألف: 1000, الف: 1000, آلاف: 1000, الاف: 1000, ألفان: 2000, ألفين: 2000, الفان: 2000, الفين: 2000, مليون: 1_000_000, ملايين: 1_000_000, مليونان: 2_000_000, مليونين: 2_000_000, مليار: 1_000_000_000 };
const ARABIC_WORD = `و?(?:${[...Object.keys(ARABIC_UNITS), ...Object.keys(ARABIC_SCALES)].sort((a, b) => b.length - a.length).join('|')})`;
const ARABIC = new RegExp(`(?<![\\p{L}])${ARABIC_WORD}(?: ${ARABIC_WORD})*(?![\\p{L}])`, 'gu');

function arabicValue(words: readonly string[]): number {
  let total = 0;
  let current = 0;
  for (const written of words) {
    const word = written in ARABIC_UNITS || written in ARABIC_SCALES ? written : written.replace(/^و/, '');
    if (word in ARABIC_UNITS) current += ARABIC_UNITS[word] as number;
    else if (word in ARABIC_SCALES) {
      const scale = ARABIC_SCALES[word] as number;
      // "two thousand" is one word; a number before "thousand" multiplies it.
      total += scale === 2000 || scale === 2_000_000 ? scale : (current || 1) * scale;
      if (scale !== 2000 && scale !== 2_000_000) current = 0;
    }
  }
  return total + current;
}

export interface WordNumber {
  readonly index: number;
  readonly length: number;
  readonly value: number;
}

/** Numbers written in English or Arabic words. A lone "one" says too little to be a figure and is left out. */
export function numbersInWords(text: string): WordNumber[] {
  const found: WordNumber[] = [];
  for (const match of text.matchAll(ENGLISH)) {
    const words = match[0].toLowerCase().split(/[ -]/).filter((word) => word !== 'and' && word !== '');
    if (words.length === 1 && words[0] === 'one') continue;
    found.push({ index: match.index, length: match[0].length, value: englishValue(words) });
  }
  for (const match of text.matchAll(ARABIC)) {
    const words = match[0].split(' ');
    if (words.length === 1 && ARABIC_UNITS[(words[0] as string).replace(/^و/, '')] === 1) continue;
    found.push({ index: match.index, length: match[0].length, value: arabicValue(words) });
  }
  return found;
}
