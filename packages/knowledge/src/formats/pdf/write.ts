/** Makes headings, paragraphs, lists and tables of the lines of all pages, across their ends as well. */
import type { DocumentPlace } from '@ameen/kernel';
import type { Collector } from '../../extract/blocks.js';
import { writeTable } from '../../extract/table.js';
import { hasFigure } from '../../text/raised.js';
import { BULLET, NUMBERED } from './lines.js';
import { leaning } from './logical.js';
import type { Line, Part } from './layout.js';
import { hasValue, isLikeNames, placed, type Table } from './table.js';

const MAX_HEADING = 200;
const ENDS = /[.!?؟۔:;؛][)"'»”]*$/;

const valueOf = (sign: string): number => (/^\p{Nd}+$/u.test(sign) ? Number(sign.replace(/[٠-٩]/g, (one) => String(one.charCodeAt(0) - 0x660))) : sign.toLowerCase().charCodeAt(0));
const isNext = (last: string, sign: string): boolean => last !== '' && valueOf(sign) === valueOf(last) + 1;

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
/** The size most letters have, and the larger ones from the largest down. */
function sizesOf(pages: readonly (readonly Part[])[]): { readonly usual: number; readonly larger: readonly number[] } {
  const letters = new Map<number, number>();
  const count = (size: number, length: number): void => void letters.set(size, (letters.get(size) ?? 0) + length);
  for (const part of pages.flat()) count(Math.round(part.size * 2) / 2, part.kind === 'line' ? part.text.length : part.rows.reduce((sum, { cells }) => sum + cells.join('').length, 0));
  const usual = [...letters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  return { usual, larger: [...letters.keys()].filter((size) => size > usual * 1.12).sort((a, b) => b - a) };
}

export class PdfWriter {
  #open: Text | undefined;
  readonly #sizes: { readonly usual: number; readonly larger: readonly number[] };
  readonly #words: ReadonlySet<string>;

  constructor(private readonly into: Collector, private readonly pages: readonly (readonly Part[])[]) {
    this.#sizes = sizesOf(pages);
    this.#words = new Set(pages.flat().flatMap((part) => (part.kind === 'line' ? part.text.toLowerCase().match(/[\p{L}-]+/gu) ?? [] : [])));
  }

  write(): void {
    for (const [index, all] of this.pages.entries()) {
      // What frames the pages does not part what goes on from one to the next.
      for (const part of all) {
        if (part.kind !== 'line' || part.frame !== true) continue;
        this.into.place = this.#place(index + 1);
        this.into.aside(part.text);
      }
      const parts = all.filter((part) => part.kind === 'table' || part.frame !== true);
      for (const [at, part] of parts.entries()) {
        if (part.kind === 'table') this.#table(part, index + 1);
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
    this.into.place = this.#place(open.from, open.to);
    if (open.kind === 'item') {
      // "- 50" may be an item, or less than nothing: the sign stays.
      const isBelow = /^\s*[–—-]\s*\p{Nd}/u.test(open.text);
      this.into.item(isBelow ? open.text : open.text.replace(BULLET, ''), this.#depth(open.first), 'page');
    }
    else this.into.add(open.text, open.level);
  }

  /** How many columns the last table has that begins with something else than values. */
  #columns = 0;

  /** Each table by itself: whether the names of the page before hold for the rows at the head of the next one, a PDF does not say. */
  #table({ rows, unnamed = false }: Table, page: number): void {
    this.#end();
    this.into.place = this.#place(page);
    const { rows: all, labels } = placed(rows);
    // Names by themselves may have an empty corner before them.
    // Rows that go on from another page or below a heading have fewer columns if one of them is empty in all of them.
    const [wide, [first]] = [Math.max(...rows.map(({ cells }) => cells.length)), rows];
    const hasValues = rows.length > 1 && rows.some((row) => hasValue(row) && !isLikeNames(row));
    this.#columns = first && isLikeNames(first) && hasValues ? wide : Math.max(this.#columns, hasValues ? wide : wide + 1);
    const isLess = wide < this.#columns;
    writeTable(this.into, all.map(({ cells, bold, fits, loose = false }) => ({ cells: [...cells], names: false, bold: unnamed ? [] : bold, fits, loose: loose || isLess || cells.length < wide })), { strict: true });
    if (labels.length === 0) return;
    this.into.unreadStyles += 1;
    this.into.add(labels.join('; '));
  }

  #level(line: Line, next: Part | undefined): number | undefined {
    const { usual, larger } = this.#sizes;
    if (line.names || (line.pair && hasFigure(line.text)) || line.text.length > MAX_HEADING || !/\p{L}/u.test(line.text)) return undefined;
    const size = larger.indexOf(Math.round(line.size * 2) / 2);
    if (size >= 0) return Math.min(6, size + 1);
    // As large as the rest and bold, by itself: a heading below all others. One that ends as a sentence is one.
    const alone = next === undefined || next.kind === 'table' || !next.bold || next.names === true || next.size !== line.size;
    return line.bold && !line.pair && line.size > usual * 0.9 && alone && !/[.;,،؛]$/.test(line.text) && !BULLET.test(line.text) && line.text.length <= 120 ? Math.min(6, larger.length + 1) : undefined;
  }

  #line(line: Line, page: number, first: boolean, next: Part | undefined): void {
    if (line.pieces !== undefined) this.#columns = Math.max(this.#columns, line.pieces + 1);
    const open = this.#open;
    const isItem = this.#isItem(line, page, first);
    const level = this.#level(line, next);
    if (open && !isItem && this.#goesOn(open, line, level, page, first)) {
      open.text = this.#joined(open.text, line.text);
      open.last = line;
      open.lines += 1;
      open.to = page;
      return;
    }
    this.#end();
    const kind = level !== undefined ? 'heading' : isItem ? 'item' : 'text';
    this.#open = { kind, text: line.text, first: line, last: line, lines: 1, from: page, to: page, ...(level === undefined ? {} : { level }) };
  }

  /**
   * Whether a line begins an item. "180. Old appliances …" below a line that is full and not at the
   * end of its sentence is the rest of that sentence, unless it counts on from the item before it.
   */
  #isItem(line: Line, page: number, first: boolean): boolean {
    const [, number = ''] = /^\s*[([]?([\p{L}\p{Nd}]+)[.)\]-]/u.exec(line.text) ?? [];
    const isNumbered = NUMBERED.test(line.text);
    if (!isNumbered && !BULLET.test(line.text)) return false;
    const [open, isAmount] = [this.#open, /^\s*[–—-]\s*\p{Nd}/u.test(line.text)];
    if (open && open.kind !== 'heading' && (isNumbered || isAmount) && !(isNumbered && isNext(this.#counted.get(/\p{Nd}/u.test(number)) ?? '', number))) {
      const { last } = open;
      const free = leaning(last.text) > 0 ? last.from - last.left : last.right - last.to;
      const isBelow = (page > open.to && first) || line.apart || line.down - last.down <= 1.75 * line.size;
      if (isBelow && !ENDS.test(last.text) && free < 0.35 * (last.right - last.left)) return false;
    }
    if (isNumbered) this.#counted.set(/\p{Nd}/u.test(number), number);
    return true;
  }
  /** The last item that has a number, and the last that has a letter. */
  readonly #counted = new Map<boolean, string>();

  /** Whether a line belongs to the paragraph above it. */
  #goesOn(open: Text, line: Line, level: number | undefined, page: number, first: boolean): boolean {
    const { last } = open;
    if (line.pair || last.pair || line.names || last.names) return false;
    if (Math.abs(line.size - last.size) > 0.1 * last.size) return false;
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
