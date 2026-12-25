/** Numbers written in words, English and Arabic: closed lists, read by value. */
import { arabicFold } from './arabic.js';

type Kind = 'zero' | 'unit' | 'teen' | 'tens' | 'hundred' | 'scale' | 'dual';
export interface NumberWord {
  readonly value: number;
  readonly kind: Kind;
  /** `third`, not `three`. Nothing follows it in a number. */
  readonly ordinal?: boolean;
}
export interface Phrase {
  /** How many of the words given belong to the number. */
  readonly used: number;
  readonly value: number;
  readonly ordinal: boolean;
}

function table(kind: Kind, words: string, values: readonly number[], ordinal = false): [string, NumberWord][] {
  return words.split(' ').flatMap((group, index) => group.split('|').map((word) => [arabicFold(word), { value: values[index] as number, kind, ...(ordinal ? { ordinal } : {}) }] as [string, NumberWord]));
}
const ONES = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const TEENS = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
const TENS = [20, 30, 40, 50, 60, 70, 80, 90];
const SCALES = [1000, 1_000_000, 1_000_000_000, 1_000_000_000_000];

const ENGLISH = new Map<string, NumberWord>([
  ...table('zero', 'zero', [0]),
  ...table('unit', 'one two three four five six seven eight nine', ONES),
  ...table('teen', 'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen', TEENS),
  ...table('tens', 'twenty thirty forty|fourty fifty sixty seventy eighty ninety', TENS),
  ...table('hundred', 'hundred', [100]),
  ...table('scale', 'thousand million billion trillion', SCALES),
  ...table('unit', 'first second third fourth fifth sixth seventh eighth ninth', ONES, true),
  ...table('teen', 'tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth', TEENS, true),
  ...table('tens', 'twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth', TENS, true),
]);

const ARABIC = new Map<string, NumberWord>([
  ...table('zero', 'صفر', [0]),
  ...table('unit', 'واحد|واحدة|أحد|إحدى اثنان|اثنين|اثنتان|اثنتين|اثنا|اثني|اثنتا|اثنتي ثلاثة|ثلاث أربعة|أربع خمسة|خمس ستة|ست سبعة|سبع ثمانية|ثماني|ثمان تسعة|تسع', ONES),
  ...table('teen', 'عشرة|عشر', [10]),
  ...table('tens', 'عشرون|عشرين ثلاثون|ثلاثين أربعون|أربعين خمسون|خمسين ستون|ستين سبعون|سبعين ثمانون|ثمانين تسعون|تسعين', TENS),
  ...table('tens', 'مئتان|مئتين|مئتا|مئتي|مائتان|مائتين|مائتا|مائتي ثلاثمئة|ثلاثمائة أربعمئة|أربعمائة خمسمئة|خمسمائة ستمئة|ستمائة سبعمئة|سبعمائة ثمانمئة|ثمانمائة تسعمئة|تسعمائة', [200, 300, 400, 500, 600, 700, 800, 900]),
  ...table('hundred', 'مئة|مائة|مئات', [100]),
  ...table('scale', 'ألف|آلاف|ألوف مليون|ملايين مليار|مليارات|بليون', SCALES),
  ...table('dual', 'ألفان|ألفين|ألفا|ألفي مليونان|مليونين|مليونا|مليوني ملياران|مليارين|مليارا|ملياري', [2000, 2_000_000, 2_000_000_000]),
  ...table('unit', 'أول|أولى ثاني|ثانية ثالث|ثالثة رابع|رابعة خامس|خامسة سادس|سادسة سابع|سابعة ثامن|ثامنة تاسع|تاسعة', ONES, true),
  ...table('teen', 'عاشر|عاشرة', [10], true),
]);

/** Powers of ten that a word after digits stands for: `2 million`, `3 آلاف`. */
const POWERS = new Map<string, number>([
  ...'hundred:2 thousand:3 lakh:5 lakhs:5 million:6 mn:6 mio:6 crore:7 crores:7 billion:9 bn:9 trillion:12'.split(' ').map((pair) => pair.split(':')).map(([word = '', power]) => [word, Number(power)] as const),
  ...([['مئة|مائة', 2], ['ألف|آلاف', 3], ['مليون|ملايين', 6], ['مليار|مليارات|بليون', 9]] as const).flatMap(([words, power]) => words.split('|').map((word) => [arabicFold(word), power] as const)),
]);

export const englishNumber = (word: string): NumberWord | undefined => ENGLISH.get(word);
/** A folded Arabic word as it stands, without taking a particle off it. */
export const arabicNumber = (folded: string): NumberWord | undefined => ARABIC.get(folded);
/** The power of ten of a magnitude word, lower case or folded. */
export const powerOf = (word: string): number | undefined => POWERS.get(word);

type Before = Kind | 'none' | 'end';
/** What an English number word may follow. */
const FOLLOWS: Readonly<Record<Kind, readonly Before[]>> = {
  zero: ['none'], unit: ['none', 'tens', 'hundred', 'scale'], teen: ['none', 'hundred', 'scale'], tens: ['none', 'hundred', 'scale'],
  hundred: ['none', 'unit'], scale: ['none', 'unit', 'teen', 'tens', 'hundred'], dual: [],
};

interface Sum {
  total: number;
  current: number;
}

function take(sum: Sum, { kind, value }: NumberWord): void {
  if (kind === 'hundred') sum.current = sum.current >= 1 && sum.current <= 9 ? sum.current * 100 : sum.current + 100;
  else if (kind === 'scale') {
    sum.total += (sum.current || 1) * value;
    sum.current = 0;
  } else if (kind === 'dual') sum.total += value;
  else sum.current += value;
}

/** The number that the first words of a run of words spell, when the first is a number word: `two hundred and five`, `twenty one`. */
export function englishPhrase(words: readonly string[]): Phrase | undefined {
  const sum: Sum = { total: 0, current: 0 };
  let last: Before = 'none';
  let used = 0;
  let ordinal = false;
  for (let at = 0; at < words.length; at += 1) {
    const linked = words[at] === 'and';
    if (linked && last !== 'hundred' && last !== 'scale') break;
    const entry = ENGLISH.get(words[linked ? at + 1 : at] ?? '');
    if (entry === undefined || !FOLLOWS[entry.kind].includes(last) || (linked && entry.kind !== 'unit' && entry.kind !== 'teen' && entry.kind !== 'tens')) break;
    take(sum, entry);
    if (linked) at += 1;
    used = at + 1;
    ordinal = entry.ordinal === true;
    last = ordinal || entry.kind === 'zero' ? 'end' : entry.kind;
  }
  return used === 0 ? undefined : { used, value: sum.total + sum.current, ordinal };
}

/** The same in Arabic. The first word is given as it was found; a later word joins with `و`, as a magnitude, or as the ten of a teen. */
export function arabicPhrase(first: NumberWord, rest: readonly string[]): Phrase {
  const sum: Sum = { total: 0, current: 0 };
  take(sum, first);
  let last = first;
  let used = 1;
  for (const word of rest) {
    if (last.ordinal === true || last.kind === 'zero') break;
    const plain = ARABIC.get(word);
    const entry = plain ?? (word.startsWith('و') ? ARABIC.get(word.slice(1)) : undefined);
    if (entry === undefined) break;
    const joins = plain === undefined || entry.kind === 'scale' || entry.kind === 'dual' || entry.kind === 'hundred' || (entry.kind === 'teen' && last.kind === 'unit');
    if (!joins) break;
    take(sum, entry);
    last = entry;
    used += 1;
  }
  return { used, value: sum.total + sum.current, ordinal: last.ordinal === true };
}
