/**
 * The one reader of the grounding check. The evidence is collected with it and the answer is
 * checked with it, so the two never disagree about what a run of characters is. Every character
 * of a text is classified here and nowhere else: it is a space, one of a closed set of punctuation
 * marks, or part of an item: a link, a date, a time, a number in a known form, digits in groups,
 * a word, or an identifier. An identifier is everything else: a run with a digit in it that is no
 * number, and every sign that is not on the list of punctuation, such as a pictograph, a circled
 * or raised numeral, a fraction or a sign of a sum. It is compared as it stands.
 */
import { arabicFold, isArabic, unprefixed } from './arabic.js';
import { prepare, takeForms, type Item } from './forms.js';
import { arabicNumber, arabicPhrase, englishNumber, englishPhrase, powerOf, type NumberWord, type Phrase } from './number-words.js';
import { canonicalNumber, canonicalOf, readFigure, scaled } from './numbers.js';
import { APOSTROPHE_PARTS, comparable, isDayWord, isListed } from './wording.js';

export interface Reading {
  /** The text as it was compared: see `prepare`. */
  readonly text: string;
  /** What the text holds, in the order it stands there. */
  readonly items: readonly Item[];
}

interface Lexeme {
  readonly type: 'num' | 'word' | 'dash' | 'percent';
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  /** A run with a digit: without the punctuation around it. A word: in lower case. */
  readonly core: string;
}
interface Context {
  readonly rest: string;
  readonly lexemes: readonly Lexeme[];
  readonly items: Item[];
  /** Places in `lexemes` of the numbers that only count the items of a list. */
  readonly marks: ReadonlySet<number>;
}

