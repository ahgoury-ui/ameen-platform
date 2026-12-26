/**
 * Brings what stands on a line, from left to right, into the order it is read in. A PDF knows where
 * each letter stands and not which comes first: of Arabic that is the last one, and of a number
 * within it the first.
 */
import { unshaped } from '../packed/package.js';

const RIGHT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;
const ARABIC_DIGIT = /[\u0660-\u0669\u06f0-\u06f9]/;
const MIRRORED: Readonly<Record<string, string>> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };
type Kind = 'right' | 'left' | 'number' | 'arabic_number' | 'other';

function kindOf(sign: string): Kind {
  if (ARABIC_DIGIT.test(sign)) return 'arabic_number';
  if (/\p{Nd}/u.test(sign)) return 'number';
  if (RIGHT.test(sign) && !/^[\u060c\u061b\u066a-\u066c]/.test(sign)) return 'right';
  return /\p{L}/u.test(sign) ? 'left' : 'other';
}

/** Letters written from the right less those written from the left. Above zero, the line is read from the right. */
export function leaning(text: string): number {
  let sum = 0;
  for (const sign of text) {
    const kind = kindOf(sign);
    sum += kind === 'right' ? 1 : kind === 'left' ? -1 : 0;
  }
  return sum;
}

/** Whether between two signs of a run that is read from the left what stands there belongs to it. */
function joins(from: Kind, to: Kind, between: string, latin: boolean): boolean {
  if (from === 'left' || to === 'left' || latin) return from !== 'arabic_number' && to !== 'arabic_number';
  if (from !== to) return between === '';
  return between === '' || (from === 'number' ? /^[.,:/+\-\u2013]$/ : /^[.,:/\u066b\u066c\u060c]$/).test(between);
}

/** The runs that are read from the left within a line that is read from the right. */
function runsOf(signs: readonly string[], kinds: readonly Kind[]): readonly (readonly [from: number, to: number])[] {
  const runs: [number, number][] = [];
  let [start, last, latin] = [-1, -1, false];
  const end = (): void => {
    if (start >= 0) runs.push([start, last]);
    [start, last, latin] = [-1, -1, false];
  };
  for (const [index, kind] of kinds.entries()) {
    if (kind === 'right') end();
    if (kind === 'right' || kind === 'other') continue;
    if (start >= 0 && !joins(kinds[last] as Kind, kind, signs.slice(last + 1, index).join(''), latin)) end();
    if (start < 0) start = index;
    last = index;
    latin ||= kind === 'left';
  }
  end();
  // The sign of a part in a hundred, or of money, goes with its number.
  return runs.map(([from, to]) => (kinds[from] === 'left' || kinds[from] === 'arabic_number' ? [from, to] : [/[$€£]/.test(signs[from - 1] ?? '') ? from - 1 : from, /[%$€£°]/.test(signs[to + 1] ?? '') ? to + 1 : to]));
}

const isBalanced = (signs: readonly string[]): boolean => {
  let open = 0;
  for (const sign of signs) {
    if (sign === '(' || sign === '[') open += 1;
    if (sign === ')' || sign === ']') open -= 1;
    if (open < 0) return false;
  }
  return open === 0;
};

/** `signs`: from left to right, each with its marks. `fromRight`: how the text around it is read. */
export function logical(signs: readonly string[], fromRight: boolean): string {
  if (!signs.some((sign) => RIGHT.test(sign))) return signs.join('');
  const kinds = signs.map(kindOf);
  const turned: string[] = [];
  if (fromRight) {
    const left = runsOf(signs, kinds);
    let rest = signs.length - 1;
    for (const [from, to] of [...left].reverse()) {
      for (; rest > to; rest -= 1) turned.push(signs[rest] as string);
      turned.push(...signs.slice(from, to + 1).map((sign) => (MIRRORED[sign] === undefined ? sign : `\u0000${sign}`)));
      rest = from - 1;
    }
    for (; rest >= 0; rest -= 1) turned.push(signs[rest] as string);
  } else {
    // Words of Arabic in a line of another writing: each row of them is turned by itself.
    for (let index = 0; index < signs.length;) {
      let end = index;
      if (kinds[index] === 'right') for (let next = index; next < signs.length && kinds[next] !== 'left'; next += 1) if (kinds[next] === 'right') end = next;
      if (end > index) turned.push(...logicalSigns(signs.slice(index, end + 1)));
      else turned.push(signs[index] as string);
      index = end + 1;
    }
  }
  // Which way a bracket is told to open differs between the programs that write PDF. The way in which each that opens also closes is the right one.
  const mirrored = fromRight ? turned.map((sign) => MIRRORED[sign] ?? sign) : turned;
  const plain = (row: readonly string[]): string[] => row.map((sign) => sign.replace('\u0000', ''));
  const chosen = isBalanced(plain(mirrored)) || !isBalanced(plain(turned)) ? mirrored : turned;
  return unshaped(plain(chosen).join(''));
}

const logicalSigns = (signs: readonly string[]): string[] => [logical(signs, true)];
