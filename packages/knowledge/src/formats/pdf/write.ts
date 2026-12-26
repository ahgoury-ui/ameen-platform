/** Makes headings, paragraphs, lists and tables of the lines of all pages, across their ends as well. */
import type { DocumentPlace } from '@ameen/kernel';
import type { Collector } from '../../extract/blocks.js';
import { writeTable } from '../../extract/table.js';
import { BULLET, NUMBERED } from './lines.js';
import { leaning } from './logical.js';
import type { Line, Part, Table } from './layout.js';

const MAX_HEADING = 200;
const ENDS = /[.!?؟۔:;؛][)"'»”]*$/;

interface Text {
  readonly kind: 'heading' | 'text' | 'item';
  text: string;
  readonly first: Line;
  last: Line;
  lines: number;
  readonly from: number;
  to: number;
  readonly level?: number;
}
type Open = Text | { readonly kind: 'table'; readonly table: Table; readonly rows: { readonly cells: readonly string[]; readonly bold: boolean; readonly page: number }[]; to: number };

/** The size most letters have, and the larger ones from the largest down. */
function sizesOf(pages: readonly (readonly Part[])[]): { readonly usual: number; readonly larger: readonly number[] } {
  const letters = new Map<number, number>();
  const count = (size: number, length: number): void => void letters.set(size, (letters.get(size) ?? 0) + length);
  for (const part of pages.flat()) if (part.kind === 'line') count(Math.round(part.size * 2) / 2, part.text.length);
  const usual = [...letters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  return { usual, larger: [...letters.keys()].filter((size) => size > usual * 1.12).sort((a, b) => b - a) };
}

export class PdfWriter {
  #open: Open | undefined;
  readonly #sizes: { readonly usual: number; readonly larger: readonly number[] };
  readonly #words: ReadonlySet<string>;

  constructor(private readonly into: Collector, private readonly pages: readonly (readonly Part[])[]) {
    this.#sizes = sizesOf(pages);
    this.#words = new Set(pages.flat().flatMap((part) => (part.kind === 'line' ? part.text.toLowerCase().match(/[\p{L}-]+/gu) ?? [] : [])));
  }

  write(): void {
    for (const [index, parts] of this.pages.entries()) {
      for (const [at, part] of parts.entries()) {
        if (part.kind === 'table') this.#table(part, index + 1, at === 0);
        else this.#line(part, index + 1, at === 0, parts[at + 1]);
      }
    }
    this.#end();
  }

  #place(from: number, to = from): DocumentPlace {
    return { kind: 'page', number: from, ...(to > from ? { to } : {}) };
  }

  #end(): void {
    const open = this.#open;
    this.#open = undefined;
    if (!open) return;
    if (open.kind === 'table') {
      const names = open.rows[0]?.bold === true && open.rows[1]?.bold !== true;
      writeTable(this.into, open.rows.map(({ cells }, index) => ({ cells: [...cells], names: index === 0 && names })), { at: (row) => void (this.into.place = this.#place(open.rows[row]?.page ?? open.to)) });
      return;
    }
    this.into.place = this.#place(open.from, open.to);
    if (open.kind === 'item') this.into.item(open.text.replace(BULLET, ''), this.#depth(open.first));
    else this.into.add(open.text, open.level);
  }

  #table(table: Table, page: number, first: boolean): void {
    const open = this.#open;
    const rows = table.rows.map((row) => ({ ...row, page }));
    // It goes on from the page before, with its columns where they were.
    if (first && open?.kind === 'table' && open.to === page - 1 && open.table.columns.length === table.columns.length && open.table.columns.every(({ from, to }, index) => ((next) => next !== undefined && from < next.to && next.from < to)(table.columns[index]))) {
      const again = JSON.stringify(rows[0]?.cells) === JSON.stringify(open.rows[0]?.cells);
      open.rows.push(...(again ? rows.slice(1) : rows));
      open.to = page;
      return;
    }
    this.#end();
    this.#open = { kind: 'table', table, rows, to: page };
  }

  #level(line: Line, next: Part | undefined): number | undefined {
    const { usual, larger } = this.#sizes;
    if (line.text.length > MAX_HEADING || !/\p{L}/u.test(line.text)) return undefined;
    const size = larger.indexOf(Math.round(line.size * 2) / 2);
    if (size >= 0) return Math.min(6, size + 1);
    // As large as the rest and bold, by itself: a heading below all others. One that ends as a sentence is one.
    const alone = next === undefined || next.kind === 'table' || !next.bold || next.size !== line.size;
    return line.bold && line.size > usual * 0.9 && alone && !/[.;,،؛]$/.test(line.text) && !BULLET.test(line.text) && line.text.length <= 120 ? Math.min(6, larger.length + 1) : undefined;
  }

  #line(line: Line, page: number, first: boolean, next: Part | undefined): void {
    const open = this.#open;
    const level = this.#level(line, next);
    if (open && open.kind !== 'table' && this.#goesOn(open, line, level, page, first)) {
      open.text = this.#joined(open.text, line.text);
      open.last = line;
      open.lines += 1;
      open.to = page;
      return;
    }
    this.#end();
    const kind = level !== undefined ? 'heading' : BULLET.test(line.text) || NUMBERED.test(line.text) ? 'item' : 'text';
    this.#open = { kind, text: line.text, first: line, last: line, lines: 1, from: page, to: page, ...(level === undefined ? {} : { level }) };
  }

  /** Whether a line belongs to the paragraph above it. */
  #goesOn(open: Text, line: Line, level: number | undefined, page: number, first: boolean): boolean {
    const { last } = open;
    if (BULLET.test(line.text) || NUMBERED.test(line.text) || Math.abs(line.size - last.size) > 0.1 * last.size) return false;
    if (open.kind === 'heading') return level === open.level && open.lines < 3 && !first && !line.apart && line.bold === last.bold && line.down - last.down < 1.7 * line.size && open.text.length + line.text.length < MAX_HEADING;
    if (level !== undefined) return false;
    const crossed = page > open.to || line.apart;
    if (page > open.to + 1 || (page > open.to && !first)) return false;
    const fromRight = leaning(last.text) > 0;
    const [left, right] = fromRight ? [last.right - last.to, last.from - last.left] : [last.from - last.left, last.right - last.to];
    // A last line that ends well before the edge of its column ends the paragraph.
    const full = right < 0.2 * (last.right - last.left) || open.lines === 1;
    if (crossed) return !ENDS.test(last.text) && (page > open.to || line.down < last.down) && right < 0.35 * (last.right - last.left);
    const inset = (fromRight ? line.right - line.to : line.from - line.left) - left;
    if (line.down - last.down > 1.75 * line.size) return false;
    if (open.kind === 'item') return inset > -0.5 * line.size;
    return !(inset > 0.9 * line.size && ENDS.test(last.text)) && (full || !ENDS.test(last.text)) && !(ENDS.test(last.text) && right > 0.25 * (last.right - last.left));
  }

  /** A word cut in two at the end of a line is one again, if it stands so elsewhere in the document. */
  #joined(before: string, line: string): string {
    const [, head] = /([\p{L}]{2,})-$/u.exec(before) ?? [];
    const [tail] = /^\p{Ll}+/u.exec(line) ?? [];
    if (head === undefined || tail === undefined) return `${before} ${line}`;
    return this.#words.has(`${head}${tail}`.toLowerCase()) ? `${before.slice(0, -1)}${line}` : `${before}${line}`;
  }

  /** How deep in a list, by how far from the edge its sign stands. */
  #depth(line: Line): number {
    const inset = leaning(line.text) > 0 ? line.right - line.to : line.from - line.left;
    while (this.#steps.length > 0 && (this.#steps.at(-1) as number) > inset + 2) this.#steps.pop();
    if (this.#steps.length === 0 || inset > (this.#steps.at(-1) as number) + 2) this.#steps.push(inset);
    return this.#steps.length - 1;
  }
  readonly #steps: number[] = [];
}
