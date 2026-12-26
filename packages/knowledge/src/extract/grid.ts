/** A table while it is read, whose cells may go over several columns or rows. */
import { refused } from '../reading/refused.js';
import type { Collector } from './blocks.js';
import { writeTable } from './table.js';

const MOST_COLUMNS = 200;

interface GridRow {
  readonly cells: string[];
  readonly from: number[];
  names: boolean | 'style';
  readonly bold: boolean[];
  whole: boolean;
}

/** A table whose cells may go over several columns or rows. What they hold is said for each of them. */
export class Grid {
  readonly #rows: GridRow[] = [];
  /** A part of the page put into a table to arrange it: headings stand in it. */
  arranges = false;
  /** Texts in cells that another one covers. */
  #covered = 0;
  /** Cells that go on in the rows below, by the column they begin in. */
  readonly #down = new Map<number, { readonly text: string; readonly span: number; readonly bold: boolean; left: number }>();

  row(before = 0): void {
    this.#rows.push({ cells: Array.from({ length: before }, () => ''), from: Array.from({ length: before }, (_, column) => column), bold: Array.from({ length: before }, () => false), names: false, whole: false });
  }

  get rows(): number {
    return this.#rows.length;
  }

  /** What is known of a row only when it is over: whether it names the columns, or is one cell. */
  ended(row: { readonly names?: boolean | 'style'; readonly whole?: boolean }): void {
    const last = this.#rows.at(-1);
    if (last) Object.assign(last, row);
  }

  drop(): void {
    this.#rows.pop();
  }

  cell(text: string, span: number, goesOn: boolean, bold = false): void {
    const row = this.#rows.at(-1);
    if (!row) return;
    const start = row.cells.length;
    const above = goesOn ? this.#rows.at(-2)?.cells[start] : undefined;
    if (above !== undefined && text.trim() !== '' && text.trim() !== above.trim()) this.#covered += 1;
    for (let column = 0; column < span; column += 1) {
      row.cells.push(above ?? text);
      row.from.push(start);
      row.bold.push(above === undefined ? bold : this.#rows.at(-2)?.bold[start] === true);
    }
    if (row.cells.length > MOST_COLUMNS) throw refused('malformed');
  }

  /** What comes down from the rows above into the columns that are next. */
  #fromAbove(): void {
    const { cells } = this.#rows.at(-1) as GridRow;
    for (let one = this.#down.get(cells.length); one; one = this.#down.get(cells.length)) {
      one.left -= 1;
      if (one.left === 0) this.#down.delete(cells.length);
      this.cell(one.text, one.span, false, one.bold);
    }
  }

  /** A cell as HTML has it, which says itself over how many columns and rows it goes. A column further than any page has is none of a table. */
  cellOver(text: string, across: number, down: number, bold: boolean): void {
    this.#fromAbove();
    const { cells } = this.#rows.at(-1) as GridRow;
    const start = cells.length;
    // Many pages say 100 for "all there are".
    const free = [...this.#down.keys()].reduce((most, column) => (column > start ? Math.min(most, column) : most), MOST_COLUMNS);
    const span = Math.max(1, Math.min(across, free - start));
    this.cell(text, span, false, bold);
    if (down > 1) this.#down.set(start, { text, span, bold, left: down - 1 });
  }

  /** The row is over: what goes on in it from above stands at its end as well. */
  endRow(): void {
    const row = this.#rows.at(-1);
    if (!row) return;
    const last = Math.max(-1, ...this.#down.keys());
    this.#fromAbove();
    while (row.cells.length <= last) {
      this.cell('', 1, false);
      this.#fromAbove();
    }
    if (row.cells.length === 0) this.drop();
    row.whole = row.from.length > 0 && row.from.every((start) => start === 0);
  }

  /** What goes on in rows below ends with its part of the table. */
  endPart(): void {
    this.#down.clear();
  }

  /** Without the columns in which no cell begins. */
  #narrow(): readonly GridRow[] {
    const wide = this.#rows.reduce((most, { cells }) => Math.max(most, cells.length), 0);
    const begun = Array.from({ length: wide }, () => false);
    for (const { from } of this.#rows) for (const start of from) begun[start] = true;
    if (begun.every(Boolean)) return this.#rows;
    const place = begun.reduce<number[]>((all, is) => [...all, (all.at(-1) ?? -1) + (is ? 1 : 0)], []);
    return this.#rows.map((row) => ({ ...row, cells: row.cells.filter((_, column) => begun[column]), bold: row.bold.filter((_, column) => begun[column]), from: row.from.filter((_, column) => begun[column]).map((start) => place[start] as number) }));
  }

  /** All of it in one line, for a table within a cell of another. */
  flat(into?: Collector): string {
    if (into) into.hiddenParts += this.#covered;
    return this.#rows.map(({ cells, from }) => cells.filter((cell, column) => cell !== '' && from[column] === column).join(', ')).join('; ');
  }

  /** `boxes`: a table of one column is a box around a text. */
  write(into: Collector, boxes = true): void {
    into.hiddenParts += this.#covered;
    const rows = this.#narrow();
    const wide = rows.reduce((most, { cells }) => Math.max(most, cells.length), 0);
    if (this.arranges || (boxes && wide < 2)) for (const cell of rows.flatMap(({ cells, from }) => cells.filter((_, column) => from[column] === column))) into.add(cell);
    // One cell over all columns says what the rows below it are.
    else writeTable(into, rows.map((row) => ({ ...row, whole: row.whole && row.cells.length === wide })));
  }
}
