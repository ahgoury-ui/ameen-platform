/**
 * Makes tables of rows whose pieces stand under each other and have no lines around them. A PDF
 * does not say what a cell is, so a table is one uninterrupted run of rows with the same columns:
 * a heading, a line by itself or a gap ends it, and what does not stand clearly under the first
 * row does not fit. Figures are never put together by a guess.
 */
import { hasFigure } from '../../text/raised.js';
import type { Counts } from './levels.js';
import { covers, heightOf, type Edge } from './edges.js';
import type { Row } from './lines.js';

export type { Counts };
export interface Span {
  readonly from: number;
  readonly to: number;
}
export interface TableRow {
  readonly cells: readonly string[];
  readonly bold: boolean;
  /** Each of its cells stands clearly in one column of the first row. */
  readonly fits: boolean;
}
export interface Table {
  readonly kind: 'table';
  readonly rows: readonly TableRow[];
  readonly size: number;
  /** Something stands right above it that may name its columns as well: none of its rows can be said to. */
  readonly unnamed?: boolean;
}
export interface Band {
  readonly rows: Row[];
  columns: Span[];
}

const MOST_COLUMNS = 200;
/** Whether a row stands as near above others as the first two of them to each other. */
export const isNear = (above: Row, [first, second]: readonly Row[]): boolean => first !== undefined && first.down - above.down < 1.6 * ((second?.down ?? Infinity) - first.down);
export const widen = (a: Span, b: Span): Span => ({ from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) });
export const overlaps = (a: Span, b: Span): boolean => a.from < b.to && b.from < a.to;
const middle = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** Two texts of one cell. Two figures stay two. */
export function join(before: string, text: string, counts: Counts): string {
  if (before === '' || text === '') return before + text;
  const both = hasFigure(before) && hasFigure(text);
  if (both) counts.unreadStyles += 1;
  return `${before}${both ? ';' : ''} ${text}`;
}

/** Rows that belong together, or one that stands by itself between two tables. */
export type Piecewise = { readonly table: Table } | { readonly alone: Row; readonly names: boolean };

/**
 * Which rows go on in the cells of the row above them, where a line parts each row from the next:
 * those with no line before them. Where two rows with figures stand between two lines, the lines
 * part something else.
 */
function goingOn({ rows, columns }: Band, fromRight: boolean, lines: readonly Edge[]): ReadonlySet<Row> {
  const [from, to] = [Math.min(...columns.map((column) => column.from)) + 5, Math.max(...columns.map((column) => column.to)) - 5];
  const over = lines.filter((line) => covers(line, from, to)).map(({ at }) => at);
  const side = columns.at(fromRight ? -1 : 0) as Span;
  const figuresOf = ({ pieces }: Row): number[] => pieces.filter(({ text }) => hasFigure(text)).map((piece) => columns.findIndex((column) => overlaps(column, piece)));
  const going = new Set<Row>();
  let [next, parted, begun]: [number, number, Set<number>] = [0, 0, new Set()];
  for (const [index, row] of rows.entries()) {
    const [above, before, figures] = [rows[index - 1], next, figuresOf(row)];
    while (next < over.length && (over[next] as number) < heightOf(row)) next += 1;
    if (index === 0 || next > before) [parted, begun] = [parted + 1, new Set()];
    else if (above && (row.down - above.down > 1.6 * row.size || row.pieces.length >= columns.length || figures.some((column) => begun.has(column)) || (figures.length > 0 && begun.size > 0 && row.pieces.some((piece) => overlaps(piece, side))))) return new Set();
    else going.add(row);
    for (const column of figures) begun.add(column);
  }
  return parted > 2 ? going : new Set();
}

/** Puts a row to the columns above it. `undefined`: one of its pieces goes over two of them, or two stand in one. */
export function fitted(columns: readonly Span[], { pieces }: Row, fromRight: boolean): Span[] | undefined {
  if (pieces.length > MOST_COLUMNS || columns.length > MOST_COLUMNS) return undefined;
  // As many pieces as there are columns, from the same one on: each is of its own, also where a short name stands in the middle and nothing below it is under it.
  const side = fromRight ? -1 : 0;
  if (pieces.length === columns.length && overlaps(columns.at(side) as Span, pieces.at(side) as Span)) {
    const each = columns.map((column, index) => widen(column, pieces[index] as Span));
    if (!each.some((column, index) => index > 0 && overlaps(column, each[index - 1] as Span))) return each;
  }
  const next = [...columns];
  const taken = new Set<number>();
  for (const piece of pieces) {
    const over = columns.flatMap((column, index) => (overlaps(column, piece) ? [index] : []));
    const [index] = over;
    if (over.length > 1 || (index !== undefined && taken.has(index))) return undefined;
    if (index === undefined) next.push({ from: piece.from, to: piece.to });
    else {
      taken.add(index);
      next[index] = widen(next[index] as Span, piece);
    }
  }
  next.sort((a, b) => a.from - b.from);
  return next.some((column, index) => index > 0 && overlaps(column, next[index - 1] as Span)) || next.length > MOST_COLUMNS ? undefined : next;
}

