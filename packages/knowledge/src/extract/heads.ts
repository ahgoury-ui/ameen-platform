/**
 * Which rows of a table name its columns, and how far down those names hold. A figure under a
 * name that is not its own is the worst that can happen here, and a figure without a name is not:
 * names are said only where the file marks them or shows them apart from the rows below, and only
 * until something comes that may be another row of names.
 */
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
  /** `false`: its cells do not stand in the columns of the first row. */
  readonly fits?: boolean;
}

/** A longer text is no name. */
export const MAX_NAME = 200;
const YEAR = /(?<![\p{N}.,:])(?:19|20|١٩|٢٠)[\d٠-٩]{2}(?![\p{N}]|[.,:]\p{N})/gu;
/** An amount and nothing more is no name either. */
const CURRENCY = '(?:SAR|AED|USD|EUR|GBP|KWD|QAR|BHD|OMR|JOD|EGP|[$€£]|ريال|درهم|دينار|جنيه)';
const AMOUNT = new RegExp(`^${CURRENCY}?\\s*[-+]?\\p{N}[\\p{N}.,٫٬]*\\s*${CURRENCY}?$`, 'iu');
const isYear = (cell: string): boolean => /^\s*(?:19|20|١٩|٢٠)[\d٠-٩]{2}\s*$/u.test(cell);
const yearOf = (cell: string): number => Number(cell.trim().replace(/[٠-٩]/g, (sign) => String(sign.charCodeAt(0) - 0x660)));
/** What stands in the place of a figure and never names a column. */
const VALUES = /^(?:[-–—✓✔✗✘×/]+|free(?: of charge)?|none|nil|yes|no|n\/?a|unlimited|included|on request|not available|مجان[ًا]*|مجاني|نعم|لا|لا يوجد|بدون|مشمول|غير محدود|عند الطلب|غير متوفر)$/iu;

export const isBlank = (text: string | undefined): boolean => text === undefined || text.trim() === '';
export const hasDigits = (cells: readonly string[]): boolean => cells.some(hasFigure);
export const isWhole = ({ cells, whole }: Row): boolean => whole === true || cells.length === 1;
export const startOf = ({ from }: Row, column: number): number => from?.[column] ?? column;
const goesOver = (row: Row): boolean => row.cells.some((_, column) => startOf(row, column) !== column);
/** The columns in which a cell with a text begins. */
export const filled = (row: Row): number[] => row.cells.flatMap((cell, column) => (startOf(row, column) === column && !isBlank(cell) ? [column] : []));

/** A text with every figure in it as one sign. */
const shape = (cell: string | undefined): string => (cell === undefined || cell.length > MAX_NAME ? '' : isYear(cell) ? 'year' : cell.replace(/\p{N}+(?:[.,]\p{N}+)*/gu, '#').trim());
/** Whether a cell with a figure can be a name: "Fee 2026" and "Up to 5 kg" can, "350" and "10%" cannot. */
const canName = (cell: string): boolean => isYear(cell) || (/\p{L}/u.test(cell) && !cell.includes('%') && !AMOUNT.test(cell.trim()));

/** The texts of a row that could name columns. `undefined`: one of them never does. */
function namesIn(row: Row): number[] | undefined {
  if (isWhole(row)) return undefined;
  const columns = filled(row);
  const isName = (column: number): boolean => ((cell) => cell.length <= MAX_NAME && !VALUES.test(cell.trim()))(row.cells[column] as string);
  // A text alone beside an empty corner may name its column as well.
  return (columns.length > 1 || (columns[0] ?? 0) > 0) && columns.every(isName) ? columns : undefined;
}

/**
 * Whether a row below the names may name columns itself. It is asked of every row: what ends the
 * names there is only what they lose, and what is not noticed is a figure under a wrong name.
 * `isOver`: whether there are figures below in a column.
 */
