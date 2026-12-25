/**
 * The most time a pattern can need on one message, worked out from the pattern alone. The engine
 * tries one way after the other and starts again at every place of the text, so the bound is on
 * everything it could try from every place, in nanoseconds of the machine it was measured on.
 *
 * What keeps the bound near the truth: a word can begin only so often in a text. `card` stands at
 * most at every fourth place, so what follows it is tried a quarter as often as there are places.
 * How this holds, and the measurements, are in decision 0033.
 */

/** The longest text a pattern is counted for. Whoever matches a text cuts it to this. */
export const PATTERN_TEXT_CHARS = 2000;
/** The largest number a repetition may name. */
const MAX_COUNT = 1000;
/** The engine starts at every place, the end among them. */
const PLACES = PATTERN_TEXT_CHARS + 1;

/** What it takes to try one character, by what it is compared with. Measured, with a margin. */
const STEP = { plain: 7, wide: 16, long: 48, property: 80 } as const;
/** The same for a plain character outside a repetition: there is no count to keep, and several are looked at together. */
const LETTER = 4;
/** What it takes to make the pattern ready, which the first message pays for. */
const READY = { pattern: 10_000, part: 500, repetition: 20_000, wide: 40_000, long: 60_000, property: 900_000 } as const;
/** The engine writes a short repetition out. With three such classes and two more characters it takes 50 ms to make ready, with seven it takes seconds. */
const MAX_PROPERTIES = 2;

type Kind = keyof typeof STEP;
type Part =
  /** `is`: the one character it stands for, when that is known. */
  | { readonly type: 'one'; readonly kind: Kind; readonly is?: string; /** Unicode properties in it. */ readonly properties?: number }
  | { readonly type: 'point'; readonly edge: boolean }
  | { readonly type: 'row'; readonly parts: readonly Part[] }
  | { readonly type: 'either'; readonly branches: readonly Part[] }
  | { readonly type: 'many'; readonly body: Part; readonly min: number; readonly max: number };

const ESCAPE = /\\(?:u\{[^}]*\}|u[dD][89abAB]..\\u[dD][c-fC-F]..|u.{4}|x..|c.|[pP]\{[^}]*\}|.)?/suy;
const QUANTIFIER = /(?:[*+?]|\{(\d+)(,?)(\d*)\})\??/y;
/** What stands in a class: an escape, or one character. */
const MEMBER = /\\(?:u\{[^}]*\}|u[dD][89abAB]..\\u[dD][c-fC-F]..|u.{4}|x..|c.|.)|[^\]\\]/gsu;
const CLASS = /\[(?:[^\]\\]|\\.)*\]?/suy;

/** The character, when no other one is equal to it but its own capital or small letter. */
function plainCharacter(char: string): string | undefined {
  const small = char.toLowerCase();
  return /^[ -~]$/.test(char) || (small === char && char.toUpperCase() === char) ? small : undefined;
}

/** The number of a character as it is written, or 0 for an escape that stands for several or for one of ASCII. */
function codeOf(written: string): number {
  const [, braced, pair, plain] = /^\\(?:u\{([^}]*)\}|u(....)\\u....|[ux](.+))$/su.exec(written) ?? [];
  const hex = braced ?? pair ?? plain;
  // For a pair the first half is enough: what it stands for is above every number that is asked about.
  if (hex !== undefined) return pair === undefined ? Number.parseInt(hex, 16) || 0 : 0x10000;
  return written.startsWith('\\') ? 0 : (written.codePointAt(0) as number);
}

/** Ranges of characters, by what they reach over. The engine adds the other form of every letter, and compares with each piece that comes of it. */
function rangesKind(ranges: readonly (readonly [from: number, to: number])[]): Kind {
  const over = (from: number, to: number): boolean => ranges.some(([first, last]) => first <= to && last >= from);
  const span = ranges.reduce((sum, [from, to]) => sum + Math.max(0, to - Math.max(from, 0x80) + 1), 0);
  // From U+0180 to U+02AF the capitals are scattered over the whole table.
  if (span > 256 || over(0x180, 0x2af)) return 'long';
  // Halves of characters: the engine looks at what stands beside them as well.
  return over(0xd800, 0xdfff) ? 'wide' : 'plain';
}

