/** Puts the letters of a page together to rows, and the rows apart where a wide gap or a line of a table is. */
import { refused } from '../../reading/refused.js';
import { before, shifted } from '../../text/raised.js';
import { isBlank, isCombining, rowsOf, type Counts, type OnLine } from './levels.js';
import { leaning, logical } from './logical.js';
import type { Box } from './paint.js';
import type { Letter, Rule } from './shown.js';

/** What stands together on one row: a line of a text, or a cell. */
export interface Piece {
  readonly text: string;
  readonly from: number;
  readonly to: number;
  readonly down: number;
  readonly size: number;
  readonly bold: boolean;
  /** There is more room between two of its words than a space takes: they may be of two cells. */
  readonly loose?: boolean;
}
export interface Row {
  /** From left to right. */
  readonly pieces: readonly Piece[];
  readonly down: number;
  readonly size: number;
}

/** The signs that stand before an item of a list, those of the fonts of signs included. */
export const BULLET = /^\s*(?:[•‣⁃∙●○◦▪▫■□◆◇➢➤►✓✔❖·–—*-]|[\uf000-\uf0ff])(?=\s|$)/u;
export const NUMBERED = /^\s*[([]?(?:[0-9٠-٩]{1,3}|[a-zA-Z]|[اأبجدهوزحطي])[.)\]-](?=\s|$)/u;
/** `o` is what Word takes from another font for the second step of a list. */
const MARK_ALONE = /^\s*(?:o|[([]?[0-9٠-٩]{1,3}(?:\.[0-9]{1,3}){0,3}[.)\]]?)\s*$/;
const isMark = (text: string): boolean => (BULLET.test(text) && text.trim().length === 1) || MARK_ALONE.test(text) || (NUMBERED.test(text) && text.trim().length <= 5);

/** Raised signs that are put together to one, at most. */
const MOST_RAISED = 64;
const MOST_WORK = 200_000_000;
const middle = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** The writing and the size of most of the letters, told by letter so that one large sign does not count for a word. */
const usual = (letters: readonly Letter[]): { readonly size: number; readonly bold: boolean } => {
  const inked = letters.filter(({ text }) => !isBlank(text));
  return { size: middle(inked.map(({ size }) => size)), bold: inked.filter(({ bold }) => bold).length * 2 > inked.length };
};

interface Sign {
  text: string;
  readonly from: number;
  to: number;
  readonly letter: OnLine;
}

/** The place of the first in a sorted row for which something holds, and holds for all behind it. */
function firstOf<T>(row: readonly T[], holds: (one: T) => boolean): number {
  let [low, high] = [0, row.length];
  while (low < high) {
    const at = (low + high) >> 1;
    if (holds(row[at] as T)) high = at;
    else low = at + 1;
  }
  return low;
}

/** Each letter with the marks that stand over it, and spaces where there is room for one. */
function signsOf(row: readonly OnLine[]): Sign[] {
  const signs: Sign[] = [];
  const marks: Letter[] = [];
  for (const letter of row) {
    const last = signs.at(-1);
    if (isCombining(letter.text)) marks.push(letter);
    // Drawn twice to look bold, or with its shadow.
    else if (last && last.letter.text === letter.text && !isBlank(letter.text) && Math.abs(last.from - letter.from) < 0.12 * letter.size && letter.to - letter.from > 0.15 * letter.size) continue;
    else signs.push({ text: letter.text, from: letter.from, to: letter.to, letter });
  }
  for (const mark of marks) {
    const at = (mark.from + mark.to) / 2;
    let [best, distance] = [undefined as Sign | undefined, Infinity];
    // They stand from left to right: only those near it can be under it.
    const near = firstOf(signs, ({ from }) => from >= at);
    for (const sign of signs.slice(Math.max(0, near - 16), near + 16)) {
      if (isBlank(sign.text)) continue;
      // A mark without width stands where its letter begins, which is where the one beside it ends.
      const edge = 0.05 * sign.letter.size;
      const away = at >= sign.from - edge && at < sign.to - edge ? 0 : Math.min(Math.abs(at - sign.from), Math.abs(at - sign.to));
      if (away < distance || (away === distance && best && Math.abs((sign.from + sign.to) / 2 - at) < Math.abs((best.from + best.to) / 2 - at))) [best, distance] = [sign, away];
    }
    if (best) best.text += mark.text.normalize('NFKC').trim();
  }
  return raisedOf(signs);
}

