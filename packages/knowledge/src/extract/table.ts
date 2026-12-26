/**
 * Writes the rows of a table, each with the names of its columns. Every format has its tables
 * written here, so that one reads like another. A figure under the wrong name is worse than one
 * without a name: where it is not certain which row names the columns, or which name a cell stands
 * under, an approver is told, and a cell that fits no name is said without one.
 */
import type { Collector } from './blocks.js';
import { hasFigure } from '../text/raised.js';

export interface Row {
  /** One text for each column. What goes over several is there for each of them. */
  readonly cells: string[];
  /** For each column, the one its cell begins in. Without it, each cell has one column. */
  readonly from?: readonly number[];
  /** The file says that it names the columns. */
  names: boolean;
  /** It looks as if it did: its letters are bold, say. */
  readonly looks?: boolean;
  /** One cell over all columns. */
  readonly whole?: boolean;
}
export interface Told {
  /** Is told the number of each row before it is written, for a table that goes over several pages. */
  readonly at?: (row: number) => void;
  /** Whether a first row without a figure names the columns as soon as the one below it has one. */
  readonly loose?: boolean;
}

export const hasDigits = (cells: readonly string[]): boolean => cells.some(hasFigure);
const isBlank = (text: string | undefined): boolean => text === undefined || text.trim() === '';
const YEAR = /(?<![\p{N}.,:])(?:19|20|١٩|٢٠)[\d٠-٩]{2}(?![\p{N}]|[.,:]\p{N})/gu;
const isWhole = ({ cells, whole }: Row): boolean => whole === true || cells.length === 1;
const startOf = ({ from }: Row, column: number): number => from?.[column] ?? column;
const goesOver = (row: Row): boolean => !isWhole(row) && row.cells.some((_, column) => startOf(row, column) !== column);

/** Whether names that hold figures are names all the same: "Fee 2026" over figures is. "2000 SAR" over "900 SAR" is a figure like those. */
function namesWithFigures(cells: readonly string[], below: readonly Row[], looks: boolean): 'yes' | 'maybe' | 'no' {
  const years = cells.filter((cell) => hasFigure(cell) && cell.replace(YEAR, '').trim() === '').map((cell) => Number(cell.trim().replace(/[٠-٩]/g, (sign) => String(sign.charCodeAt(0) - 0x660))));
  if (years.length > 0 && !(looks && years.length > 1 && years.every((year, index) => index === 0 || Math.abs(year - (years[index - 1] as number)) === 1))) return 'no';
  const shape = (cell: string): string => cell.replace(/\p{N}+(?:[.,]\p{N}+)*/gu, '#').trim();
  const found = cells.map((cell, column) => {
    if (!hasFigure(cell)) return 'yes';
    const rest = cell.replace(YEAR, '');
    if (rest.trim() === '') return 'yes';
    if (!/\p{L}/u.test(rest) || below.some((row) => !isBlank(row.cells[column]) && shape(row.cells[column] as string) === shape(cell))) return 'no';
    // "Up to 5 kg" may name a column, where it looks like a name.
    return hasFigure(rest) ? (looks ? 'maybe' : 'no') : 'yes';
  });
  return found.includes('no') ? 'no' : found.includes('maybe') ? 'maybe' : 'yes';
}

interface Heads {
  /** How many rows name the columns. */
  readonly rows: number;
  readonly doubt: boolean;
}

/** Whether the first of these rows names the columns. */
export function namesFirst(rows: readonly Row[], loose = false): Heads {
  const none = { rows: 0, doubt: false };
  const [first, ...rest] = rows;
  if (!first || rest.length === 0 || first.cells.length < 2 || isWhole(first)) return none;
  if (first.names) return { rows: 1, doubt: false };
  const next = rest.find((row) => !isWhole(row));
  const looks = first.looks === true && next !== undefined && next.looks !== true;
  // The corner over the names of the rows may be empty.
  const filled = first.cells.every((cell, column) => !isBlank(cell) || column === 0) && first.cells.filter((cell) => !isBlank(cell)).length > 1;
  if (!filled && !looks) return none;
  const below = rest.filter((row) => !isWhole(row));
  const figures = hasDigits(first.cells);
  const named = figures ? namesWithFigures(first.cells, below, looks) : 'yes';
  if (named === 'no') return { rows: 0, doubt: looks };
  if (looks) return { rows: 1, doubt: named === 'maybe' };
  return next !== undefined && (loose ? hasDigits(next.cells) : below.every(({ cells }) => hasDigits(cells))) ? { rows: 1, doubt: true } : none;
}

