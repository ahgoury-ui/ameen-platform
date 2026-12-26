/**
 * Makes a table of rows whose pieces stand under each other. A PDF does not say what a cell is:
 * drawn lines do, where there are any. Figures are never put together by a guess: what may be a
 * row of its own is one, and an approver is told.
 */
import { hasDigits } from '../../extract/table.js';
import { hasFigure } from '../../text/raised.js';
import type { Counts } from './levels.js';
import type { Piece, Row } from './lines.js';
import type { Rule } from './shown.js';

export interface Span {
  readonly from: number;
  readonly to: number;
}
export interface TableRow {
  readonly cells: readonly string[];
  /** For each column, the one its cell begins in. */
  readonly from: readonly number[];
  readonly bold: boolean;
  readonly whole: boolean;
}
export interface Table {
  readonly kind: 'table';
  readonly rows: readonly TableRow[];
  /** Where its columns are, to know it again on the next page. */
  readonly columns: readonly Span[];
  /** Lines are drawn around its cells. */
  readonly ruled: boolean;
}
export interface Band {
  readonly rows: Row[];
  columns: Span[];
}
interface Open extends TableRow {
  cells: string[];
  from: number[];
  bold: boolean;
  first: number;
  down: number;
}

export const overlaps = (a: Span, b: Span): boolean => a.from < b.to && b.from < a.to;
const MOST_WORK = 5_000_000;
const middleOf = ({ from, to }: Span): number => (from + to) / 2;
const middle = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** The lines within a table: those between its rows, and those between its columns. */
export interface Lines {
  readonly level: readonly number[];
  readonly upright: readonly Rule[];
}

class Maker {
  readonly #columns: readonly Span[];
  /** Whether each cell stands in a box of its own. */
  readonly #boxed: boolean;
  /** Lines stand between its rows only if there are about as many of them. */
  readonly #parted: boolean;
  readonly #pitch: number;
  #doubt = false;
  /** The row that is read. */
  #at = 0;
  readonly #many: boolean;

  constructor(private readonly band: Band, private readonly lines: Lines, private readonly fromRight: boolean) {
    this.#many = lines.upright.length * band.rows.length * band.columns.length > MOST_WORK;
    this.#doubt = this.#many;
    const columns = this.#many ? band.columns : this.#withoutBetween(band.columns);
    this.#columns = fromRight ? [...columns].reverse() : columns;
    const [first, last] = [band.rows[0] as Row, band.rows.at(-1) as Row];
    this.#parted = lines.level.filter((at) => at > first.down && at < last.down).length >= 2;
    const between = columns.slice(1).filter((column, index) => lines.upright.some(({ at }) => at > middleOf(columns[index] as Span) && at < middleOf(column)));
    this.#boxed = this.#parted && between.length === columns.length - 1;
    this.#pitch = middle(band.rows.slice(1).map((row, index) => row.down - (band.rows[index] as Row).down));
  }

