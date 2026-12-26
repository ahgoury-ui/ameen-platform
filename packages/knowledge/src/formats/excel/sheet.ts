/** Reads the cells of one sheet, and leaves out what the sheet does not show. */
import type { Collector } from '../../extract/blocks.js';
import { refused } from '../../reading/refused.js';
import { isOn, unshaped } from '../packed/package.js';
import type { Attributes, Handler } from '../packed/xml.js';
import { Joined } from '../../text/raised.js';
import { TextReader, seenOn, type CellLook, type CellText } from './book.js';
import type { Formats } from './numbers.js';

export interface Cell {
  readonly text: string;
  readonly bold: boolean;
}
export interface SheetRow {
  readonly number: number;
  readonly cells: Map<number, Cell>;
  /** A cell of it is not seen: it is a row all the same, and no sentence. */
  left?: boolean;
}
export interface Merge {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

const [MOST_CELLS, MOST_COLUMN, MOST_ROW, MOST_MERGES] = [400_000, 16_384, 1_048_576, 20_000];
const MOST_LETTERS = 32_000_000;
const USUAL: CellLook = { format: 'General', bold: false, seen: 'seen', ground: 'FFFFFF' };

/** `B7` as its column and its row, both from 1. */
export function placeOf(reference: string): readonly [column: number, row: number] {
  const [, letters, digits] = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(reference) ?? [];
  if (letters === undefined) throw refused('malformed');
  const column = [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
  const row = Number(digits);
  if (column > MOST_COLUMN || row < 1 || row > MOST_ROW) throw refused('malformed');
  return [column, row];
}

export interface Book {
  readonly texts: readonly CellText[];
  readonly looks: readonly CellLook[];
  readonly formats: Formats;
}

export class Sheet implements Handler {
  readonly rows: SheetRow[] = [];
  readonly merges: Merge[] = [];
  readonly #hiddenRanges: (readonly [from: number, to: number])[] = [];
  /** For each column whether it is hidden. */
  #hiddenColumns: readonly boolean[] | undefined;
  /** Letters of all its cells. */
  #letters = 0;
  #rowsHidden = false;
  #row: { readonly number: number; readonly hidden: boolean; readonly cells: Map<number, Cell>; last: number; left?: boolean } | undefined;
  #cell: { readonly column: number; readonly type: string; readonly look: CellLook; value: string; formula: boolean; valued: boolean } | undefined;
  #reading = false;
  /** The text that stands in the cell itself. */
  readonly #own = new TextReader();
  /** Rows that are there and not shown: they leave no gap between the others. */
  readonly hiddenRows: number[] = [];
  #cells = 0;

  constructor(private readonly into: Collector, private readonly book: Book) {}

  open(name: string, given: Attributes): void {
    if (name === 'x:c') this.#openCell(given);
    else if (name === 'x:v') {
      this.#reading = this.#cell !== undefined;
      if (this.#cell) this.#cell.valued = true;
    } else if (name === 'x:f' && this.#cell) this.#cell.formula = true;
    else if (this.#cell) this.#own.open(name, given);
    else if (name === 'x:row') this.#openRow(given);
    else if (name === 'x:sheetFormatPr') this.#rowsHidden = given.has('zeroHeight') && isOn(given.get('zeroHeight'));
    else if (name === 'x:col') {
      // They stand before all rows.
      if (this.#row) throw refused('malformed');
      if ((given.has('hidden') && isOn(given.get('hidden'))) || (given.has('width') && Number(given.get('width')) < 0.3)) this.#hiddenRanges.push([Number(given.get('min')), Number(given.get('max'))]);
      if (this.#hiddenRanges.length > MOST_COLUMN) throw refused('malformed');
    } else if (name === 'x:mergeCell') {
      const [from = '', to = from] = (given.get('ref') ?? '').split(':');
      const [[left, top], [right, bottom]] = [placeOf(from), placeOf(to)];
      if (this.merges.length >= MOST_MERGES || right < left || bottom < top) throw refused('malformed');
      this.merges.push({ top, bottom, left, right });
    }
  }

  #openRow(given: Attributes): void {
    const number = Number(given.get('r') ?? (this.rows.at(-1)?.number ?? 0) + 1);
    // Rows and cells come in their order. Where they do not, one program shows the first of a place and another the last.
    if (!Number.isInteger(number) || number <= (this.#row?.number ?? 0) || number > MOST_ROW) throw refused('malformed');
    const hidden = given.has('hidden') ? isOn(given.get('hidden')) : this.#rowsHidden;
    this.#row = { number, hidden: hidden || (given.has('ht') && Number(given.get('ht')) < 2), cells: new Map(), last: 0 };
  }

  #openCell(given: Attributes): void {
    const row = this.#row;
    if (!row) throw refused('malformed');
    const [column, at] = given.has('r') ? placeOf(given.get('r') as string) : [row.last + 1, row.number];
    if (at !== row.number || column <= row.last || column > MOST_COLUMN) throw refused('malformed');
    row.last = column;
    this.#cells += 1;
    if (this.#cells > MOST_CELLS) throw refused('too_large');
    this.#cell = { column, type: given.get('t') ?? 'n', look: this.book.looks[Number(given.get('s') ?? 0)] ?? USUAL, value: '', formula: false, valued: false };
  }

  close(name: string): void {
    if (name === 'x:v') this.#reading = false;
    else if (name === 'x:c') this.#endCell();
    else if (name === 'x:row') {
      if (this.#row && this.#row.cells.size > 0) this.rows.push(this.#row);
      else if (this.#row?.hidden) this.hiddenRows.push(this.#row.number);
    } else if (this.#cell) this.#own.close(name);
  }

  text(text: string): void {
    if (this.#reading && this.#cell) this.#cell.value += text;
    else if (this.#cell) this.#own.text(text);
  }

  /** Whether rows nobody uses are hidden, so that a gap between two rows is not seen. */
  get gapsHidden(): boolean {
    return this.#rowsHidden;
  }

  #endCell(): void {
    const [row, cell, own] = [this.#row, this.#cell, this.#own.take()];
    this.#cell = undefined;
    if (!row || !cell) return;
    // Text may be the result of a formula and empty. A number may not: the result was never saved.
    if (cell.formula && (!cell.valued || (cell.value === '' && cell.type !== 'str'))) throw refused('not_calculated');
    const { look, column } = cell;
    const said = cell.type === 'inlineStr' ? own : cell.type === 's' ? this.#shared(cell.value) : cell.value;
    if (said === '' || said === undefined) return;
    // One text may stand in many cells.
    this.#letters += typeof said === 'string' ? said.length : said.reduce((sum, { text: part }) => sum + part.length + 8, 0);
    if (this.#letters > MOST_LETTERS) throw refused('too_large');
    if (row.hidden || this.#isHidden(column)) {
      if (typeof said !== 'string' || said.trim() !== '') this.into.hiddenParts += 1;
      return;
    }
    const text = (typeof said === 'string' ? this.#whole(said, cell) : this.#runs(said, look)).trim();
    if (text !== '') row.cells.set(column, { text, bold: typeof said === 'string' ? look.bold : said.every(({ text: part, look: own }) => part.trim() === '' || (own?.bold ?? look.bold)) });
    else row.left = true;
  }

  #isHidden(column: number): boolean {
    if (this.#hiddenColumns) return this.#hiddenColumns[column] === true;
    const steps = Array.from({ length: MOST_COLUMN + 2 }, () => 0);
    for (const [from, to] of this.#hiddenRanges) {
      if (!(from >= 1 && from <= to && from <= MOST_COLUMN)) continue;
      steps[Math.ceil(from)] = (steps[Math.ceil(from)] as number) + 1;
      const end = Math.min(MOST_COLUMN, Math.floor(to)) + 1;
      steps[end] = (steps[end] as number) - 1;
    }
    let open = 0;
    this.#hiddenColumns = steps.map((step) => (open += step) > 0);
    return this.#hiddenColumns[column] === true;
  }

  #shared(value: string): CellText | undefined {
    if (value === '') return undefined;
    const text = /^\d+$/.test(value) ? this.book.texts[Number(value)] : undefined;
    if (text === undefined) throw refused('malformed');
    return text;
  }

  /** A cell whose letters look alike. */
  #whole(said: string, { type, look }: { readonly type: string; readonly look: CellLook }): string {
    const text = this.#shown(type, said, look);
    if (look.seen === 'hidden' || text.trim() === '') {
      if (said.trim() !== '') this.into.hiddenParts += 1;
      return '';
    }
    if (look.seen === 'doubt' || (type === 'n' && this.book.formats.doubt)) this.into.unreadStyles += 1;
    return text;
  }

  /** A cell whose parts look different: each is seen or not. */
  #runs(runs: Exclude<CellText, string>, look: CellLook): string {
    const joined = new Joined();
    for (const { text: part, look: own } of runs) {
      const seen = own ? seenOn(own, look.ground) : look.seen;
      if (part.trim() !== '' && seen !== 'seen') this.into[seen === 'hidden' ? 'hiddenParts' : 'unreadStyles'] += 1;
      if (seen !== 'hidden') joined.add(part, own?.stand);
    }
    const text = joined.take();
    const shown = this.book.formats.text(text, look.format);
    if (shown.trim() === '' && text.trim() !== '') this.into.hiddenParts += 1;
    return shown;
  }

  #shown(type: string, value: string, look: CellLook): string {
    if (type === 'n') {
      const number = Number(value);
      if (value.trim() === '' || !Number.isFinite(number)) throw refused('malformed');
      return this.book.formats.number(number, look.format);
    }
    if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
    if (type === 'e') return value;
    if (type === 'd') return value.replace('T', ' ').replace(/ 00:00(?::00(?:\.0+)?)?Z?$/, '');
    return this.book.formats.text(unshaped(value), look.format);
  }
}