function classKind(source: string): Kind {
  if (/\\p/i.test(source)) return 'property';
  const written = source.slice(source.startsWith('[^') ? 2 : 1).match(MEMBER) ?? [];
  const ranges: (readonly [number, number])[] = [];
  for (let at = 0; at < written.length; at += 1) {
    const from = codeOf(written[at] as string);
    const range = written[at + 1] === '-' && at + 2 < written.length;
    if (range) at += 2;
    ranges.push([from, range ? codeOf(written[at] as string) : from]);
  }
  const kind = rangesKind(ranges);
  // The engine looks a character up in a long list of ranges, and in a short one it compares.
  if (kind === 'long' || (source.match(/[^\0-\x7f]|\\[ux]/gu) ?? []).length > 5) return 'long';
  return kind === 'wide' || source.startsWith('[^') || /\\[DWS]/.test(source) ? 'wide' : 'plain';
}

function escaped(source: string): Part {
  const letter = source[1] ?? '';
  if (letter === 'b' || letter === 'B') return { type: 'point', edge: false };
  if (letter === 'p' || letter === 'P') return { type: 'one', kind: 'property', properties: 1 };
  if (/[DWS]/.test(letter)) return { type: 'one', kind: 'wide' };
  const is = /[^A-Za-z0-9]/.test(letter) ? plainCharacter(letter) : undefined;
  const code = codeOf(source);
  return is === undefined ? { type: 'one', kind: rangesKind([[code, code]]) } : { type: 'one', kind: 'plain', is };
}

/** Reads a pattern. Ends on any text; what is not a pattern the engine itself refuses afterwards. */
class Reader {
  readonly #source: string;
  #at = 0;

  constructor(source: string) {
    this.#source = source;
  }

  #take(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.#at;
    const found = pattern.exec(this.#source);
    if (found) this.#at += found[0].length;
    return found;
  }

