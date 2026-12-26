/** Reads Markdown and plain text, a line at a time. Links and pictures give their words, and never their address. */
import { refused } from '../reading/refused.js';
import type { Collector } from './blocks.js';
import { withRaised, type Stand } from '../text/raised.js';
import { MAX_FIELDS } from './data.js';
import { decodeEntities } from './entities.js';
import { Colours } from './styles.js';
import { Open, RAW, STRUCK, readTag, skipDeclaration, skipRaw } from './tags.js';

/** Without tags, comments and scripts, and without what a tag hides: HTML in Markdown is a part of the page like any other. Lines stay lines. */
async function withoutMarkup(text: string, into: Collector): Promise<string> {
  const [out, open, ends, colours]: [string[], Open, Map<string, number>, Colours] = [[], new Open(), new Map(), new Colours()];
  let stand: Stand | undefined;
  const write = (part: string): void => {
    const seen = open.hiding === 0 ? part : part.replace(/[^\n]+/g, '');
    out.push(stand === undefined ? seen : withRaised(out.pop() ?? '', seen, stand));
  };
  let at = 0;
  while (at < text.length) {
    const next = text.indexOf('<', at);
    if (next < 0) break;
    write(text.slice(at, next));
    if (into.pace.due(next - at + 16)) await into.pace.rest();
    const tag = readTag(text, next);
    if (text.startsWith('<!--', next)) {
      into.hiddenParts += 1;
      at = skipDeclaration(text, next);
    } else if (!tag || tag.end < 0) {
      // Not a tag, or one that never ends: then the rest holds no other either.
      write(tag ? text.slice(next + 1) : '<');
      at = tag ? text.length : next + 1;
    } else {
      at = tag.end;
      if (tag.name === 'sup' || tag.name === 'sub') stand = tag.closing ? undefined : tag.name === 'sup' ? 'up' : 'down';
      if (tag.closing) open.close(tag.name);
      else if (RAW.has(tag.name)) {
        into.hiddenParts += 1;
        // Its rules are not read here: Markdown that brings its own is rare.
        if (tag.name === 'style') into.unreadStyles += 1;
        at = skipRaw(text, tag.name, tag.end, ends);
      } else {
        const hidden = tag.hidden || STRUCK.has(tag.name);
        if (hidden) into.hiddenParts += 1;
        if (tag.unread) into.unreadStyles += 1;
        if (tag.colours !== '') colours.add(tag.colours);
        open.open(tag.name, hidden);
      }
      if (into.pace.due(tag.end - next)) await into.pace.rest();
    }
  }
  write(text.slice(at));
  if (colours.unknown) into.unreadStyles += 1;
  return out.join('');
}