/** Figures that stand above or below the line one beside the other are one sign, in the form they have there. */
function raisedOf(signs: readonly Sign[]): Sign[] {
  const all: Sign[] = [];
  for (const sign of signs) {
    const [last, { stand }] = [all.at(-1), sign.letter];
    if (stand === undefined || isBlank(sign.text) || leaning(sign.text) > 0) all.push(sign);
    else if (last && last.letter.stand === stand && last.text.length < MOST_RAISED && !isBlank(last.text) && leaning(last.text) <= 0 && sign.from - last.to < 0.3 * sign.letter.size) [last.text, last.to] = [last.text + shifted(sign.text, stand), Math.max(last.to, sign.to)];
    else all.push({ ...sign, text: shifted(sign.text, stand) });
  }
  return all;
}

const isFigure = (text: string | undefined): boolean => text !== undefined && /^\p{Nd}/u.test(text);

/** Whether a space is between two signs that stand near each other: a raised one is apart from a figure on either side. */
function isApart(row: readonly string[], last: Sign, sign: Sign): boolean {
  const { stand } = sign.letter;
  if (stand !== undefined && last.letter.stand === undefined) return before(row.slice(-6).join(''), sign.text, stand) === ' ';
  return stand === undefined && last.letter.stand !== undefined && (isFigure(sign.text) || leaning(sign.text) > 0);
}

function pieceOf(signs: readonly Sign[], fromRight: boolean, counts: Counts): Piece | undefined {
  const row: string[] = [];
  let last: Sign | undefined;
  let loose = false;
  for (const sign of signs) {
    const blank = isBlank(sign.text);
    if (blank || (last && (sign.from - last.to > 0.25 * Math.min(sign.letter.size, last.letter.size) || isApart(row, last, sign)))) {
      if (row.length > 0 && row.at(-1) !== ' ') row.push(' ');
    }
    if (!blank) {
      // "1   500" may be two figures and not one.
      if (last && isFigure(last.text) && isFigure(sign.text) && sign.from - last.to > 0.7 * sign.letter.size) counts.unreadStyles += 1;
      loose ||= last !== undefined && sign.from - last.to > 0.6 * sign.letter.size;
      row.push(sign.text);
      last = sign;
    }
  }
  const inked = signs.filter(({ text }) => !isBlank(text));
  if (inked.length === 0) return undefined;
  const lean = leaning(inked.map(({ text }) => text).join(''));
  // On a line read from the right, a sign before a figure is one below zero, or stands behind the number of an item.
  if ((lean === 0 ? fromRight : lean > 0) && row.some((sign, at) => /^[-\u2212]$/.test(sign) && isFigure(row[at + 1]) && at > 0 && row[at - 1] === ' ' && !row.slice(at + 1).every((one) => isFigure(one)))) counts.unreadStyles += 1;
  // "-10%" by itself in a text read from the right is drawn with its sign at the right.
  const text = logical(row, lean === 0 ? fromRight : lean > 0).replace(/\s+/g, ' ').trim();
  const letters = (inked.some(({ letter }) => letter.stand === undefined) ? inked.filter(({ letter }) => letter.stand === undefined) : inked).map(({ letter }) => letter);
  return { text: lean === 0 && fromRight ? text.replace(/^([\p{Nd}.,]*\p{Nd}%?) ?([-+\u2212])$/u, '$2$1') : text, from: (inked[0] as Sign).from, to: Math.max(...inked.map(({ to }) => to)), down: middle(letters.map(({ down }) => down)), ...usual(letters), loose };
}

interface Gap {
  readonly from: number;
  readonly to: number;
}
interface Level {
  readonly signs: readonly Sign[];
  readonly size: number;
  readonly down: number;
  readonly gaps: readonly Gap[];
}

function levelOf(row: readonly OnLine[]): Level | undefined {
  const signs = signsOf(row).filter(({ text }) => text !== '');
  const inked = signs.filter(({ text }) => !isBlank(text));
  if (inked.length === 0) return undefined;
  const { size } = usual(inked.map(({ letter }) => letter));
  const gaps = inked.slice(1).map((sign, index) => ({ from: (inked[index] as Sign).to, to: sign.from })).filter(({ from, to }) => to - from > 0);
  return { signs, size, down: middle(inked.map(({ letter }) => letter.down)), gaps };
}

/** Whether a gap parts two columns or cells: by its width, by a line drawn in it, or because the next rows begin or end at the same place. */
function parts({ from, to }: Gap, level: Level, near: readonly (Level | undefined)[], beside: readonly Rule[]): boolean {
  if (to - from > 1.4 * level.size || (beside[firstOf(beside, ({ at }) => at >= from - 1)]?.at ?? Infinity) <= to + 1) return true;
  if (to - from <= 0.9 * level.size) return false;
  // Gaps stand from left to right, and those that are wide do not lie in one another.
  return near.some((other) => (['from', 'to'] as const).some((edge) => {
    const gaps = other?.gaps ?? [];
    const [least, most] = [{ from, to }[edge] - 1, { from, to }[edge] + 1];
    for (let at = firstOf(gaps, (gap) => gap[edge] > least); at < gaps.length && (gaps[at] as Gap)[edge] < most; at += 1) if ((gaps[at] as Gap).to - (gaps[at] as Gap).from > 0.9 * level.size) return true;
    return false;
  }));
}