  /** Alternatives up to the end or the closing bracket. */
  choice(): Part {
    const branches = [this.#row()];
    while (this.#source[this.#at] === '|') {
      this.#at += 1;
      branches.push(this.#row());
    }
    return branches.length === 1 ? (branches[0] as Part) : { type: 'either', branches };
  }

  #row(): Part {
    const parts: Part[] = [];
    while (this.#at < this.#source.length && this.#source[this.#at] !== '|' && this.#source[this.#at] !== ')') parts.push(this.#repeated(this.#atom()));
    return parts.length === 1 ? (parts[0] as Part) : { type: 'row', parts };
  }

  #atom(): Part {
    const char = String.fromCodePoint(this.#source.codePointAt(this.#at) as number);
    if (char === '\\') return escaped((this.#take(ESCAPE) as RegExpExecArray)[0]);
    if (char === '[') {
      const [whole] = this.#take(CLASS) as RegExpExecArray;
      return { type: 'one', kind: classKind(whole), properties: whole.match(/\\p/gi)?.length ?? 0 };
    }
    this.#at += char.length;
    if (char === '^' || char === '$') return { type: 'point', edge: true };
    if (char === '.') return { type: 'one', kind: 'wide' };
    if (char !== '(') {
      const is = plainCharacter(char);
      return is === undefined ? { type: 'one', kind: 'plain' } : { type: 'one', kind: 'plain', is };
    }
    if (this.#source.startsWith('?:', this.#at)) this.#at += 2;
    const inside = this.choice();
    this.#at += 1;
    return inside;
  }

  #repeated(body: Part): Part {
    const found = this.#take(QUANTIFIER);
    if (!found) return body;
    const [whole, least, comma, most] = found;
    if (least === undefined) return { type: 'many', body, min: whole.startsWith('+') ? 1 : 0, max: whole.startsWith('?') ? 1 : Infinity };
    const min = Number(least);
    return { type: 'many', body, min, max: comma === '' ? min : most === '' ? Infinity : Number(most) };
  }
}

/** What a part can do from one place: in how many ways, at what cost, over which lengths, and in how many ways over the same length. */
interface Work {
  readonly ways: number;
  readonly cost: number;
  readonly least: number;
  readonly most: number;
  readonly same: number;
}

/** `1 + ways + ways² + …`, `count` terms. */
const series = (ways: number, count: number): number => (count <= 0 ? 0 : ways === 1 ? count : (ways ** count - 1) / (ways - 1));

function repeated(body: Work, min: number, max: number): Work {
  // More often than there are characters, only nothing can be repeated, and the engine does not repeat that.
  const top = Math.max(min, Math.min(max, Math.floor(PATTERN_TEXT_CHARS / Math.max(1, body.least))));
  const ways = series(body.ways, top + 1) - series(body.ways, min);
  const fixed = body.least === body.most && body.least > 0;
  return { ways, cost: STEP.plain + series(body.ways, top) * body.cost, least: min * body.least, most: top * body.most, same: fixed ? Math.min(ways, body.same ** top) : ways };
}

function workOf(part: Part): Work {
  if (part.type === 'one') return { ways: 1, cost: STEP[part.kind], least: 1, most: 1, same: 1 };
  if (part.type === 'point') return { ways: 1, cost: STEP.plain, least: 0, most: 0, same: 1 };
  if (part.type === 'many') return repeated(workOf(part.body), part.min, part.max);
  if (part.type === 'either') {
    return part.branches.map(workOf).reduce((left, right) => ({ ways: left.ways + right.ways, cost: left.cost + STEP.plain + right.cost, least: Math.min(left.least, right.least), most: Math.max(left.most, right.most), same: left.same + right.same }));
  }
  return part.parts.map(workOf).reduce(
    (left, right) => ({ ways: left.ways * right.ways, cost: left.cost + left.ways * right.cost, least: left.least + right.least, most: left.most + right.most, same: Math.min(left.same * right.ways, left.ways * right.same) }),
    { ways: 1, cost: STEP.plain, least: 0, most: 0, same: 1 },
  );
}

/**
 * How often a point of the pattern is reached in the whole text, over all starts: at most `total`
 * times, at most `peak` times at one place, and from `n` places in a row at most `base + rate * n` times.
 */
interface Reach {
  readonly total: number;
  readonly peak: number;
  readonly base: number;
  readonly rate: number;
}

const START: Reach = { total: PLACES, peak: 1, base: 0, rate: 1 };
const within = ({ total, peak, base, rate }: Reach, places: number): number => Math.min(total, peak * places, base + rate * places);

/** Both hold, so the lower number does; of the lines, the one that says less for the whole text is kept. */
function lower(one: Reach, other: Reach): Reach {
  const line = one.base + one.rate * PLACES <= other.base + other.rate * PLACES ? one : other;
  const peak = Math.min(one.peak, other.peak, line.base + line.rate);
  return { total: Math.min(one.total, other.total, peak * PLACES, line.base + line.rate * PLACES), peak, base: line.base, rate: line.rate };
}

/** After something that matches in several ways, over lengths that differ. */
function spread(before: Reach, work: Work): Reach {
  const range = work.most - work.least + 1;
  const total = before.total * work.ways;
  const peak = Math.min(before.peak * work.ways, work.same * within(before, range));
  return lower({ total, peak, base: work.ways * (before.base + before.rate * (range - 1)), rate: work.ways * before.rate }, { total, peak, base: 0, rate: peak });
}

type One = Extract<Part, { type: 'one' }>;
type Word = readonly One[];
/** More words, or longer ones, are not followed: the bound is higher then, and the work for it small. */
const MAX_WORDS = 8;
const MAX_WORD = 24;

/** Asked again at every bracket around a part. */
const KNOWN = new WeakMap<Part, { readonly words: readonly Word[] | undefined }>();

/** The words a part stands for, when it is only a few of them. */
function wordsOf(part: Part): readonly Word[] | undefined {
  let known = KNOWN.get(part);
  if (!known) KNOWN.set(part, (known = { words: findWords(part) }));
  return known.words;
}

function findWords(part: Part): readonly Word[] | undefined {
  if (part.type === 'one') return [[part]];
  if (part.type === 'point') return part.edge ? undefined : [[]];
  if (part.type === 'many') return part.min === 0 && part.max === 1 ? joined([[]], wordsOf(part.body), 'either') : undefined;
  if (part.type === 'either') return part.branches.reduce<readonly Word[] | undefined>((all, branch) => joined(all, wordsOf(branch), 'either'), []);
  return part.parts.reduce<readonly Word[] | undefined>((all, next) => joined(all, wordsOf(next), 'row'), [[]]);
}

function joined(left: readonly Word[] | undefined, right: readonly Word[] | undefined, how: 'either' | 'row'): readonly Word[] | undefined {
  if (!left || !right || (how === 'row' ? left.length * right.length : left.length + right.length) > MAX_WORDS) return undefined;
  const words = how === 'either' ? [...left, ...right] : left.flatMap((word) => right.map((more) => [...word, ...more]));
  return words.every(({ length }) => length <= MAX_WORD) ? words : undefined;
}

/** Whether both words can stand in one text, the second one `by` characters after the first. */
function fit(first: Word, second: Word, by: number): boolean {
  for (let at = by; at < first.length && at - by < second.length; at += 1) {
    const [left, right] = [first[at]?.is, second[at - by]?.is];
    if (left !== undefined && right !== undefined && left !== right) return false;
  }
  return true;
}

/** The words since the last part that is not one, and how often they can begin. */
class Words {
  readonly #before: Reach;
  #words: readonly Word[] | undefined = [[]];
  #gap = 1;

  constructor(before: Reach) {
    this.#before = before;
  }

  /** The reach after the part, when `reach` is what is known of it otherwise. */
  after(part: Part, reach: Reach): Reach {
    const words = (this.#words = joined(this.#words, wordsOf(part), 'row'));
    if (!words) return reach;
    // Two of them this close would need one place to hold two characters. Longer words are never closer.
    while (this.#gap <= MAX_WORD && !words.some((first) => words.some((second) => fit(first, second, this.#gap)))) this.#gap += 1;
    const together = Math.max(...words.map((word) => words.filter((other) => fit(word, other, 0)).length));
    const lengths = words.map(({ length }) => length);
    const range = Math.max(...lengths) - Math.min(...lengths);
    const [most, gap] = [this.#before.peak * together, this.#gap];
    return lower(reach, { total: Infinity, peak: Infinity, base: (most * (gap - 1 + range)) / gap, rate: most / gap });
  }
}

interface Tally {
  reach: Reach;
  cost: number;
}

/** Whether a part can always match, if only with nothing. */
const optional = (part: Part): boolean =>
  part.type === 'many' ? part.min === 0 || optional(part.body)
  : part.type === 'row' ? part.parts.every(optional)
  : part.type === 'either' && part.branches.some(optional);

/** `last`: whatever comes after this part can always match. */
function follow(part: Part, tally: Tally, last: boolean): void {
  if (part.type === 'row') return followRow(part.parts, tally, last);
  if (part.type === 'one') {
    tally.cost += tally.reach.total * (part.kind === 'plain' ? LETTER : STEP[part.kind]);
  } else if (part.type === 'point') {
    tally.cost += tally.reach.total * STEP.plain;
    // Only at one end of the text.
    const { peak } = tally.reach;
    if (part.edge) tally.reach = { total: peak, peak, base: peak, rate: 0 };
  } else if (part.type === 'either') {
    const ends = part.branches.map((branch) => {
      const own: Tally = { reach: tally.reach, cost: 0 };
      follow(branch, own, last);
      tally.cost += own.cost + tally.reach.total * STEP.plain;
      return own.reach;
    });
    tally.reach = ends.reduce((left, right) => ({ total: left.total + right.total, peak: left.peak + right.peak, base: left.base + right.base, rate: left.rate + right.rate }));
  } else {
    const work = workOf(part);
    tally.cost += tally.reach.total * work.cost;
    tally.reach = spread(tally.reach, work);
  }
}

function followRow(parts: readonly Part[], tally: Tally, last: boolean): void {
  let end = parts.length;
  while (last && end > 0 && optional(parts[end - 1] as Part)) end -= 1;
  let words = new Words(tally.reach);
  for (const [index, part] of parts.entries()) {
    // The first time the engine gets here, the pattern matches, and nothing is tried again.
    if (index === end) tally.reach = { total: 1, peak: 1, base: 1, rate: 0 };
    follow(part, tally, last && index >= end - 1);
    const known = wordsOf(part) !== undefined;
    if (known) tally.reach = words.after(part, tally.reach);
    else words = new Words(tally.reach);
  }
}

interface Size {
  parts: number;
  /** Also counts the long ones. */
  wide: number;
  long: number;
  /** Classes with Unicode properties, and those properties. */
  property: number;
  properties: number;
  repetitions: number;
}

/** How often the engine writes the parts out when it makes the pattern ready: a repetition of up to three times is written out. */
function sizes(part: Part, times: number, into: Size): void {
  if (part.type === 'row') part.parts.forEach((inside) => sizes(inside, times, into));
  else if (part.type === 'either') part.branches.forEach((inside) => sizes(inside, times, into));
  else if (part.type === 'many') {
    const { min, max } = part;
    const rest = max - min;
    into.repetitions += times;
    sizes(part.body, times * Math.max(1, (min <= 3 ? min : 1) + (rest <= 3 ? rest : 1)), into);
  } else {
    into.parts += times;
    if (part.type === 'one' && part.kind === 'property') into.property += times;
    if (part.type === 'one') into.properties += times * (part.properties ?? 0);
    if (part.type === 'one' && (part.kind === 'wide' || part.kind === 'long')) into.wide += times;
    if (part.type === 'one' && part.kind === 'long') into.long += times;
  }
}

/** Whether a repetition names a number that is too large to mean anything. */
const tooLarge = (part: Part): boolean =>
  part.type === 'many' ? part.min > MAX_COUNT || part.min > part.max || (part.max !== Infinity && part.max > MAX_COUNT) || tooLarge(part.body)
  : part.type === 'row' ? part.parts.some(tooLarge)
  : part.type === 'either' && part.branches.some(tooLarge);

/** Nanoseconds one message can take, or `Infinity`. The work for this grows with the length of the pattern alone. */
export function patternCost(source: string): number {
  const whole = new Reader(source).choice();
  if (tooLarge(whole)) return Infinity;
  const size: Size = { parts: 0, wide: 0, long: 0, property: 0, properties: 0, repetitions: 0 };
  sizes(whole, 1, size);
  if (size.property > MAX_PROPERTIES) return Infinity;
  const ready = READY.pattern + size.parts * READY.part + size.repetitions * READY.repetition + size.wide ** 2 * READY.wide + size.long * READY.long + size.properties * READY.property;
  const tally: Tally = { reach: START, cost: 0 };
  follow(whole, tally, true);
  const cost = Math.ceil(ready + tally.cost);
  // Infinity times nothing is not a number, and no number is no bound.
  return Number.isNaN(cost) ? Infinity : cost;
}