export function mayName(row: Row, above: Row | undefined, below: Row | undefined, isOver: (column: number) => boolean): boolean {
  const columns = namesIn(row);
  if (!columns) return false;
  const values = columns.filter((column) => column > 0);
  // "On request" in every column is a value.
  if (values.length > 1 && new Set(values.map((column) => row.cells[column])).size === 1) return false;
  const figures = values.filter((column) => hasFigure(row.cells[column] as string));
  if (figures.length === 0) return row.looks === true || values.some(isOver);
  if (!figures.every((column) => canName(row.cells[column] as string))) return false;
  const isOther = (column: number): boolean => ((own) => own !== shape(above?.cells[column]) && own !== shape(below?.cells[column]))(shape(row.cells[column]));
  return row.looks === true ? figures.some(isOther) : figures.every(isOther) && values.some(isOver);
}

/** Whether the first row of a file that has no marks can be its names: they differ, and nothing in it is an amount, a value or a long text, or begins with a figure that is no year. */
export function canHead(cells: readonly string[]): boolean {
  const said = cells.filter((cell) => !isBlank(cell));
  const isName = (cell: string): boolean => cell.length <= MAX_NAME && !VALUES.test(cell.trim()) && (!hasFigure(cell) || isYear(cell) || (canName(cell) && !/^\P{L}*\p{N}/u.test(cell)));
  return new Set(said).size === said.length && said.every(isName);
}

export interface Heads {
  /** How many rows name the columns. */
  readonly rows: number;
  readonly doubt: boolean;
}
const NONE: Heads = { rows: 0, doubt: false };

/** Whether bold letters over the others are names, by what they say. */
function asNames(row: Row, below: readonly Row[], from: number): 'yes' | 'maybe' | 'no' {
  const columns = namesIn(row);
  if (!columns) return 'no';
  const figures = columns.filter((column) => hasFigure(row.cells[column] as string));
  if (figures.length === 0) return 'yes';
  if (!figures.every((column) => canName(row.cells[column] as string))) return 'no';
  const years = figures.filter((column) => isYear(row.cells[column] as string)).map((column) => yearOf(row.cells[column] as string));
  // A year by itself may be a sum. Years one after the other are none.
  if (years.length > 0 && (years.length < 2 || years.some((year, index) => index > 0 && Math.abs(year - (years[index - 1] as number)) !== 1))) return 'no';
  const shapes = figures.map((column) => shape(row.cells[column]));
  for (let at = from; at < below.length; at += 1) {
    const { cells } = below[at] as Row;
    if (figures.some((column, index) => shape(cells[column]) === shapes[index])) return 'no';
  }
  return figures.some((column) => hasFigure((row.cells[column] as string).replace(YEAR, ''))) ? 'maybe' : 'yes';
}

/**
 * Whether the rows from `at` on begin with names. There is one row of them, or, where the file
 * says which of its cells go over several columns, one for those and one for the columns below.
 */
export function headsOf(rows: readonly Row[], at = 0): Heads {
  const first = rows[at];
  if (!first || rows.length < at + 2 || isWhole(first) || (filled(first).length < 2 && !(goesOver(first) && isBlank(first.cells[0]))) || !(first.names || first.looks === true)) return NONE;
  const isLike = (row: Row | undefined): row is Row => row !== undefined && !isWhole(row) && (first.names ? row.names : row.looks === true);
  let count = 1;
  while (count < 3 && goesOver(rows[at + count - 1] as Row) && isLike(rows[at + count])) count += 1;
  const next = rows[at + count];
  // One more row of the same look, or nothing below: which of them names what, nobody can say.
  if (!next || isLike(next)) return NONE;
  if (first.names) return { rows: count, doubt: false };
  const found = Array.from({ length: count }, (_, index) => asNames(rows[at + index] as Row, rows, at + count));
  if (found.includes('no')) return { rows: 0, doubt: true };
  return { rows: count, doubt: found.includes('maybe') };
}