export function toRows(letters: readonly Letter[], rules: readonly Rule[], counts: Counts, dots: readonly Box[] = []): Row[] {
  const upright = rules.filter(({ level }) => !level).sort((a, b) => a.at - b.at);
  const fromRight = leaning(letters.map(({ text }) => text).join('')) > 0;
  const levels = rowsOf(letters).map(levelOf).filter((level) => level !== undefined);
  if (levels.length * (upright.length + dots.length) > MOST_WORK) throw refused('too_large');
  const rows = levels.map((level, index): Row => {
    const { signs, down, size, gaps } = level;
    const beside = upright.filter(({ from, to }) => from <= down - 0.2 * size && to >= down - 0.3 * size);
    const near = [levels[index - 2], levels[index - 1], levels[index + 1], levels[index + 2]];
    const cuts = gaps.filter((gap) => parts(gap, level, near, beside)).map(({ to }) => to);
    const cells: Sign[][] = [[]];
    for (const sign of signs) {
      if (!isBlank(sign.text) && sign.from === cuts[cells.length - 1]) cells.push([]);
      (cells.at(-1) as Sign[]).push(sign);
    }
    return { pieces: withMarks(cells.map((cell) => pieceOf(cell, fromRight, counts)).filter((piece) => piece !== undefined), fromRight), down, size };
  });
  return dots.length === 0 ? rows : rows.map((row) => dotted(row, dots));
}

/** Many programs draw the point before an item and do not write it. */
function dotted(row: Row, dots: readonly Box[]): Row {
  const { size, down } = row;
  const level = dots.filter(({ top, bottom }) => (top + bottom) / 2 < down && (top + bottom) / 2 > down - 0.8 * size);
  if (level.length === 0) return row;
  return { ...row, pieces: row.pieces.map((piece) => {
    const fromRight = leaning(piece.text) > 0;
    const isBefore = ({ left, right }: Box): boolean => (fromRight ? left >= piece.to && left - piece.to < 2.5 * size : right <= piece.from && piece.from - right < 2.5 * size);
    const dot = BULLET.test(piece.text) ? undefined : level.find(isBefore);
    return dot ? { ...piece, text: `• ${piece.text}`, from: Math.min(piece.from, dot.left), to: Math.max(piece.to, dot.right) } : piece;
  }) };
}

/** Letters of Persian and Urdu that Arabic does not have. */
const PERSIAN = /[\u0679\u067e\u0686\u0688\u0691\u0698\u06af\u06ba\u06d2]/;
/** Within a word, some letters of Arabic look the same as others of Persian, and a font that knows both often names the wrong one. */
export function arabicOnly(rows: readonly Row[]): Row[] {
  const texts = rows.flatMap(({ pieces }) => pieces);
  if (!texts.some(({ text }) => /[\u06cc\u06be\u06a9\u06c1]/.test(text)) || texts.some(({ text }) => PERSIAN.test(text))) return [...rows];
  const plain = (text: string): string => text.replace(/\u06cc(?=\p{M}*\p{L})/gu, '\u064a').replace(/\u06cc/g, '\u0649').replace(/[\u06be\u06c1]/g, '\u0647').replace(/\u06a9/g, '\u0643');
  return rows.map((row) => ({ ...row, pieces: row.pieces.map((piece) => ({ ...piece, text: plain(piece.text) })) }));
}

/** A sign before an item stands a little apart from it and belongs to it. */
function withMarks(pieces: readonly Piece[], usually: boolean): Piece[] {
  if (pieces.length < 2) return [...pieces];
  const lean = leaning(pieces.map(({ text }) => text).join(''));
  const fromRight = lean === 0 ? usually : lean > 0;
  const [mark, item] = fromRight ? [pieces.at(-1) as Piece, pieces.at(-2) as Piece] : [pieces[0] as Piece, pieces[1] as Piece];
  const gap = fromRight ? mark.from - item.to : item.from - mark.to;
  // A figure alone before another is a value and no mark, and so is one far from what follows it.
  if (/\p{N}\s*$/u.test(mark.text) && !/^\s*[\p{L}«"'“(]/u.test(item.text)) return [...pieces];
  if (!isMark(mark.text) || gap > 4 * item.size || (pieces.length > 2 && !BULLET.test(mark.text))) return [...pieces];
  const both: Piece = { ...item, text: `${mark.text === 'o' ? '•' : mark.text} ${item.text}`, from: Math.min(mark.from, item.from), to: Math.max(mark.to, item.to) };
  return fromRight ? [...pieces.slice(0, -2), both] : [both, ...pieces.slice(2)];
}
