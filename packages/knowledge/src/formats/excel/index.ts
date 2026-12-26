/** Reads an Excel file: its sheets one after the other, each a place of its own. Nothing is calculated. */
import type { Collector } from '../../extract/blocks.js';
import { writeTable, type Row } from '../../extract/table.js';
import { refused } from '../../reading/refused.js';
import { MAX_NAME } from '../../reading/place.js';
import { OfficeFile } from '../packed/package.js';
import { clean, oneLine } from '../../text/clean.js';
import { chosen } from '../packed/seen.js';
import { walk } from '../packed/xml.js';
import { countBeside, looksOf, sheetsOf, textsOf } from './book.js';
import { Formats } from './numbers.js';
import { Sheet, type Book, type Cell, type SheetRow } from './sheet.js';

const MOST_COLUMNS = 200;
const MOST_MERGED = 1_000_000;
/** The name Excel gives a sheet nobody named says nothing. */
const UNNAMED = /^(?:sheet|table|feuil|tabelle|hoja|ورقة|الورقة)\s*[\d٠-٩]*$/iu;

/** Says what is in a merged cell in each row it goes over, and gives how far to the right each of its first cells goes. What it covers is not seen. */
function merged({ rows, merges }: Sheet, into: Collector): ReadonlyMap<string, number> {
  const wide = new Map<string, number>();
  const numbers = rows.map(({ number }) => number);
  let work = 0;
  for (const { top, bottom, left, right } of merges) {
    // The first of the rows it goes over.
    let [low, high] = [0, numbers.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((numbers[middle] as number) < top) low = middle + 1;
      else high = middle;
    }
    const cell = numbers[low] === top ? rows[low]?.cells.get(left) : undefined;
    for (let index = low; index < rows.length && (numbers[index] as number) <= bottom; index += 1) {
      const row = rows[index] as SheetRow;
      const across = Math.min(right - left + 1, row.cells.size);
      work += 1 + across;
      if (work > MOST_MERGED) throw refused('too_large');
      const columns = across === row.cells.size ? [...row.cells.keys()] : Array.from({ length: across }, (_, at) => left + at);
      for (const column of columns) {
        if (column < left || column > right || (column === left && row.number === top)) continue;
        if (row.cells.delete(column)) into.hiddenParts += 1;
      }
      if (cell) row.cells.set(left, cell);
      if (right > left) wide.set(`${row.number}:${left}`, right);
    }
  }
  return wide;
}

const leftOf = ({ cells }: SheetRow): number => Math.min(...cells.keys());
type Texts = readonly string[];
const textsIn = (row: SheetRow): Texts => [...row.cells.values()].map(({ text }) => text);
const isBold = (row: SheetRow): boolean => [...row.cells.values()].every(({ bold }: Cell) => bold);

/** The rows of one table, each with a text for every column. */
class Region {
  readonly rows: SheetRow[] = [];

  constructor(private readonly wide: ReadonlyMap<string, number>) {}

