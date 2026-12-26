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
  /** The file says that it names the columns. `style`: a style says it, as PowerPoint does of any new table, so that its words are looked at as well. */
  names: boolean | 'style';
  /** For each column whether the letters of its cell are bold. */
  readonly bold?: readonly boolean[];
  /** One cell over all columns. */
  readonly whole?: boolean;
  /** `false`: its cells do not stand in the columns of the first row. */
  readonly fits?: boolean;
  /** Which of its columns are empty is not certain. */
  readonly loose?: boolean;
}

/**
 * What names of columns are taken from. `true`: what the file marks as such, or shows in bold
 * letters over rows that are not, or the first row of a CSV. `false`: only what the file marks,
 * so that a PDF and a CSV have none. This is the one place to choose it.
 */
export const NAMING = { byLooks: true };

/** A longer text is no name. */
export const MAX_NAME = 200;
const YEAR = /(?<![\p{N}.,:])(?:19|20|١٩|٢٠)[\d٠-٩]{2}(?![\p{N}]|[.,:]\p{N})/gu;
/** An amount and nothing more is no name either. */
const CURRENCY = '(?:SAR|AED|USD|EUR|GBP|KWD|QAR|BHD|OMR|JOD|EGP|[$€£]|ريال|درهم|دينار|جنيه)';
export const AMOUNT = new RegExp(`^${CURRENCY}?\\s*[-+]?\\p{N}[\\p{N}.,٫٬]*\\s*${CURRENCY}?$`, 'iu');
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

const isBold = ({ bold = [] }: Row, columns: readonly number[]): boolean => columns.length > 0 && columns.every((column) => bold[column] === true);
/** Whether the file marks a row as names or shows it as such. */
export const isNamed = (row: Row): boolean => row.names !== false || (NAMING.byLooks && isBold(row, filled(row)));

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

/** The kind of a value: an amount, a percentage, a date or time, words, or what else stands around its figures. A blank or a dash has none. */
export function kindOf(raw = ''): string {
  const cell = raw.slice(0, MAX_NAME).replace(/ ?[⁰¹²³⁴-⁹]+/gu, '').trim();
  if (/^[-–—/]*$/u.test(cell)) return '';
  if (/^[-+−]?[\p{N}.,٫٬]+\s*[%٪]$/u.test(cell)) return 'percentage';
  if (/^(?:\p{Nd}{1,4}([-/.])\p{Nd}{1,2}\1\p{Nd}{1,4}|\p{Nd}{1,2}:\p{Nd}{2}(?::\p{Nd}{2})?)$/u.test(cell)) return 'date';
  if (AMOUNT.test(cell)) return 'amount';
  return hasFigure(cell) ? cell.replace(/\p{N}+(?:[.,]\p{N}+)*/gu, '#') : 'words';
}

/** What the rows below some names hold, to find the first one that may be another row of names. */
export class Values {
  readonly #kinds: string[] = [];
  #above: readonly string[] = [];
  #bold: readonly boolean[] | undefined;

  /** `unmarked`: the format has no way to mark a row, so that also how long its figures are is looked at, `1 | 5` below `300 | 45`. */
  constructor(private readonly unmarked = false) {}

  /**
   * Whether a row ends the names above it. In bold letters it does whatever it says, also where only
   * some of its cells are and those above them were not: of two tables side by side. Where nothing
   * marks it, it does when a column goes on with another kind of value, or when all its values are
   * of one form, `SAR 10,000 | SAR 50,000`, and those above it were not.
   */
  ends(row: Row): boolean {
    const columns = filled(row).filter((column) => column > 0);
    const before = this.#bold;
    this.#bold = row.cells.map((cell, column) => (isBlank(cell) ? before?.[column] : row.bold?.[column]) ?? false);
    if (isBold(row, columns) || (before && isBold(row, columns.filter((column) => row.bold?.[column] === true && before[column] !== true)))) return true;
    let other = false;
    for (const column of columns) {
      const [kind, above] = [kindOf(row.cells[column]), this.#kinds[column]];
      if (kind === '') continue;
      other ||= above !== undefined && above !== kind;
      this.#kinds[column] = kind;
    }
    const forms = columns.map((column) => (isYear(row.cells[column] as string) ? 'year' : (row.cells[column] as string).slice(0, MAX_NAME).trim().replace(this.unmarked ? /\p{N}/gu : /\p{N}+(?:[.,]\p{N}+)*/gu, '#')));
    const isOne = (some: readonly string[]): boolean => some.length > 1 && some.every((form) => form === some[0] && (form === 'year' || form.includes('#')));
    other ||= isOne(forms) && this.#above.some((form) => form !== forms[0]);
    if (columns.length > 0) this.#above = forms;
    return other;
  }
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
  if (!first || rows.length < at + 2 || isWhole(first) || (filled(first).length < 2 && !(goesOver(first) && isBlank(first.cells[0]))) || !isNamed(first)) return NONE;
  const isLike = (row: Row | undefined): row is Row => row !== undefined && !isWhole(row) && (first.names === true ? row.names === true : isNamed(row));
  let count = 1;
  while (count < 3 && goesOver(rows[at + count - 1] as Row) && isLike(rows[at + count])) count += 1;
  const next = rows[at + count];
  // One more row of the same look, or nothing below: which of them names what, nobody can say.
  if (!next || isLike(next)) return NONE;
  if (first.names === true) return { rows: count, doubt: false };
  const found = Array.from({ length: count }, (_, index) => asNames(rows[at + index] as Row, rows, at + count));
  if (found.includes('no')) return { rows: 0, doubt: true };
  return { rows: count, doubt: found.includes('maybe') };
}
