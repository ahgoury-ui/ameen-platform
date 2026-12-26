/** Puts the text of a page together: which of it is a paragraph, an item of a list or a row of a table. */
import { Joined, type Stand } from '../text/raised.js';
import type { Collector } from './blocks.js';
import { Grid } from './grid.js';
import type { Tag } from './tags.js';

/** What says that a table only arranges the page: then its cells are parts of the page like any other. */
const ARRANGES = new Set(['table', 'ul', 'ol', 'dl', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

export class Writer {
  readonly #said = new Joined();
  level: number | undefined;
  inTitle = false;
  /** For each item that is open: whether something of it was written. */
  readonly #items: boolean[] = [];
  #lists = 0;
  #grid: Grid | undefined;
  /** The cell that is open. */
  #cell: { readonly across: number; readonly down: number } | undefined;
  /** What is known of the row that is open: whether all its cells are names. */
  #names = true;
  /** Whether the open cell has bold letters, and whether it has others. */
  #looks = { bold: false, plain: false };
  /** Elements that are open and make letters bold. */
  #bold = 0;
  #inHead = false;
  #inRow = false;
  /** Whether what comes stands above or below its line. */
  #stand: Stand | undefined;

  constructor(private readonly into: Collector) {}

  write(text: string): void {
    this.#said.add(text, this.#stand);
    if (this.#cell && text.trim() !== '') this.#looks[this.#bold > 0 ? 'bold' : 'plain'] = true;
  }

  flush(): void {
    if (this.#cell) {
      this.write(' ');
      return;
    }
    const text = this.#said.take();
    if (this.inTitle) this.into.title ??= text.replace(/\s+/g, ' ').trim().slice(0, 300) || undefined;
    else if (this.level !== undefined || this.#items.length === 0) this.into.add(text, this.level);
    else if (text.trim() !== '') {
      const said = this.#items[this.#items.length - 1] as boolean;
      this.into.item(text, this.#items.length - (said ? 0 : 1));
      this.#items[this.#items.length - 1] = true;
    }
  }

  #endCell(): void {
    const cell = this.#cell;
    this.#cell = undefined;
    if (cell) this.#grid?.cellOver(this.#said.take(), cell.across, cell.down, this.#looks.bold && !this.#looks.plain);
    this.#looks = { bold: false, plain: false };
  }

  #endRow(): void {
    this.#endCell();
    if (!this.#inRow) return;
    this.#grid?.ended({ names: this.#names || this.#inHead });
    this.#grid?.endRow();
    [this.#inRow, this.#names] = [false, true];
  }

  /** Writes the table. `arranges`: as parts of the page, and what comes of it as well. */
  #endTable(arranges = false): void {
    const [grid = new Grid(), inCell] = [this.#grid, this.#cell !== undefined];
    this.#grid = this.#cell = undefined;
    this.#inHead = this.#inRow = false;
    const rest = this.#said.take();
    grid.arranges = arranges;
    // A table within an item says something of that item, and the list goes on behind it.
    if (this.#items.length > 0 && !arranges) this.into.within(() => grid.write(this.into, false));
    else grid.write(this.into, false);
    if (inCell || !arranges) this.write(rest);
  }

  enter(tag: Tag, breaks: boolean): void {
    const { name, closing } = tag;
    if (this.#grid && (ARRANGES.has(name) && !(closing && name === 'table'))) this.#endTable(true);
    if (breaks && !['tr', 'td', 'th'].includes(name)) this.flush();
    if (name === 'sup' || name === 'sub') this.#stand = closing ? undefined : name === 'sup' ? 'up' : 'down';
    else if (breaks) this.#stand = undefined;
    if (name === 'b' || name === 'strong') this.#bold = Math.max(0, this.#bold + (closing ? -1 : 1));
    if (name === 'title') this.inTitle = !closing;
    if (/^h[1-6]$/.test(name)) this.level = closing ? undefined : Number(name[1]);
    if (name === 'br') this.write(' ');
    if (name === 'table') {
      if (!closing) this.#grid = new Grid();
      else if (this.#grid) {
        this.#endRow();
        this.#endTable();
      }
    }
    if (['thead', 'tbody', 'tfoot'].includes(name) && this.#grid) {
      this.#endRow();
      this.#grid.endPart();
      this.#inHead = name === 'thead' && !closing;
    }
    if (name === 'tr' || name === 'td' || name === 'th') this.#inTable(tag);
    if (['li', 'dt', 'dd'].includes(name)) this.#item(name, closing);
    if (name === 'ul' || name === 'ol' || name === 'dl') {
      if (this.#items.length === 0) this.into.apart();
      this.#lists = Math.max(0, this.#lists + (closing ? -1 : 1));
      if (closing) this.#items.length = Math.min(this.#items.length, this.#lists);
    }
  }

  #inTable({ name, closing, across, down }: Tag): void {
    if (!this.#grid) {
      // A table that arranges the page, or a cell without a table.
      if (name === 'tr' || !closing) this.flush();
      return;
    }
    this.#endCell();
    if (name === 'tr') this.#endRow();
    if (!closing) {
      if (!this.#inRow) this.#grid.row();
      this.#inRow = true;
      if (name === 'tr') return;
      if (name === 'td') this.#names = false;
      this.#said.take();
      // A cell that is marked as a name is shown in bold letters.
      [this.#cell, this.#bold] = [{ across, down }, name === 'th' ? 1 : 0];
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
    this.#endRow();
    if (this.#grid) this.#endTable();
    this.flush();
  }
}