/** The rows that name the columns: a name over several columns may have names of its own below it. */
function headsOf(rows: readonly Row[], loose: boolean): Heads {
  let over = 0;
  while (over < 2 && over < rows.length - 2 && goesOver(rows[over] as Row) && !hasDigits((rows[over] as Row).cells) && !isWhole(rows[over + 1] as Row)) over += 1;
  if (over === 0) return namesFirst(rows, loose);
  const last = rows[over] as Row;
  // Below the names over several columns stand their own, or the first figures.
  if (last.names || !hasDigits(last.cells) || namesWithFigures(last.cells, rows.slice(over + 1), true) === 'yes') return { rows: over + 1, doubt: false };
  return { rows: over, doubt: false };
}

/** What each column is called, with the name above that goes over it. */
function namesOf(heads: readonly Row[]): string[] {
  const wide = Math.max(...heads.map(({ cells }) => cells.length));
  return Array.from({ length: wide }, (_, column) => [...new Set(heads.map(({ cells }) => (cells[column] ?? '').trim()))].filter((name) => name !== '').join(' '));
}

interface Fields {
  readonly values: readonly string[];
  readonly names: readonly string[];
}

/** Each cell once, without a name. */
const bare = (row: Row): Fields => ({ values: row.cells.filter((_, column) => startOf(row, column) === column), names: [] });

/** The cells of a row by the names they stand under. `undefined`: they do not stand under them. */
function fieldsOf(row: Row, head: Row, names: readonly string[]): Fields | undefined {
  const { cells } = row;
  if (cells.length !== names.length) return undefined;
  if (row.from === undefined && head.from === undefined) return { values: cells, names };
  const [own, over] = [cells, head.cells].map((all, which) => all.map((_, column) => startOf(which === 0 ? row : head, column)));
  const starts = (of: readonly number[] = []): number[] => of.filter((start, column) => start === column);
  const isLine = (of: readonly number[] = [], column: number): boolean => column === of.length || of[column] === column;
  // Each cell stands under whole names, or within one.
  const [mine, theirs] = [starts(own), starts(over)];
  const endOf = (all: readonly number[], index: number): number => all[index + 1] ?? cells.length;
  const crossed = mine.some((start, index) => {
    const end = endOf(mine, index);
    return !(isLine(over, start) && isLine(over, end)) && !theirs.some((from, at) => from <= start && endOf(theirs, at) >= end);
  });
  // Borders that are not quite in line: as many cells as names are still one under the other.
  if (crossed) return mine.length === theirs.length ? { values: mine.map((column) => cells[column] as string), names: theirs.map((column) => names[column] as string) } : undefined;
  // Cells that share one name are said apart, one cell under several names with each.
  const said = cells.flatMap((_, column) => (own?.[column] === column || (names[column] !== names[column - 1] && names[column] !== '') ? [column] : []));
  return { values: said.map((column) => cells[column] as string), names: said.map((column) => names[column] as string) };
}

export function writeTable(into: Collector, all: readonly Row[], { at, loose = false }: Told = {}): void {
  // What stands over the whole table before its names is said of it as a sentence is.
  const begins = all.findIndex((row) => !isWhole(row));
  const titles = begins < all.length - 1 ? Math.max(0, begins) : 0;
  for (const [index, { cells }] of all.slice(0, titles).entries()) {
    at?.(index);
    into.add(cells[0] ?? '');
  }
  const rows = all.slice(titles);
  const heads = headsOf(rows, loose);
  if (heads.doubt) into.unreadStyles += 1;
  const names = heads.rows > 0 ? namesOf(rows.slice(0, heads.rows)) : undefined;
  let [under, unfit] = ['', false];
  if (rows.length > 0) into.apart();
  for (const [index, row] of rows.entries()) {
    if (index < heads.rows) continue;
    at?.(titles + index);
    const cells = isWhole(row) ? row.cells.slice(0, 1) : row.cells;
    // One cell over all columns heads the rows below it.
    if (names && isWhole(row) && !isBlank(cells[0])) under = cells[0] as string;
    if (isWhole(row)) {
      into.row(cells);
      continue;
    }
    const fields = names ? fieldsOf(row, rows[heads.rows - 1] as Row, names) : undefined;
    unfit ||= names !== undefined && fields === undefined;
    const { values, names: said } = fields ?? bare(row);
    into.row(values, said, names ? under : '');
  }
  if (unfit) into.unreadStyles += 1;
  into.apart();
}