/** One table of rows that stand under each other: `under` are the columns of the first of them, and those that were found below it. */
function tableOf(rows: readonly Row[], size: number, going: ReadonlySet<Row>, fromRight: boolean, counts: Counts): Table {
  const spans = (row: Row): Span[] => row.pieces.map(({ from, to }) => ({ from, to }));
  const all = rows.reduce<Span[]>((columns, row) => (going.has(row) ? columns : (fitted(columns, row, fromRight) ?? columns)), spans(rows[0] as Row));
  let under = spans(rows[0] as Row);
  const said: { cells: string[]; bold: boolean; fits: boolean }[] = [];
  const isClear = ({ pieces }: Row): boolean => pieces.every((one) => one.loose !== true && under.filter((span) => overlaps(span, one)).length === 1);
  for (const row of rows) {
    const last = said.at(-1);
    const goesOn = last !== undefined && going.has(row);
    const fits = isClear(row) && (goesOn || row.pieces.length === under.length) && (goesOn || row.pieces.every((one, index) => overlaps(under[index] as Span, one)));
    if (fits && !goesOn) under = under.map((span, index) => widen(span, row.pieces[index] as Span));
    const cells = goesOn ? last.cells : all.map(() => '');
    for (const one of row.pieces) {
      const at = Math.max(0, all.findIndex((column) => overlaps(column, one)));
      cells[at] = join(cells[at] as string, one.text, counts);
    }
    const bold = row.pieces.every((one) => one.bold);
    if (goesOn) [last.bold, last.fits] = [last.bold && bold, last.fits && fits];
    else said.push({ cells, bold, fits });
  }
  return { kind: 'table', size, rows: fromRight ? said.map((row) => ({ ...row, cells: [...row.cells].reverse() })) : said };
}

export function tablesOf(band: Band, fromRight: boolean, lines: readonly Edge[], counts: Counts): Piecewise[] {
  const { rows, columns } = band;
  const found: (Extract<Piecewise, { readonly table: Table }> | { readonly alone: Row; names: boolean })[] = [];
  const going = new Set(goingOn(band, fromRight, lines));
  const size = middle(rows.map((row) => row.size));
  // From the last line of a row to the first of the next one: the least there is is what parts two rows.
  const steps = rows.slice(1).flatMap((row, index) => (row.pieces.length > 1 && !going.has(row) ? [row.down - (rows[index] as Row).down] : []));
  const pitch = steps.reduce((least, step) => Math.min(least, step), Infinity);
  let open: Row[] = [];
  const side = columns.at(fromRight ? -1 : 0) as Span;
  const end = (): void => {
    const [first, above] = [open[0], found.at(-1)];
    if (first) {
      // A line right above that does not stand where the names begin may be the upper of two rows of them.
      const unnamed = above !== undefined && 'alone' in above && isNear(above.alone, open) && !above.alone.pieces.some((piece) => overlaps(side, piece));
      if (unnamed) above.names = true;
      const table = tableOf(open, size, going, fromRight, counts);
      found.push({ table: unnamed ? { ...table, unnamed } : table });
    }
    open = [];
  };
  for (const row of rows) {
    const [piece, last] = [row.pieces[0], open.at(-1)];
    const step = last ? row.down - last.down : 0;
    if (row.pieces.length === 1 && piece && !going.has(row)) {
      const isUnder = last?.pieces.some((one) => one.bold === piece.bold && !hasFigure(one.text) && overlaps(one, piece)) === true;
      // A text right below a text, alone in its row, goes on in it.
      if (isUnder && !overlaps(side, piece) && step <= Math.min(1.5 * row.size, 0.9 * pitch) && !hasFigure(piece.text)) going.add(row);
      else if (!last || piece.bold || piece.size > 1.1 * size || step > 1.4 * Math.min(pitch, 2 * row.size)) {
        end();
        found.push({ alone: row, names: !piece.bold && piece.size <= 1.1 * Math.max(size, last?.size ?? 0) });
        continue;
      }
    } else if (last && step > 1.5 * pitch + 1) end();
    open.push(row);
  }
  end();
  return found;
}
