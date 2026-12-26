/** What is shared by the readers of Office files about whether a person would see a text, and about tables. */
import type { Collector } from '../../extract/blocks.js';
import { writeTable, type Row } from '../../extract/table.js';
import { refused } from '../../reading/refused.js';
import type { Attributes, Handler } from './xml.js';

/** Letters lower than this, in points, are not there to be read. */
export const TINY = 4;
/** What says only which page it is. */
export const ONLY_PAGE = /^[^\p{L}\p{N}]*(?:(?:page|p|صفحة|الصفحة|ص)[^\p{L}\p{N}]*)?[\d٠-٩]{0,4}[^\p{L}\p{N}]*(?:(?:of|من)[^\p{L}\p{N}]*[\d٠-٩]{0,4}[^\p{L}\p{N}]*)?$/iu;
const channels = (colour: string): number[] => [0, 2, 4].map((at) => Number.parseInt(colour.slice(at, at + 2), 16));
export const isColour = (value: string | undefined): value is string => value !== undefined && /^[0-9a-f]{6}$/i.test(value);

/** Whether letters of one colour on a ground of another are as good as not there. */
export function blends(letters: string, ground: string): boolean {
  const [a, b] = [channels(letters), channels(ground)];
  return a.every((value, index) => Math.abs(value - (b[index] as number)) < 40);
}

/** `ground` is not known: only pale letters are in doubt, because nearly every ground is white. */
export function sight(letters: string | undefined, ground: string | undefined): 'seen' | 'hidden' | 'doubt' {
  if (!isColour(letters)) return 'seen';
  if (isColour(ground)) return blends(letters, ground) ? 'hidden' : 'seen';
  return blends(letters, 'FFFFFF') ? 'doubt' : 'seen';
}

/** The namespaces whose content every program of today shows. */
const SHOWN = /^http:\/\/schemas\.microsoft\.com\/office\/(?:word|powerpoint|excel|drawing|spreadsheetml)\/20(?:09|1\d)\//;

/** Where a file says one thing for new programs and another for old ones, only what new ones show is passed on. */
export function chosen(handler: Handler, into: Collector): Handler {
  /** For each choice that is open: whether one of its sides was taken. */
  const taken: boolean[] = [];
  let skipping = 0;
  return {
    open(name, given, prefixes) {
      if (skipping > 0) skipping += 1;
      else if (name === 'mc:AlternateContent') taken.push(false);
      else if (name === 'mc:Choice' || name === 'mc:Fallback') {
        const known = name === 'mc:Fallback' || (given.get('Requires') ?? '').split(/\s+/).every((prefix) => SHOWN.test(prefixes(prefix) ?? ''));
        if (!known) into.unreadStyles += 1;
        if (!known || taken.at(-1) !== false) skipping = 1;
        else taken[taken.length - 1] = true;
      } else handler.open(name, given, prefixes);
    },
    close(name) {
      if (skipping > 0) skipping -= 1;
      else if (name === 'mc:AlternateContent') taken.pop();
      else if (name !== 'mc:Choice' && name !== 'mc:Fallback') handler.close(name);
    },
    text: (text) => {
      if (skipping === 0) handler.text?.(text);
    },
  };
}

const MOST_COLUMNS = 200;
export const spanOf = (value: string | undefined): number => {
  const span = Number(value ?? 1);
  if (!Number.isInteger(span) || span < 0 || span > MOST_COLUMNS) throw refused('malformed');
  return Math.max(1, span);
};

/** A table whose cells may go over several columns or rows. What goes over several rows is said in each. */
export class Grid {
  readonly #rows: Row[] = [];
  /** A part of the page put into a table to arrange it: headings stand in it. */
  arranges = false;

  row(names: boolean, before = 0): void {
    this.#rows.push({ cells: Array.from({ length: before }, () => ''), names });
  }

  /** Whether the row that is read names the columns, which is known only when it is over. */
  named(names: boolean): void {
    const last = this.#rows.at(-1);
    if (last) last.names = names;
  }

  drop(): void {
    this.#rows.pop();
  }

  cell(text: string, span: number, goesOn: boolean): void {
    const row = this.#rows.at(-1);
    if (!row) return;
    const above = goesOn ? this.#rows.at(-2)?.cells[row.cells.length] : undefined;
    row.cells.push(above ?? text, ...Array.from({ length: span - 1 }, () => ''));
    if (row.cells.length > MOST_COLUMNS) throw refused('malformed');
  }

  /** All of it in one line, for a table within a cell of another. */
  flat(): string {
    return this.#rows.map(({ cells }) => cells.filter((cell) => cell !== '').join(', ')).join('; ');
  }

  write(into: Collector): void {
    const wide = this.#rows.reduce((most, { cells }) => Math.max(most, cells.length), 0);
    if (this.arranges || wide < 2) for (const cell of this.#rows.flatMap(({ cells }) => cells)) into.add(cell);
    // One cell over all columns says what the rows below it are.
    else writeTable(into, this.#rows.map((row, index) => (index > 0 && row.cells.length === wide && row.cells.slice(1).every((cell) => cell === '') && this.#whole.has(index) ? { ...row, cells: row.cells.slice(0, 1) } : row)));
  }

  readonly #whole = new Set<number>();
  /** The row that is read is one cell. */
  whole(): void {
    this.#whole.add(this.#rows.length - 1);
  }
}

export type { Attributes, Handler };