const inline = (line: string): string => decodeEntities(line
  .replace(/!?\[([^[\]]{0,1000})\](?:\([^()\s]{0,2048}(?:\s+"[^"]{0,300}")?\)|\[[^[\]]{0,200}\])/g, '$1')
  .replace(/(\*\*|__|~~|`)/g, '').replace(/(^|[\s(])[*_](?=\S)/g, '$1').replace(/(\S)[*_](?=[\s).,;:!?]|$)/g, '$1').replace(/\\([\\`*_{}[\]()#+.!|-])/g, '$1'));

/** What is struck through does not hold any more. */
function withoutStruck(line: string, into: Collector): string {
  if (!line.includes('~~') || /^\s*~~~/.test(line)) return line;
  const kept = line.replace(/~~(?=\S)([^~]{1,2000})~~/g, () => ((into.hiddenParts += 1), ''));
  // One that goes over several lines is not looked for.
  if (kept.includes('~~')) into.unreadStyles += 1;
  return kept;
}

/** `## Title ##` is the same as `## Title`. */
function withoutEnd(title: string): string {
  let end = title.length;
  while (title[end - 1] === '#') end -= 1;
  return title.slice(0, end);
}

function cellsOf(row: string): string[] {
  const cells = row.replace(/^\||\|$/g, '').split(/(?<!\\)\|/, MAX_FIELDS + 1);
  if (cells.length > MAX_FIELDS) throw refused('malformed', `a row of a table has more than ${MAX_FIELDS} fields`);
  return cells.map((cell) => (cell === '' ? '' : inline(cell.replace(/\\\|/g, '|')).trim()));
}

/** A table by its lines. Its first row names the columns when the line of dashes follows it. Every other row is handed on as it comes, so that a long table is read a line at a time like the rest. */
class Table {
  #names: string[] | undefined;
  /** The first row, until the next line says what it is. */
  #first: string[] | undefined;
  #begun = false;

  constructor(private readonly into: Collector) {}

  get open(): boolean {
    return this.#begun || this.#first !== undefined || this.#names !== undefined;
  }

  #row(cells: readonly string[]): void {
    if (!this.#begun) this.into.apart();
    this.#begun = true;
    this.into.row(cells, this.#names);
  }

  #release(): void {
    if (this.#first) this.#row(this.#first);
    this.#first = undefined;
  }

  line(row: string): void {
    if (/^[|\s:-]+$/.test(row)) {
      if (this.#first) [this.#names, this.#first] = [this.#first, undefined];
      return;
    }
    const cells = cellsOf(row);
    this.#release();
    if (this.open) this.#row(cells);
    else this.#first = cells;
  }

  end(): void {
    this.#release();
    // A table of names alone is a line like any other.
    if (!this.#begun && this.#names) this.into.row(this.#names);
    [this.#names, this.#begun] = [undefined, false];
  }
}

const ITEM = /^(?:[-*+•–]|\d{1,3}[.)])\s+/;
/** The line under the names of a table that is written without a sign at its edge. */
const DASHES = /^:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*){1,64}$/;

/** Paragraphs are apart by an empty line; list items and rows of a table are lines of their own. */
export async function readMarkdown(text: string, into: Collector): Promise<void> {
  const lines = (await withoutMarkup(text, into)).split('\n').map((line) => withoutStruck(line, into));
  const table = new Table(into);
  let paragraph: string[] = [];
  /** How far the item that is being read stands in, where it is one, and how far those above it. */
  let item: number | undefined;
  let insets: number[] = [];
  const flush = (): void => {
    table.end();
    if (paragraph.length > 0 && item !== undefined) into.item(paragraph.join(' '), item);
    else if (paragraph.length > 0) into.add(paragraph.join(' '));
    [paragraph, item] = [[], undefined];
  };
  let fenced = false;
  for (const [at, line] of lines.entries()) {
    if (into.pace.due(line.length + 8)) await into.pace.rest();
    const bare = line.trim();
    if (/^(```|~~~)/.test(bare)) {
      flush();
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      into.add(line);
      continue;
    }
    const inset = line.replace(/\t/g, '    ').search(/\S/);
    const heading = /^(#{1,6})\s+(.*)$/.exec(bare);
    if (heading) {
      flush();
      const words = inline(withoutEnd(heading[2] as string));
      into.title ??= heading[1] === '#' ? words.trim().slice(0, 300) || undefined : undefined;
      into.add(words, (heading[1] as string).length);
      insets = [];
    } else if (bare === '' || /^([-*_])(?:\s*\1){2,}$/.test(bare.slice(0, 200)) || /^\[[^\]]{1,200}\]:\s/.test(bare)) flush();
    else if (bare.startsWith('|') || (bare.includes('|') && (table.open || DASHES.test((lines[at + 1] ?? '').trim().slice(0, 500))))) {
      if (paragraph.length > 0) flush();
      table.line(bare);
    } else if (ITEM.test(bare)) {
      flush();
      insets = [...insets.filter((one) => one < inset), inset];
      item = insets.length - 1;
      paragraph.push(inline(bare.replace(ITEM, '')));
    } else {
      // A paragraph that stands in below an item belongs to it.
      if (paragraph.length === 0) [item, insets] = inset >= 2 && insets.length > 0 ? [insets.length, insets] : [undefined, []];
      paragraph.push(inline(bare.replace(/^>+\s?/, '')));
    }
  }
  flush();
}

/** "- 50" may be an item or less than nothing. Markdown says which; a plain text does not, and keeps its sign. */
const BELOW = /^[-–]\s+\p{Nd}/u;

export async function readPlain(text: string, into: Collector): Promise<void> {
  let [paragraph, item]: [string[], boolean] = [[], false];
  const flush = (): void => {
    if (paragraph.length > 0 && item) into.item(paragraph.join(' '));
    else if (paragraph.length > 0) into.add(paragraph.join(' '));
    [paragraph, item] = [[], false];
  };
  for (const line of text.split('\n')) {
    if (into.pace.due(line.length + 8)) await into.pace.rest();
    const bare = line.trim();
    if (bare === '' || ITEM.test(bare)) flush();
    if (ITEM.test(bare)) item = true;
    if (bare !== '') paragraph.push(item && paragraph.length === 0 && !BELOW.test(bare) ? bare.replace(ITEM, '') : bare);
  }
  flush();
}
