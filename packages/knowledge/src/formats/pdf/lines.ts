/** Puts the letters of a page together to rows, and the rows apart where a wide gap or a line of a table is. */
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

/** What has no width of its own, as U+FEFF, is no space: whoever cleans the text counts it. */
const isBlank = (text: string): boolean => /^[^\S\ufeff]*$/u.test(text);
const middle = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** The writing and the size of most of the letters, told by letter so that one large sign does not count for a word. */
const usual = (letters: readonly Letter[]): { readonly size: number; readonly bold: boolean } => {
  const inked = letters.filter(({ text }) => !isBlank(text));
  return { size: middle(inked.map(({ size }) => size)), bold: inked.filter(({ bold }) => bold).length * 2 > inked.length };
};

/** Letters on one level, from left to right. Smaller ones a little above or below belong to the line: they are marks, or stand at the head of a number. */
function rowsOf(letters: readonly Letter[]): Letter[][] {
  const rows: { down: number; size: number; letters: Letter[] }[] = [];
  const inked = [...letters].sort((a, b) => a.down - b.down);
  for (const letter of inked) {
    const last = rows.at(-1);
    const near = last && Math.abs(letter.down - last.down) <= 0.35 * Math.max(letter.size, last.size);
    if (near) {
      last.letters.push(letter);
      if (letter.size > last.size && !isBlank(letter.text)) [last.down, last.size] = [letter.down, letter.size];
    } else rows.push({ down: letter.down, size: letter.size, letters: [letter] });
  }
  return rows.map((row) => row.letters.sort((a, b) => a.from - b.from || a.to - b.to));
}

const isCombining = (text: string): boolean => /^\p{M}+$/u.test(text) || /^[\ufc5e-\ufc63\ufe70-\ufe7f]$/u.test(text);

interface Sign {
  text: string;
  readonly from: number;
  to: number;
  readonly letter: Letter;
}

/** Each letter with the marks that stand over it, and spaces where there is room for one. */
function signsOf(row: readonly Letter[]): Sign[] {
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
    for (const sign of signs) {
      if (isBlank(sign.text)) continue;
      // A mark without width stands where its letter begins, which is where the one beside it ends.
      const edge = 0.05 * sign.letter.size;
      const away = at >= sign.from - edge && at < sign.to - edge ? 0 : Math.min(Math.abs(at - sign.from), Math.abs(at - sign.to));
      if (away < distance || (away === distance && best && Math.abs((sign.from + sign.to) / 2 - at) < Math.abs((best.from + best.to) / 2 - at))) [best, distance] = [sign, away];
    }
    if (best) best.text += mark.text.normalize('NFKC').trim();
  }
  return signs;
}

function pieceOf(signs: readonly Sign[], fromRight: boolean): Piece | undefined {
  const row: string[] = [];
  let last: Sign | undefined;
  for (const sign of signs) {
    const blank = isBlank(sign.text);
    if (blank || (last && sign.from - last.to > 0.25 * Math.min(sign.letter.size, last.letter.size))) {
      if (row.length > 0 && row.at(-1) !== ' ') row.push(' ');
    }
    if (!blank) {
      row.push(sign.text);
      last = sign;
    }
  }
  const inked = signs.filter(({ text }) => !isBlank(text));
  if (inked.length === 0) return undefined;
  const lean = leaning(inked.map(({ text }) => text).join(''));
  const text = logical(row, lean === 0 ? fromRight : lean > 0).replace(/\s+/g, ' ').trim();
  const letters = inked.map(({ letter }) => letter);
  return { text, from: (inked[0] as Sign).from, to: Math.max(...inked.map(({ to }) => to)), down: middle(letters.map(({ down }) => down)), ...usual(letters) };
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

function levelOf(row: readonly Letter[]): Level | undefined {
  const signs = signsOf(row).filter(({ text }) => text !== '');
  const inked = signs.filter(({ text }) => !isBlank(text));
  if (inked.length === 0) return undefined;
  const { size } = usual(inked.map(({ letter }) => letter));
  const gaps = inked.slice(1).map((sign, index) => ({ from: (inked[index] as Sign).to, to: sign.from })).filter(({ from, to }) => to - from > 0);
  return { signs, size, down: middle(inked.map(({ letter }) => letter.down)), gaps };
}

/** Whether a gap parts two columns or cells: by its width, by a line drawn in it, or because the next rows begin or end at the same place. */
function parts({ from, to }: Gap, level: Level, near: readonly (Level | undefined)[], beside: readonly Rule[]): boolean {
  if (to - from > 1.4 * level.size || beside.some(({ at }) => at >= from - 1 && at <= to + 1)) return true;
  return to - from > 0.9 * level.size && near.some((other) => other?.gaps.some((gap) => gap.to - gap.from > 0.9 * level.size && (Math.abs(gap.to - to) < 1 || Math.abs(gap.from - from) < 1)));
}

export function toRows(letters: readonly Letter[], rules: readonly Rule[], dots: readonly Box[] = []): Row[] {
  const upright = rules.filter(({ level }) => !level);
  const fromRight = leaning(letters.map(({ text }) => text).join('')) > 0;
  const levels = rowsOf(letters).map(levelOf).filter((level) => level !== undefined);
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
    return { pieces: withMarks(cells.map((cell) => pieceOf(cell, fromRight)).filter((piece) => piece !== undefined), fromRight), down, size };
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
  if (!isMark(mark.text) || gap > 4 * item.size || (pieces.length > 2 && !BULLET.test(mark.text))) return [...pieces];
  const both: Piece = { ...item, text: `${mark.text === 'o' ? '•' : mark.text} ${item.text}`, from: Math.min(mark.from, item.from), to: Math.max(mark.to, item.to) };
  return fromRight ? [...pieces.slice(0, -2), both] : [both, ...pieces.slice(2)];
}