  /** The lines on both sides of a piece. */
  #boxOf(piece: Piece, row: Row): Span | undefined {
    const y = row.down - 0.3 * row.size;
    let [left, right] = [-Infinity, Infinity];
    for (const { at, from, to } of this.lines.upright) {
      if (from > y || to < y) continue;
      if (at <= piece.from + 1) left = Math.max(left, at);
      if (at >= piece.to - 1) right = Math.min(right, at);
    }
    return left === -Infinity || right === Infinity ? undefined : { from: left, to: right };
  }

  /** What stands in the middle of a cell over two columns makes no third one between them. */
  #withoutBetween(columns: readonly Span[]): readonly Span[] {
    if (this.lines.upright.length === 0) return columns;
    const within = new Map(columns.map((column) => [column, { all: 0, over: 0 }]));
    for (const row of this.band.rows) {
      for (const piece of row.pieces) {
        const column = columns.find((one) => overlaps(one, piece));
        const count = column && within.get(column);
        if (!count) continue;
        const box = this.#boxOf(piece, row);
        count.all += 1;
        if (box && columns.filter((one) => one !== column && middleOf(one) > box.from && middleOf(one) < box.to).length > 1) count.over += 1;
      }
    }
    return columns.filter((column) => ((count) => count === undefined || count.all === 0 || count.over < count.all)(within.get(column)));
  }

  /** The columns a piece goes over: those in one box with it, where other rows have lines between them. */
  #over(piece: Piece, row: Row): number[] {
    const own = this.#columns.flatMap((column, index) => (overlaps(column, piece) ? [index] : []));
    if (row.pieces.length >= this.#columns.length || this.lines.upright.length === 0 || this.#many) return own;
    const box = this.#boxOf(piece, row);
    if (!box) return own;
    const { from: left, to: right } = box;
    const all = this.#columns.flatMap((column, index) => (middleOf(column) > left && middleOf(column) < right ? [index] : []));
    const isParted = all.slice(1).every((index, at) => {
      const [a, b] = [middleOf(this.#columns[index] as Span), middleOf(this.#columns[all[at] as number] as Span)];
      return this.lines.upright.some((line) => line.at > Math.min(a, b) && line.at < Math.max(a, b));
    });
    return all.length > 1 && isParted && !row.pieces.some((other) => other !== piece && overlaps(box, other)) ? all : own;
  }

  /** Whether a lone piece stands as others of its column do: at one of its edges, or in its middle. */
  #isAligned(piece: Piece, row: Row): boolean {
    const at = this.band.rows.indexOf(row, this.#at);
    const others = this.band.rows.slice(Math.max(0, at - 25), at + 25).flatMap((one) => (one === row ? [] : one.pieces.filter((other) => overlaps(other, piece))));
    return others.length === 0 || others.some((other) => Math.abs(other.from - piece.from) < 3 || Math.abs(other.to - piece.to) < 3 || Math.abs(middleOf(other) - middleOf(piece)) < 3);
  }

  #opened(row: Row): Open {
    const [cells, from] = [this.#columns.map(() => ''), this.#columns.map((_, index) => index)];
    const bold = row.pieces.every((piece) => piece.bold);
    const [only] = row.pieces;
    if (row.over && only) return { cells: cells.map((_, index) => (index === 0 ? only.text : '')), from, bold, whole: true, first: row.down, down: row.down };
    for (const piece of this.fromRight ? [...row.pieces].reverse() : row.pieces) {
      const over = this.#over(piece, row);
      const [first = 0] = over;
      if (over.length === 1 && row.pieces.length < this.#columns.length && first > 0 && !this.#isAligned(piece, row)) this.#doubt = true;
      for (const index of over) {
        cells[index] = this.#put(cells[index] as string, piece.text);
        if (over.length > 1) from[index] = first;
      }
    }
    return { cells, from, bold, whole: false, first: row.down, down: row.down };
  }

  #put(before: string, text: string): string {
    if (before === '' || text === '') return before + text;
    // Two figures in one cell stay two.
    const both = hasFigure(before) && hasFigure(text);
    if (both) this.#doubt = true;
    return `${before}${both ? ';' : ''} ${text}`;
  }

  #goesOn(last: Open, next: Open, row: Row): boolean {
    if (last.whole || next.whole) return false;
    const both = next.cells.some((cell, index) => hasFigure(cell) && hasFigure(last.cells[index] as string));
    if (this.#parted) {
      if (this.lines.level.some((at) => at > last.down - 0.2 * row.size && at < row.down)) return false;
      if (this.#boxed) return true;
      // Lines may part groups of rows and not each of them.
      const rows = both || (last.cells[0] !== '' && next.cells[0] !== '' && hasDigits(last.cells.slice(1)) && hasDigits(next.cells.slice(1)));
      this.#doubt ||= rows;
      return !rows;
    }
    if (next.cells[0] !== '') return false;
    // A row whose first cell is empty is one of its own, or goes on in the cells of the one above.
    const step = row.down - last.down;
    if (step > 1.5 * row.size || row.pieces.length > 1 || hasDigits(next.cells)) {
      this.#doubt ||= hasDigits(next.cells);
      return false;
    }
    if (step > 0.9 * this.#pitch) this.#doubt = true;
    return true;
  }

  rows(): Open[] {
    const rows: Open[] = [];
    for (const [at, row] of this.band.rows.entries()) {
      this.#at = at;
      const [next, last] = [this.#opened(row), rows.at(-1)];
      if (last && this.#goesOn(last, next, row)) {
        last.cells = last.cells.map((cell, index) => this.#put(cell, next.cells[index] as string));
        last.from = last.from.map((from, index) => Math.min(from, next.from[index] as number));
        last.down = next.down;
        last.bold &&= next.bold;
      } else rows.push(next);
    }
    return rows;
  }

  /** From left to right. */
  get columns(): readonly Span[] {
    return this.fromRight ? [...this.#columns].reverse() : this.#columns;
  }

  get doubt(): boolean {
    return this.#doubt;
  }
}

/** Where another table begins, right below or a little further down: it has names of its own, or stands far away. */
function begins(rows: readonly Open[], index: number, pitch: number, isRuled: boolean): 'names' | 'gap' | undefined {
  const [row, before, below] = [rows[index] as Open, rows[index - 1] as Open, rows[index + 1]];
  if (index < 2 || below === undefined) return undefined;
  const isFull = row.cells.filter((cell) => cell !== '').length > 1 && !row.whole;
  if (isFull && row.bold && !below.bold && !rows.slice(1, index).some(({ bold }) => bold) && !hasDigits(row.cells)) return 'names';
  if (isRuled || row.first - before.down <= Math.max(1.8 * pitch, 24)) return undefined;
  return isFull && !hasDigits(row.cells) && hasDigits(below.cells) ? 'names' : 'gap';
}

export function tablesOf(band: Band, lines: Lines, fromRight: boolean, counts: Counts): Table[] {
  const maker = new Maker(band, lines, fromRight);
  const rows = maker.rows();
  const pitch = middle(rows.slice(1).map((row, index) => row.first - (rows[index] as Open).down));
  const isRuled = lines.level.length > 2 || lines.upright.length > 1;
  const tables: Open[][] = [];
  let doubt = maker.doubt;
  for (const [index, row] of rows.entries()) {
    const why = begins(rows, index, pitch, isRuled);
    // Whether the names above hold behind a gap nobody can say: they are not said.
    if (why === 'gap') doubt = true;
    if (index === 0 || why !== undefined) tables.push([]);
    (tables.at(-1) as Open[]).push(row);
  }
  if (doubt) counts.unreadStyles += 1;
  return tables.map((some) => ({ kind: 'table', rows: some, columns: maker.columns, ruled: isRuled }));
}
