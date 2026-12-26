/**
 * Makes tables of rows whose pieces stand under each other and have no lines around them. A PDF
 * does not say what a cell is, so a table is one uninterrupted run of rows with the same columns:
 * a heading, a line by itself or a gap ends it, and what does not stand clearly under the first
 * row does not fit. Figures are never put together by a guess.
 */
import { AMOUNT, kindOf } from '../../extract/heads.js';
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
  /** For each cell whether its letters are bold. */
  readonly bold: readonly boolean[];
  /** Each of its cells stands clearly in one column of the first row. */
  readonly fits: boolean;
  /** It has fewer cells than the table has columns, and nobody can say for certain which are empty. */
  readonly loose?: boolean;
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
function goingOn({ rows, columns }: Band, lines: readonly Edge[]): ReadonlySet<Row> {
  const [from, to] = [Math.min(...columns.map((column) => column.from)) + 5, Math.max(...columns.map((column) => column.to)) - 5];
  const over = lines.filter((line) => covers(line, from, to)).map(({ at }) => at);
  const going = new Set<Row>();
  let [next, parted, begun] = [0, 0, false];
  for (const [index, row] of rows.entries()) {
    const [above, before, figures] = [rows[index - 1], next, row.pieces.some(({ text }) => hasFigure(text))];
    while (next < over.length && (over[next] as number) < heightOf(row)) next += 1;
    if (index === 0 || next > before) [parted, begun] = [parted + 1, false];
    else if (above && (row.down - above.down > 1.6 * row.size || row.pieces.length >= columns.length || (figures && begun))) return new Set();
    else going.add(row);
    begun ||= figures;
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

interface Said {
  cells: string[];
  bold: boolean[];
  fits: boolean;
  /** Its pieces, where they cannot be put to the columns. */
  readonly own?: (Span & { text: string; readonly bold: boolean })[];
}

/** Whether a cell begins with a figure or is an amount. */
export const hasValue = ({ cells }: Pick<TableRow, 'cells'>): boolean => cells.some((cell) => AMOUNT.test(cell.trim()) || /^\P{L}*\p{N}/u.test(cell));
/** Whether a row may name the columns of a table that begins with it. */
export const isLikeNames = (row: Pick<TableRow, 'cells' | 'bold'>): boolean => row.cells.filter((cell) => cell !== '').length > 1 && (row.bold.every(Boolean) || !hasValue(row));

/**
 * Which cells of a row are empty is certain below a row that has something in every column, up to
 * one with fewer cells that may be the names of another table. Else, as when names at one side
 * and figures at the other are seen as two columns, only a row with as many cells as any has them all.
 */
function inPlace(rows: readonly Said[], side: Span, fromRight: boolean): TableRow[] {
  const isFull = ({ cells, own }: Said): boolean => !own && !cells.includes('');
  let isSure = !rows.slice(0, rows.findIndex(isFull)).some(hasValue) && rows.some(isFull);
  const shown = rows.map((row) => {
    const { cells, bold, own } = row;
    if (isFull(row)) isSure = true;
    else if (isLikeNames(row) && cells[0] !== '') isSure = false;
    if (own) {
      const read = [...own].sort((a, b) => (fromRight ? b.from - a.from : a.from - b.from));
      const corner = read[0] && overlaps(read[0], side) ? [] : [{ text: '', bold: false }];
      return { cells: [...corner, ...read].map(({ text }) => text), bold: [...corner, ...read].map((one) => one.bold) };
    }
    if (isSure) return { cells, bold };
    const kept = cells.flatMap((cell, column) => (cell !== '' || column === 0 ? [column] : []));
    return { cells: kept.map((column) => cells[column] as string), bold: kept.map((column) => bold[column] === true) };
  });
  const most = Math.max(...shown.map(({ cells }) => cells.length));
  return shown.map((row, index) => ({ ...row, fits: (rows[index] as Said).fits, loose: row.cells.length < most }));
}

/** One table of rows that stand under each other: `under` are the columns of the first of them, and those that were found below it. */
function tableOf(rows: readonly Row[], size: number, going: ReadonlySet<Row>, fromRight: boolean, counts: Counts): Table {
  const spans = (row: Row): Span[] => row.pieces.map(({ from, to }) => ({ from, to }));
  const all = rows.reduce<Span[]>((columns, row) => (going.has(row) ? columns : (fitted(columns, row, fromRight) ?? columns)), spans(rows[0] as Row));
  let under = spans(rows[0] as Row);
  const said: Said[] = [];
  const isClear = ({ pieces }: Row): boolean => pieces.every((one) => one.loose !== true && under.filter((span) => overlaps(span, one)).length === 1);
  // Where the columns are, the rows with something in all of them say: a name over two columns stands between them.
  const full = rows.filter((row) => !going.has(row) && row.pieces.length === all.length);
  const sure = full.length === 0 ? all : all.map((_, column) => full.map(({ pieces }): Span => pieces[column] as Span).reduce(widen));
  const isPut = (row: Row): boolean => fitted(all, row, fromRight) !== undefined && row.pieces.every((one) => sure.filter((span) => overlaps(span, one)).length === 1);
  for (const row of rows) {
    const last = said.at(-1);
    const goesOn = last !== undefined && going.has(row);
    const fits = isClear(row) && (goesOn || row.pieces.length === under.length) && (goesOn || row.pieces.every((one, index) => overlaps(under[index] as Span, one)));
    if (fits && !goesOn) under = under.map((span, index) => widen(span, row.pieces[index] as Span));
    const { cells, bold } = goesOn ? last : { cells: all.map(() => ''), bold: all.map(() => true) };
    for (const one of row.pieces) {
      const at = Math.max(0, all.findIndex((column) => overlaps(column, one)));
      cells[at] = join(cells[at] as string, one.text, counts);
      bold[at] &&= one.bold;
    }
    if (goesOn) {
      last.fits &&= fits;
      for (const one of last.own ? row.pieces : []) {
        const over = last.own?.find((above) => overlaps(above, one));
        if (over) over.text = join(over.text, one.text, counts);
        else last.own?.push({ from: one.from, to: one.to, text: one.text, bold: one.bold });
      }
    }
    else said.push({ cells, bold, fits, ...(isPut(row) ? {} : { own: row.pieces.map(({ from, to, text, bold: isBold }) => ({ from, to, text, bold: isBold })) }) });
  }
  return { kind: 'table', size, rows: inPlace(fromRight ? said.map((row) => ({ ...row, cells: [...row.cells].reverse(), bold: [...row.bold].reverse() })) : said, all.at(fromRight ? -1 : 0) as Span, fromRight) };
}

/**
 * A label that stands for several rows is set beside any of them, often the middle one, and nothing
 * says which it is for. Where a row with figures has none, those right above and below it are no
 * labels of their rows: they are taken out of them and said by themselves.
 */
export function placed(rows: readonly TableRow[]): { readonly rows: readonly TableRow[]; readonly labels: readonly string[] } {
  /** Whether a row has no label and values like those beside the label. */
  const isOpen = (row: TableRow | undefined, { cells }: TableRow): boolean => row?.cells[0] === '' && row.cells.some((cell, column) => hasFigure(cell) && (cells.slice(1).every((one) => one === '') || kindOf(cell) === kindOf(cells[column])));
  const labels: string[] = [];
  const left = rows.flatMap((row, index): TableRow[] => {
    const [label = '', ...rest] = row.cells;
    const isAlone = rest.every((cell) => cell === '');
    if (label === '' || !(isAlone || rest.some(hasFigure)) || !(isOpen(rows[index - 1], row) || isOpen(rows[index + 1], row))) return [row];
    labels.push(label);
    return isAlone ? [] : [{ ...row, cells: ['', ...rest] }];
  });
  return { rows: left, labels };
}

export function tablesOf(band: Band, fromRight: boolean, lines: readonly Edge[], counts: Counts): Piecewise[] {
  const { rows, columns } = band;
  const found: (Extract<Piecewise, { readonly table: Table }> | { readonly alone: Row; names: boolean })[] = [];
  const going = new Set(goingOn(band, lines));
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