/** A label written onto its value, `Total:250`, is two runs. */
const CHUNK = /[\p{L}\p{M}]+:(?=\S)|\S+/gu;
const LEAD = /^[("'“‘«[{]+/u;
const TRAILING = new Set(`)"'”’»]}.,;:!?؟،؛…`);
/** A run without what closes it: the signs behind it, and `'s` before those. Walked from its end: a pattern would begin at every one of a long row of signs. */
function withoutTrail(raw: string): string {
  let end = raw.length;
  while (end > 0 && TRAILING.has(raw[end - 1] as string)) end -= 1;
  const owned = end >= 2 && raw[end - 1] === 's' && (raw[end - 2] === "'" || raw[end - 2] === '’');
  return raw.slice(0, owned ? end - 2 : end);
}
const COMPARES = /^[<>≤≥±×÷≈~^]+$/u;
const SCRIPTS = [/\p{Script=Latin}/u, /\p{Script=Arabic}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u, /(?![\p{Script=Latin}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Greek}])\p{L}/u];
const PERCENT_WORDS = new Set(['percent', 'pct', 'بالمئه', 'بالمائه']);
const MAX_PHRASE = 16;
/** Letters with a full stop between them and no space: an address without its scheme, `help.example/returns`. */
const BARE_LINK = /[\p{L}\p{N}]\.\p{L}/u;
/** After these, `may` is the month. */
const BEFORE_MONTH = new Set('in of on by until till since during from to next last early late mid before after'.split(' '));

const opensLine = (text: string, index: number): boolean => /(?:^|\n)[ \t]*$/.test(text.slice(Math.max(0, index - 80), index));
const coreOf = (raw: string): string => withoutTrail(raw.replace(LEAD, '')).replace(/^([-+]?)\p{Sc}/u, '$1').replace(/\p{Sc}$/u, '');
const mixedScripts = (word: string): boolean => SCRIPTS.filter((script) => script.test(word)).length > 1;

/** Punctuation that says nothing by itself. It is the whole list: any other character that is no letter, no digit and no space is a sign. */
const PUNCTUATION = ".,;:!?'\"()\\[\\]{}*_#|\\\\`\\-\\u2012-\\u2015/…•·«»“”‘’،؛؟";
/** A word is letters, with the marks written onto them. A sign is whatever else is left: a currency sign is an item already. */
const WORD_OR_SIGN = new RegExp(String.raw`\p{L}[\p{L}\p{M}]*|[^\p{L}\p{Sc}${PUNCTUATION}]+`, 'gu');

/** A run without a digit: its words, and its signs as identifiers. */
function lexWords(raw: string, start: number, out: Lexeme[], items: Item[]): void {
  for (const found of raw.matchAll(WORD_OR_SIGN)) {
    const [text] = found;
    if (!/^\p{L}/u.test(text)) {
      items.push({ kind: 'identifier', index: start + found.index, raw: text, value: text });
      continue;
    }
    const core = text.toLowerCase();
    if (found.index > 1 && /['’]/.test(raw[found.index - 1] ?? '') && APOSTROPHE_PARTS.has(core)) continue;
    out.push({ type: 'word', start: start + found.index, end: start + found.index + text.length, raw: text, core });
  }
}

/** The runs of a text between spaces, each as what it may be. Currency signs and signs of comparison are items at once. */
function lex(rest: string, items: Item[]): Lexeme[] {
  const out: Lexeme[] = [];
  for (const match of rest.matchAll(CHUNK)) {
    const raw = match[0];
    const start = match.index;
    const place = { start, end: start + raw.length, raw };
    for (const sign of raw.matchAll(/\p{Sc}/gu)) items.push({ kind: 'identifier', index: start + sign.index, raw: sign[0], value: sign[0] });
    if (/\d/.test(raw)) out.push({ type: 'num', ...place, core: coreOf(raw) });
    else if (raw === '-') out.push({ type: 'dash', ...place, core: raw });
    else if (raw === '%' || raw === '٪') out.push({ type: 'percent', ...place, core: raw });
    else if (COMPARES.test(raw)) {
      // `>` at the start of a line marks a quotation and says nothing. Everywhere else a sign of comparison is a statement.
      if (!(/^>+$/.test(raw) && opensLine(rest, start))) items.push({ kind: 'identifier', index: start, raw, value: raw });
    } else if (BARE_LINK.test(raw)) items.push({ kind: 'link', index: start, raw, value: coreOf(raw).toLowerCase() });
    else lexWords(raw, start, out, items);
  }
  return out;
}

/** `1.` at the start of a line counts the items of a list, when the lines so marked run 1, 2, 3 from 1. Otherwise each is a figure. */
function listMarks(rest: string, lexemes: readonly Lexeme[]): Set<number> {
  const marks: number[] = [];
  lexemes.forEach((lexeme, at) => {
    if (lexeme.type === 'num' && /^\d{1,3}\.$/.test(lexeme.raw) && opensLine(rest, lexeme.start) && /^[ \t]+\S/.test(rest.slice(lexeme.end, lexeme.end + 40))) marks.push(at);
  });
  const inOrder = marks.every((at, place) => Number.parseInt((lexemes[at] as Lexeme).raw, 10) === place + 1);
  return new Set(inOrder ? marks : []);
}

const gap = (ctx: Context, at: number): string | undefined => {
  const [left, right] = [ctx.lexemes[at], ctx.lexemes[at + 1]];
  return left === undefined || right === undefined ? undefined : ctx.rest.slice(left.end, right.start);
};

/** Groups of digits with one space between them, read as one: thousands apart, or seven digits and more as a telephone number is written. */
function runItem(parts: readonly Lexeme[]): Item | undefined {
  const [first, ...others] = parts.map(({ core }) => core);
  const last = others.pop();
  if (first === undefined || last === undefined) return undefined;
  const place = { index: (parts[0] as Lexeme).start, raw: [first, ...others, last].join(' ') };
  if (/^[1-9]\d{0,2}$/.test(first) && others.every((group) => /^\d{3}$/.test(group)) && /^\d{3}(?:[.٫]\d+)?$/.test(last)) {
    const joined = [first, ...others, last].join('');
    return { kind: 'digits', ...place, digits: joined.replace(/[.٫].*$/, ''), value: canonicalNumber(joined) as string };
  }
  const digits = place.raw.replace(/\D/g, '');
  if (/[.٫]/.test(last) || (digits.length < 7 && !first.startsWith('+'))) return undefined;
  return { kind: 'digits', ...place, digits };
}

function digitRun(ctx: Context, at: number): number | undefined {
  const inner = /^\+?\(?\d+\)?(?:-\d+)*$/;
  const closing = /^\(?\d+\)?(?:-\d+)*(?:[.٫]\d+)?[)"'”’»\]}.,;:!?؟،؛…]*$/u;
  let end = at;
  const fits = (place: number): boolean => {
    const [left, right] = [ctx.lexemes[place] as Lexeme, ctx.lexemes[place + 1]];
    return right?.type === 'num' && !ctx.marks.has(place + 1) && gap(ctx, place) === ' ' && inner.test(place === at ? left.raw.replace(LEAD, '') : left.raw) && closing.test(right.raw);
  };
  while (fits(end)) end += 1;
  for (let last = end; last > at; last -= 1) {
    const item = runItem(ctx.lexemes.slice(at, last + 1));
    if (item === undefined) continue;
    ctx.items.push(item);
    return last + 1;
  }
  return undefined;
}

/** `percent`, `per cent`, `%` and their Arabic forms after a number: how many lexemes they take. */
function percentAfter(ctx: Context, next: number): number {
  const [one, two] = [ctx.lexemes[next], ctx.lexemes[next + 1]];
  const near = gap(ctx, next - 1);
  if (one === undefined || (near !== ' ' && near !== '')) return 0;
  if (one.type === 'percent') return 1;
  if (one.type !== 'word' || near !== ' ') return 0;
  const [word, after] = [comparable(one.core), two?.type === 'word' && gap(ctx, next) === ' ' ? comparable(two.core) : ''];
  if (PERCENT_WORDS.has(word)) return 1;
  return (word === 'per' && after === 'cent') || (word === 'في' && (after === 'المئه' || after === 'المائه')) ? 2 : 0;
}

/** A minus standing alone before a figure, inside a line: `Balance: - 250`. */
function afterDash(ctx: Context, at: number): boolean {
  const before = ctx.lexemes[at - 1];
  return before?.type === 'dash' && gap(ctx, at - 1) === ' ' && !opensLine(ctx.rest, before.start);
}

function readNumber(ctx: Context, at: number): number {
  const lexeme = ctx.lexemes[at] as Lexeme;
  const figure = readFigure(lexeme.core);
  if (figure.kind === 'identifier') {
    ctx.items.push({ kind: 'identifier', index: lexeme.start, raw: lexeme.core, value: lexeme.core.toLowerCase() });
    return at + 1;
  }
  const number = { kind: 'number', index: lexeme.start, negative: figure.negative || afterDash(ctx, at), ordinal: figure.ordinal, words: [] } as const;
  if (figure.unit !== undefined) {
    ctx.items.push({ ...number, raw: lexeme.core, value: figure.value, percent: false });
    ctx.items.push({ kind: 'word', index: lexeme.start + 1, raw: figure.unit, value: figure.unit, need: 'evidence', capital: false });
    return at + 1;
  }
  let next = at + 1;
  // The powers of the words behind it are added up and the figure is made once: made again for every word, a long row of them took a time that grew with its square.
  let power = 0;
  const plain = !figure.ordinal && !figure.percent && lexeme.raw.endsWith(lexeme.core);
  for (let word = ctx.lexemes[next]; plain && word?.type === 'word' && gap(ctx, next - 1) === ' '; word = ctx.lexemes[next]) {
    const more = powerOf(comparable(word.core));
    if (more === undefined) break;
    power += more;
    next += 1;
  }
  const value = next === at + 1 ? figure.value : scaled(figure.value, power);
  const percent = figure.percent || figure.ordinal ? 0 : percentAfter(ctx, next);
  next += percent;
  ctx.items.push({ ...number, raw: ctx.rest.slice(lexeme.start, (ctx.lexemes[next - 1] as Lexeme).end), value, percent: figure.percent || percent > 0 });
  return next;
}

/** The lexemes from one on that are words with only the given gap between them. */
function following(ctx: Context, at: number, between: RegExp): Lexeme[] {
  const found = [ctx.lexemes[at] as Lexeme];
  for (let next = at + 1; found.length < MAX_PHRASE && ctx.lexemes[next]?.type === 'word' && between.test(gap(ctx, next - 1) ?? ''); next += 1) found.push(ctx.lexemes[next] as Lexeme);
  return found;
}

/** An Arabic number word as it stands or behind a particle. A word that is safe wording or a day as it stands is not taken apart. */
function arabicFirst(folded: string): NumberWord | undefined {
  const direct = arabicNumber(folded);
  if (direct !== undefined || isDayWord(folded) || isListed(folded)) return direct;
  const rests = unprefixed(folded);
  return rests.some(isDayWord) ? undefined : rests.map(arabicNumber).find((entry) => entry !== undefined);
}

function numberPhrase(ctx: Context, at: number): Phrase | undefined {
  const word = (ctx.lexemes[at] as Lexeme).core;
  if (!isArabic(word)) return englishNumber(word) === undefined ? undefined : englishPhrase(following(ctx, at, /^[ -]$/).map(({ core }) => core));
  const first = arabicFirst(arabicFold(word));
  return first === undefined ? undefined : arabicPhrase(first, following(ctx, at, /^ $/).slice(1).map(({ core }) => arabicFold(core)));
}

function readWord(ctx: Context, at: number): number {
  const lexeme = ctx.lexemes[at] as Lexeme;
  const phrase = numberPhrase(ctx, at);
  const value = phrase === undefined ? undefined : canonicalOf(phrase.value);
  if (phrase === undefined || value === undefined) {
    const plain = comparable(lexeme.core);
    const before = ctx.lexemes[at - 1];
    const month = plain === 'may' && (ctx.lexemes[at + 1]?.type === 'num' || (before?.type === 'word' && BEFORE_MONTH.has(before.core)));
    const day = month || isDayWord(plain) || (isArabic(plain) && !isListed(plain) && unprefixed(plain).some(isDayWord));
    ctx.items.push({ kind: 'word', index: lexeme.start, raw: lexeme.raw, value: lexeme.core, need: mixedScripts(lexeme.raw) ? 'exact' : day ? 'evidence' : 'any', capital: /^\p{Lu}/u.test(lexeme.raw) });
    return at + 1;
  }
  const words = ctx.lexemes.slice(at, at + phrase.used).map(({ core }) => core);
  const percent = percentAfter(ctx, at + phrase.used);
  const next = at + phrase.used + percent;
  ctx.items.push({ kind: 'number', index: lexeme.start, raw: ctx.rest.slice(lexeme.start, (ctx.lexemes[next - 1] as Lexeme).end), value, negative: false, percent: percent > 0, ordinal: phrase.ordinal, words });
  return next;
}

function step(ctx: Context, at: number): number {
  const lexeme = ctx.lexemes[at] as Lexeme;
  if (lexeme.type === 'word') return readWord(ctx, at);
  // A percent sign that no number took with it stands alone: it is a sign like any other.
  if (lexeme.type === 'percent') ctx.items.push({ kind: 'identifier', index: lexeme.start, raw: lexeme.raw, value: lexeme.raw });
  if (lexeme.type !== 'num' || ctx.marks.has(at)) return at + 1;
  return digitRun(ctx, at) ?? readNumber(ctx, at);
}

/** Everything a text holds that can carry a quantity, a date, a time, an identifier or a name, and every word of it. */
export function read(original: string): Reading {
  const text = prepare(original);
  const items: Item[] = [];
  const rest = takeForms(text, items);
  const lexemes = lex(rest, items);
  const ctx: Context = { rest, lexemes, items, marks: listMarks(rest, lexemes) };
  for (let at = 0; at < lexemes.length;) at = step(ctx, at);
  return { text, items: items.sort((a, b) => a.index - b.index) };
}