  #rowsOf(rows: readonly SheetRow[], columns: readonly number[]): Row[] {
    const all = rows.map((row): Row => {
      const [cells, from]: [string[], number[]] = [[], []];
      let [until, start] = [0, 0];
      for (const [index, column] of columns.entries()) {
        const own = row.cells.get(column);
        if (own || column > until) [start, until] = [index, own ? (this.wide.get(`${row.number}:${column}`) ?? column) : column];
        cells.push(own?.text ?? (start === index ? '' : (cells[start] as string)));
        from.push(start);
      }
      const [side] = columns;
      // One cell at the beginning heads those below it when it is bold or goes over the others.
      const whole = columns.length > 1 && row.cells.size === 1 && (from.at(-1) === 0 || (side !== undefined && row.cells.get(side)?.bold === true));
      return { cells: whole ? [textsIn(row)[0] as string, ...cells.slice(1)] : cells, from, names: false, looks: isBold(row), whole };
    });
    // A cell beside those of the first row is of another table that stands right below it.
    const first = all.find((_, index) => (rows[index] as SheetRow).cells.size > 1);
    return first ? all.map((row) => ({ ...row, fits: row.cells.every((cell, index) => index === 0 || cell === '' || first.cells[index] !== '') })) : all;
  }

  #columns(rows: readonly SheetRow[]): number[] {
    return [...new Set(rows.flatMap(({ cells }) => [...cells.keys()]))].sort((a, b) => a - b);
  }

  /** `wanted`: a table above it has names. Says whether it has some itself. */
  write(into: Collector, wanted: boolean): boolean {
    const { rows } = this;
    if (rows.length === 0) return false;
    const columns = this.#columns(rows);
    if (columns.length > MOST_COLUMNS) throw refused('malformed');
    // Two tables side by side, or one with an empty column in it: its rows are said as the sheet has them.
    const apart = columns.filter((column, index) => index > 1 && index < columns.length - 1 && column > (columns[index - 1] as number) + 1 && !rows.some((row) => (this.wide.get(`${row.number}:${columns[index - 1] as number}`) ?? 0) >= column - 1));
    if (apart.length > 0) into.unreadStyles += 1;
    return writeTable(into, this.#rowsOf(rows, columns), { wanted });
  }
}

/** Whether there is an empty row between two, that is seen. */
function isGap(sheet: Sheet, from: number, to: number): boolean {
  if (to === from + 1 || sheet.gapsHidden) return false;
  const { hiddenRows } = sheet;
  let [low, high] = [0, hiddenRows.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((hiddenRows[middle] as number) <= from) low = middle + 1;
    else high = middle;
  }
  let next = from + 1;
  while (hiddenRows[low] === next && next < to) [low, next] = [low + 1, next + 1];
  return next < to;
}

function writeSheet(into: Collector, sheet: Sheet): void {
  const wide = merged(sheet, into);
  const { rows } = sheet;
  let region = new Region(wide);
  let named = false;
  // Behind a gap the names of the table above may hold or not: they are not said.
  const end = (): void => {
    named = region.write(into, named) || named;
    region = new Region(wide);
  };
  for (const [index, row] of rows.entries()) {
    const [before, below] = [rows[index - 1], rows[index + 1]];
    const gap = before !== undefined && isGap(sheet, before.number, row.number);
    // A line by itself, above a table or below one, is a sentence and no row.
    // Beside an empty corner it may be the name of some of its columns.
    const isBeside = (region.rows.length === 0 || gap) && below !== undefined && !isGap(sheet, row.number, below.number) && Math.min(leftOf(below), ...rows.slice(index + 2, index + 4).map(leftOf)) < leftOf(row);
    const alone = row.cells.size === 1 && !isBeside && row.left !== true && (region.rows.length === 0 || gap || below === undefined || isGap(sheet, row.number, below.number)) && !(region.rows.length > 0 && !gap && region.rows.every(({ cells }) => cells.size === 1));
    if (alone || gap) end();
    if (alone) into.add(textsIn(row)[0] as string);
    else region.rows.push(row);
  }
  end();
}

export async function readExcel(bytes: Uint8Array, into: Collector): Promise<void> {
  const file = new OfficeFile(bytes, 'excel');
  const { sheets, from1904 } = sheetsOf(file);
  const book: Book = { texts: textsOf(file), looks: looksOf(file), formats: new Formats(from1904) };
  for (const { name, part, number, hidden } of sheets) {
    if (hidden) into.hiddenParts += 1;
    if (hidden || part === '') continue;
    const sheet = new Sheet(into, book);
    walk(file.need(part), chosen(sheet, into));
    countBeside(file, part, into);
    if (sheet.rows.length === 0) continue;
    const short = oneLine(clean(name).text).slice(0, MAX_NAME).trim();
    into.place = { kind: 'sheet', number, ...(short === '' ? {} : { name: short }) };
    if (short !== '' && !UNNAMED.test(short)) into.add(short, 1);
    writeSheet(into, sheet);
  }
  file.countLeft(into);
}
