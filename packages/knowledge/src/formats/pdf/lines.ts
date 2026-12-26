/** Puts the letters of a page together to rows, and the rows apart where a wide gap or a line of a table is. */
import { leaning, logical } from './logical.js';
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
      const away = at >= sign.from && at <= sign.to ? 0 : Math.min(Math.abs(at - sign.from), Math.abs(at - sign.to));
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

export function toRows(letters: readonly Letter[], rules: readonly Rule[]): Row[] {
  const upright = rules.filter(({ level }) => !level);
  const fromRight = leaning(letters.map(({ text }) => text).join('')) > 0;
  return rowsOf(letters).flatMap((row) => {
    const signs = signsOf(row).filter(({ text }) => text !== '');
    const inked = signs.filter(({ text }) => !isBlank(text));
    if (inked.length === 0) return [];
    const { size } = usual(inked.map(({ letter }) => letter));
    const down = middle(inked.map(({ letter }) => letter.down));
    const beside = upright.filter(({ from, to }) => from <= down - 0.2 * size && to >= down - 0.3 * size);
    const parts: Sign[][] = [[]];
    let last: Sign | undefined;
    for (const sign of signs) {
      const blank = isBlank(sign.text);
      if (!blank && last) {
        const [end, start] = [last.to, sign.from];
        if (start - end > 1.4 * size || beside.some(({ at }) => at >= end - 1 && at <= start + 1)) parts.push([]);
      }
      (parts.at(-1) as Sign[]).push(sign);
      if (!blank) last = sign;
    }
    const pieces = parts.map((part) => pieceOf(part, fromRight)).filter((piece) => piece !== undefined);
    return [{ pieces: withMarks(pieces, fromRight), down, size }];
  });
}

/** A sign before an item stands a little apart from it and belongs to it. */
function withMarks(pieces: readonly Piece[], fromRight: boolean): Piece[] {
  if (pieces.length < 2) return [...pieces];
  const [mark, item] = fromRight ? [pieces.at(-1) as Piece, pieces.at(-2) as Piece] : [pieces[0] as Piece, pieces[1] as Piece];
  const gap = fromRight ? mark.from - item.to : item.from - mark.to;
  if (!isMark(mark.text) || gap > 4 * item.size || (pieces.length > 2 && !BULLET.test(mark.text))) return [...pieces];
  const both: Piece = { ...item, text: `${mark.text === 'o' ? '•' : mark.text} ${item.text}`, from: Math.min(mark.from, item.from), to: Math.max(mark.to, item.to) };
  return fromRight ? [...pieces.slice(0, -2), both] : [both, ...pieces.slice(2)];
}
