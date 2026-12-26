/** Puts the text of a page together: which of it is a paragraph, an item of a list or a row of a table. */
import { withRaised, type Stand } from '../text/raised.js';
import type { Collector } from './blocks.js';
import { writeTable, type Row } from './table.js';
import type { Tag } from './tags.js';

/** What says that a table only arranges the page: then its cells are parts of the page like any other. */
const ARRANGES = new Set(['table', 'ul', 'ol', 'dl', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

export class Writer {
  #parts: string[] = [];
  level: number | undefined;
  inTitle = false;
  /** For each item that is open: whether something of it was written. */
  readonly #items: boolean[] = [];
  #lists = 0;
  #rows: Row[] | undefined;
  #inCell = false;
  /** Whether what comes stands above or below its line. */
  #stand: Stand | undefined;

  constructor(private readonly into: Collector) {}

  write(text: string): void {
    if (this.#stand === undefined) this.#parts.push(text);
    else this.#parts.push(withRaised(this.#parts.pop() ?? '', text, this.#stand));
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
    // A table within an item says something of that item, and the list goes on behind it.
    if (this.#items.length > 0) this.into.within(() => writeTable(this.into, rows));
    else writeTable(this.into, rows);
    this.write(rest);
  }

  enter({ name, closing }: Tag, breaks: boolean): void {
    if (this.#rows && (ARRANGES.has(name) && !(closing && name === 'table'))) this.#endTable(true);
    if (breaks && !['tr', 'td', 'th'].includes(name)) this.flush();
    if (name === 'sup' || name === 'sub') this.#stand = closing ? undefined : name === 'sup' ? 'up' : 'down';
    else if (breaks) this.#stand = undefined;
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
