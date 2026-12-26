/** Reads an Excel file: its sheets one after the other, each a place of its own. Nothing is calculated. */
import type { Collector } from '../../extract/blocks.js';
import { hasDigits, type Row } from '../../extract/table.js';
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

/** Says what is in a merged cell in each row it goes over, and gives how far to the right each of its first cells goes. */
function merged({ rows, merges }: Sheet): ReadonlyMap<string, number> {
  const wide = new Map<string, number>();
  const at = new Map(rows.map((row) => [row.number, row]));
  const numbers = rows.map(({ number }) => number);
  let work = 0;
  for (const { top, bottom, left, right } of merges) {
    if (right > left) wide.set(`${top}:${left}`, right);
    const cell = at.get(top)?.cells.get(left);
    // The first of the rows below it.
    let [low, high] = [0, numbers.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((numbers[middle] as number) <= top) low = middle + 1;
      else high = middle;
    }
    for (let index = low; cell && index < rows.length && (numbers[index] as number) <= bottom; index += 1) {
      work += 1;
      if (work > MOST_MERGED) throw refused('too_large');
      const row = rows[index] as SheetRow;
      if (!row.cells.has(left)) row.cells.set(left, cell);
    }
  }
  return wide;
}

type Texts = readonly string[];
const textsIn = (row: SheetRow): Texts => [...row.cells.values()].map(({ text }) => text);
const isBold = (row: SheetRow): boolean => [...row.cells.values()].every(({ bold }: Cell) => bold);

/** Rows that belong together, with the rows at their beginning that name the columns. */
class Region {
  readonly rows: SheetRow[] = [];

  constructor(private readonly wide: ReadonlyMap<string, number>) {}

  /** Whether this row names columns, seen from the one below it. */
  names(row: SheetRow, below: SheetRow | undefined): boolean {
    return row.cells.size > 1 && below !== undefined && !hasDigits(textsIn(row)) && (isBold(row) ? !isBold(below) || this.#spans(row) : hasDigits(textsIn(below)));
  }

  #spans(row: SheetRow): boolean {
    return [...row.cells.keys()].some((column) => this.wide.has(`${row.number}:${column}`));
  }

  write(into: Collector): void {
    const { rows } = this;
    if (rows.length === 0) return;
    const columns = [...new Set(rows.flatMap(({ cells }) => [...cells.keys()]))].sort((a, b) => a - b);
    if (columns.length > MOST_COLUMNS) throw refused('malformed');
    let heads = 0;
    // A name over several columns has names of its own below it.
    while (heads < 3 && heads < rows.length - 1 && !hasDigits(textsIn(rows[heads] as SheetRow)) && this.#spans(rows[heads] as SheetRow)) heads += 1;
    if (heads > 0 || this.names(rows[0] as SheetRow, rows[1])) heads += 1;
    const named = rows.slice(0, heads).map((row) => this.#filled(row, columns));
    const names = columns.map((_, index) => [...new Set(named.map((cells) => cells[index] as string))].filter((name) => name !== '').join(' '));
    const lines: Row[] = rows.slice(heads).map((row) => ({ cells: row.cells.size === 1 && columns.length > 1 && (isBold(row) || this.#spans(row)) ? [...textsIn(row)] : columns.map((column) => row.cells.get(column)?.text ?? ''), names: false }));
    writeRows(into, heads > 0 && lines.length > 0 ? names : undefined, lines);
    if (heads > 0 && lines.length === 0) for (const row of rows) into.row(textsIn(row));
  }

  #filled(row: SheetRow, columns: readonly number[]): Texts {
    let [text, until] = ['', 0];
    return columns.map((column) => {
      const own = row.cells.get(column)?.text;
      if (own !== undefined) [text, until] = [own, this.wide.get(`${row.number}:${column}`) ?? column];
      return column <= until ? text : '';
    });
  }
}

function writeRows(into: Collector, names: Texts | undefined, rows: readonly Row[]): void {
  let under = '';
  into.apart();
  for (const { cells } of rows) {
    if (cells.length === 1 && names && names.length > 1) under = cells[0] as string;
    into.row(cells, names && cells.length === names.length ? names : [], cells.length > 1 ? under : '');
  }
  into.apart();
}

function writeSheet(into: Collector, sheet: Sheet): void {
  const wide = merged(sheet);
  const { rows } = sheet;
  let region = new Region(wide);
  const end = (): void => {
    region.write(into);
    region = new Region(wide);
  };
  for (const [index, row] of rows.entries()) {
    const [before, below] = [rows[index - 1], rows[index + 1]];
    const gap = before !== undefined && row.number > before.number + 1;
    // A line by itself, above a table or below one, is a sentence and no row.
    const alone = row.cells.size === 1 && (region.rows.length === 0 || gap || below === undefined || below.number > row.number + 1) && !(region.rows.length > 0 && !gap && region.rows.every(({ cells }) => cells.size === 1));
    if (alone || (gap && region.names(row, below))) end();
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
