/**
 * Cuts a document into passages. A passage is what is found, quoted and cited, so it is never
 * longer than what is quoted: 600 characters. It ends with a sentence where it can, and it knows
 * the headings it stands under. An item of a list never stands without the sentence before the
 * list, nor a row of a table without the names of its columns: "water damage" says nothing, and
 * "We do not cover: water damage" does. Paragraphs are apart by an empty line, items by a line.
 */
import { refusal } from './common.js';
import type { Block, Line } from './extract/blocks.js';
import { sentencesOf } from './text/sentences.js';

export const MAX_PASSAGE = 600;
/** Short texts under one heading are put together up to this length. */
const TARGET = 450;
/** A longer table is kept in groups of rows, so that it does not fill the tenant's index. */
const MAX_SINGLE_ROWS = 500;
/** What starts a line of a list within a passage. */
export const BULLET = '- ';

export interface Passage {
  /** The headings it stands under, outermost first. */
  readonly heading: string;
  readonly text: string;
}

const cutAt = (text: string, most: number): string[] => {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > most) {
    const space = rest.lastIndexOf(' ', most);
    // Never between the two halves of one character.
    const end = space > most / 2 ? space : /[\ud800-\udbff]/.test(rest[most - 1] as string) ? most - 1 : most;
    pieces.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return rest === '' ? pieces : [...pieces, rest];
};

function piecesOf(text: string, most = MAX_PASSAGE): string[] {
  if (text.length <= most) return [text];
  const pieces: string[] = [];
  let current = '';
  for (const sentence of sentencesOf(text).flatMap((one) => cutAt(one, most))) {
    if (current !== '' && current.length + 1 + sentence.length > most) {
      pieces.push(current);
      current = '';
    }
    current = current === '' ? sentence : `${current} ${sentence}`;
  }
  return current === '' ? pieces : [...pieces, current];
}

/** A text that ends without a sign is a sentence of its own all the same. */
const ended = (text: string): string => (/[.!?؟۔…:;]$/.test(text) ? text : `${text}.`);

class Cutter {
  readonly passages: Passage[] = [];
  readonly #path: (string | undefined)[] = [];
  #current = '';
  /** The list or table whose lines end what is being put together. */
  #open: number | undefined;

  constructor(private readonly most: number) {}

  flush(): void {
    const heading = this.#path.filter((part) => part !== undefined).join(' › ').slice(0, 300);
    if (this.#current !== '') this.passages.push({ heading, text: this.#current });
    this.#current = '';
    this.#open = undefined;
    if (this.passages.length > this.most) throw refusal('too_many_passages', `the document gives more than ${this.most} passages`);
  }

  heading(level: number, text: string): void {
    this.flush();
    this.#path.length = level;
    this.#path[level - 1] = text.slice(0, 120);
  }

  paragraph(text: string): void {
    this.#open = undefined;
    for (const piece of piecesOf(text)) {
      if (this.#current !== '' && this.#current.length + 3 + piece.length > TARGET) this.flush();
      this.#current = this.#current === '' ? piece : `${ended(this.#current)}\n\n${piece}`;
    }
  }

  /** A line of a list or a short table: with those before it, or in a new passage that says again what it is a line of. */
  line(text: string, { of, lead, depth }: Line): void {
    const shown = `${'  '.repeat(depth)}${BULLET}${text}`;
    if (this.#current !== '' && this.#current.length + 1 + shown.length <= TARGET && (this.#open === of || (this.#open === undefined && this.#current.endsWith(lead) && lead !== ''))) this.#current += `\n${shown}`;
    else {
      const [first = '', ...more] = piecesOf(text, MAX_PASSAGE - lead.length - 3);
      const start = lead === '' ? '' : `${lead}\n`;
      this.flush();
      for (const piece of [first, ...more]) {
        this.flush();
        this.#current = `${start}${BULLET}${piece}`;
      }
    }
    this.#open = of;
  }

  /** A row of a longer table by itself: whoever asks for one of them is not told the others. */
  row(text: string, lead: string): void {
    const start = lead === '' ? '' : `${lead}\n`;
    const name = text.slice(0, text.indexOf('; ') + 2).slice(0, 100);
    for (const [index, piece] of piecesOf(text, MAX_PASSAGE - start.length - name.length).entries()) {
      this.flush();
      this.#current = `${start}${index === 0 ? '' : name}${piece}`;
    }
    this.flush();
  }
}

export function passagesOf(blocks: readonly Block[], most: number): Passage[] {
  const sizes = new Map<number, { rows: number; length: number }>();
  for (const { text, line } of blocks) {
    if (line?.kind !== 'row') continue;
    const { rows, length } = sizes.get(line.of) ?? { rows: 0, length: line.lead.length };
    sizes.set(line.of, { rows: rows + 1, length: length + text.length + 3 });
  }
  const cutter = new Cutter(most);
  for (const { level, text, line } of blocks) {
    if (level !== undefined) cutter.heading(level, text);
    else if (!line) cutter.paragraph(text);
    else {
      const table = line.kind === 'row' ? sizes.get(line.of) : undefined;
      if (table && table.length > TARGET && table.rows <= MAX_SINGLE_ROWS) cutter.row(text, line.lead);
      else cutter.line(text, line);
    }
  }
  cutter.flush();
  return cutter.passages;
}

/** The parts of a passage that each say one thing: its paragraphs, and each item of a list with the words before the list. */
export function unitsOf(text: string): string[] {
  return text.split('\n\n').flatMap((block) => {
    const lines = block.split('\n');
    const first = lines.findIndex((line) => line.trimStart().startsWith(BULLET));
    if (first < 0) return [block];
    const lead = lines.slice(0, first).join(' ');
    const above: string[] = [];
    return lines.slice(first).map((line) => {
      const depth = (line.length - line.trimStart().length) / 2;
      above.length = Math.min(above.length, depth);
      const unit = [lead, ...above, line.trimStart().slice(BULLET.length)].join(' ');
      above.push(line.trimStart().slice(BULLET.length));
      return unit;
    });
  });
}
