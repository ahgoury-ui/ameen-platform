/** Puts the text of a page together: which of it is a paragraph, an item of a list or a row of a table. */
import type { Collector } from './blocks.js';
import type { Tag } from './tags.js';

interface Row {
  readonly cells: string[];
  /** Whether every cell so far is a heading. */
  names: boolean;
}

/** What says that a table only arranges the page: then its cells are parts of the page like any other. */
const ARRANGES = new Set(['table', 'ul', 'ol', 'dl', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** The first row names the columns when the page marks it so, or when it holds no figure and those below do. */
function namesIn(rows: readonly Row[]): readonly string[] | undefined {
  const [first, ...rest] = rows;
  if (!first || rest.length === 0 || first.cells.length < 2) return undefined;
  const digits = (cells: readonly string[]): boolean => cells.some((cell) => /\p{N}/u.test(cell));
  return first.names || (!digits(first.cells) && first.cells.every((cell) => cell.trim() !== '') && rest.every(({ cells }) => digits(cells))) ? first.cells : undefined;
}

export class Writer {
  #parts: string[] = [];
  level: number | undefined;
  inTitle = false;
  /** For each item that is open: whether something of it was written. */
  readonly #items: boolean[] = [];
  #lists = 0;
  #rows: Row[] | undefined;
  #inCell = false;

  constructor(private readonly into: Collector) {}

  write(text: string): void {
    this.#parts.push(text);
  }

  #take(): string {
    const text = this.#parts.join('');
    this.#parts = [];
    return text;
  }

  flush(): void {
    if (this.#inCell) {
      this.write(' ');
      return;
    }
    const text = this.#take();
    if (this.inTitle) this.into.title ??= text.replace(/\s+/g, ' ').trim().slice(0, 300) || undefined;
    else if (this.level !== undefined || this.#items.length === 0) this.into.add(text, this.level);
    else if (text.trim() !== '') {
      const said = this.#items[this.#items.length - 1] as boolean;
      this.into.item(text, this.#items.length - (said ? 0 : 1));
      this.#items[this.#items.length - 1] = true;
    }
  }

  #endCell(): void {
    if (!this.#inCell) return;
    this.#inCell = false;
    this.#rows?.at(-1)?.cells.push(this.#take());
  }

  /** Writes the table. `arranges`: as parts of the page, and what comes of it as well. */
  #endTable(arranges = false): void {
    const [rows = [], inCell] = [this.#rows, this.#inCell];
    this.#inCell = false;
    this.#rows = undefined;
    const rest = this.#take();
    if (arranges) {
      for (const cell of rows.flatMap(({ cells }) => cells)) this.into.add(cell);
      if (inCell) this.write(rest);
      return;
    }
    const names = namesIn(rows);
    let under = '';
    if (rows.length > 0) this.into.apart();
    for (const { cells } of names && rows.length > 1 ? rows.slice(1) : rows) {
      const said = cells.filter((cell) => cell.trim() !== '');
      // One cell over all columns heads the rows below it.
      if (names && said.length === 1 && cells.length === 1) under = said[0] as string;
      this.into.row(cells, cells.length === names?.length ? names : [], names && cells.length > 1 ? under : '');
    }
    this.into.apart();
    this.write(rest);
  }

  enter({ name, closing }: Tag, breaks: boolean): void {
    if (this.#rows && (ARRANGES.has(name) && !(closing && name === 'table'))) this.#endTable(true);
    if (breaks && !['tr', 'td', 'th'].includes(name)) this.flush();
    if (name === 'title') this.inTitle = !closing;
    if (/^h[1-6]$/.test(name)) this.level = closing ? undefined : Number(name[1]);
    if (name === 'br') this.write(' ');
    if (name === 'table') {
      if (!closing) this.#rows = [];
      else if (this.#rows) {
        this.#endCell();
        this.#endTable();
      }
    }
    if (name === 'tr' || name === 'td' || name === 'th') this.#cell(name, closing);
    if (['li', 'dt', 'dd'].includes(name)) this.#item(name, closing);
    if (name === 'ul' || name === 'ol' || name === 'dl') {
      if (this.#items.length === 0) this.into.apart();
      this.#lists = Math.max(0, this.#lists + (closing ? -1 : 1));
      if (closing) this.#items.length = Math.min(this.#items.length, this.#lists);
    }
  }

  #cell(name: string, closing: boolean): void {
    if (!this.#rows) {
      // A table that arranges the page, or a cell without a table.
      if (name === 'tr' || !closing) this.flush();
      return;
    }
    this.#endCell();
    if (closing) return;
    if (name === 'tr') this.#rows.push({ cells: [], names: true });
    else {
      if (this.#rows.length === 0) this.#rows.push({ cells: [], names: true });
      const row = this.#rows.at(-1) as Row;
      if (name === 'td') row.names = false;
      this.#take();
      this.#inCell = true;
    }
  }

  #item(name: string, closing: boolean): void {
    if (name === 'dd') {
      // What is said of a term stands under it.
      this.#items.length = 0;
      if (!closing) this.#items.push(true);
    } else if (name === 'dt') {
      this.#items.length = 0;
      if (!closing) this.#items.push(false);
    } else {
      // A new item ends the one before it in the same list, where the page left out the end.
      this.#items.length = Math.min(this.#items.length, Math.max(0, this.#lists - 1));
      if (!closing) this.#items.push(false);
    }
  }

  /** The page is over. */
  end(): void {
    this.#endCell();
    if (this.#rows) this.#endTable();
    this.flush();
  }
}
