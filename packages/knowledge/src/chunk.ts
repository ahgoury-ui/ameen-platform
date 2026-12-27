/**
 * Cuts a document into passages. A passage is what is found, quoted and cited, so it is never
 * longer than what is quoted: 600 characters. It ends with a sentence where it can, and it knows
 * the headings it stands under. An item of a list never stands without the sentence before the
 * list, nor a row of a table without the names of its columns: "water damage" says nothing, and
 * "We do not cover: water damage" does. Paragraphs are apart by an empty line, items by a line.
 *
 * An exception often stands in the paragraph after its rule, and a note under its table. A
 * paragraph that points back stays with the one before it, and what follows a list or a table goes
 * with every piece of it. Where a passage cannot hold all that belongs to it, it says so (`more`).
 */
import type { DocumentPlace } from '@ameen/kernel';
import { refused } from './reading/refused.js';
import type { Block, Line } from './extract/blocks.js';
import { foldText } from './text/words.js';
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
  /** Its document says more under the same headings than this passage holds. */
  readonly more?: true;
  /** Where in the file it stands: from the first page of what is in it to the last, the words before a list included. */
  readonly place?: DocumentPlace;
  /** It was read from a picture: how certain the least certain word or figure in it is, 0 to 100. */
  readonly certainty?: number;
}

/** The longest note that is repeated with every piece of its list or table, and how much of a tenant's room that may take. */
const MAX_NOTE = 300;
const MAX_REPEATED = 40_000;
/** What a line has at least for itself in a passage. */
const LEAST_ROOM = 90;

/** How a paragraph begins that says something about what was said before it. */
const POINTS_BACK = new RegExp('^\\W*(?:(?:th(?:is|ese|ose|at|ey|en|ere(?:fore|after|by)|us)|it|its|their|he|she|such|same|both|either|neither|all|none|any|some|most|each|other(?:wise|s)?|another|except(?:ion|ions|ing)?|excluded|exclud(?:es|ing)|exempt|unless|only|not|no|nor|never|without|but|however|yet|although|though|while|if|when|where|until|after|before|also|and|or|in (?:this|these|that|those|such|addition|all|both|other)|for (?:this|these|that|those|such|all|both|others?)|on (?:top|these|those)|at (?:these|those|such)|additional(?:ly)?|extra|note|please note|nb|important|conditions?|limits?|above|below|subject to|provided|a (?:surcharge|supplement|reduction|discount))(?![\\p{L}])'
  + '|(?:و|ف|ب|ل|ك)?(?:هذا|هذه|هذان|هولاء|ذلك|تلك|اوليك|ذاك|وهو|وهي|وهم|جميع|كل|كلها|كلاهما|ايضا|لكن|غير|سوي|الا|عدا|ما عدا|باستثناء|استثناء|يستثني|تستثني|بخلاف|بشرط|شرط|بدون|دون|فقط|اذا|لو|عند|حتي|بعد|قبل|كما|كذلك|اما|لا|لم|لن|ليس|ليست|ملاحظه|تنبيه|يرجي|علما|مع العلم|منها|فيها|عليها|عليه|لها|له|بها)(?![\\p{L}])|و(?:لا|لم|لن|ليس|غير|يستثني|تستثني)(?![\\p{L}]))', 'u');
const pointsBack = (text: string): boolean => POINTS_BACK.test(foldText(text));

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
  let current: string[] = [];
  const size = (sentences: readonly string[]): number => sentences.reduce((sum, one) => sum + one.length + 1, -1);
  for (const sentence of sentencesOf(text).flatMap((one) => cutAt(one, most))) {
    if (current.length > 0 && size([...current, sentence]) > most) {
      // One that points back is not cut from the one before it.
      const along = pointsBack(sentence) && current.length > 1 && size([current.at(-1) as string, sentence]) <= most ? current.splice(-1) : [];
      pieces.push(current.join(' '));
      current = along;
    }
    current.push(sentence);
  }
  return current.length === 0 ? pieces : [...pieces, current.join(' ')];
}

/** A text that ends without a sign is a sentence of its own all the same. */
const ended = (text: string): string => (/[.!?؟۔…:;]$/.test(text) ? text : `${text}.`);

/** From the first of these places to the last. Only pages are put together: a passage never goes from one sheet or slide to the next. */
function placeOf(places: readonly (DocumentPlace | undefined)[]): DocumentPlace | undefined {
  const known = places.filter((place) => place !== undefined);
  const [first] = known;
  if (first === undefined || first.kind !== 'page') return first;
  const [from, to] = [Math.min(...known.map(({ number }) => number)), Math.max(...known.map(({ number, to: end = number }) => end))];
  return { kind: 'page', number: from, ...(to > from ? { to } : {}) };
}
/** Whether two blocks stand on one sheet or slide. Pages of a text go on in each other. */
const together = (a: DocumentPlace | undefined, b: DocumentPlace | undefined): boolean => (a?.kind === 'page' && b?.kind === 'page') || (a?.kind === b?.kind && a?.number === b?.number);

class Cutter {
  readonly passages: Passage[] = [];
  readonly #path: (string | undefined)[] = [];
  #current = '';
  /** The list or table whose lines end what is being put together, and what stands below it. */
  #open: number | undefined;
  #note = '';
  #noteAt: DocumentPlace | undefined;
  /** Where in the file each piece of what is being put together stands, by where in the text it begins. */
  #places: { readonly at: number; readonly place: DocumentPlace | undefined }[] = [];
  /** Where the last paragraph of what is being put together begins. */
  #last = 0;

  constructor(private readonly most: number) {}

  flush(): void {
    const heading = this.#path.filter((part) => part !== undefined).join(' › ').slice(0, 300);
    if (this.#current !== '') {
      const noted = this.#open !== undefined && this.#note !== '';
      const place = placeOf([...this.#places.map((one) => one.place), ...(noted ? [this.#noteAt] : [])]);
      this.passages.push({ heading, text: noted ? `${this.#current}\n\n${this.#note}` : this.#current, ...(place ? { place } : {}) });
    }
    this.#current = '';
    this.#places = [];
    this.#open = undefined;
    this.#last = 0;
    if (this.passages.length > this.most) throw refused('too_many_passages', `the document gives more than ${this.most} passages`);
  }

  heading(level: number, text: string): void {
    this.flush();
    this.#path.length = level;
    this.#path[level - 1] = text.slice(0, 120);
  }

  /** Another sheet or slide begins, and nothing of the one before it holds for it. */
  next(): void {
    this.flush();
    this.#path.length = 0;
  }

  /** What stands below the list or table that comes: it goes with each piece of it, where there is room. */
  noted({ text, place }: Pick<Block, 'text' | 'place'>): void {
    this.#note = text;
    this.#noteAt = place;
  }

  paragraph(text: string, place?: DocumentPlace): void {
    const back = pointsBack(text);
    // What only happens to be short and stands on the next page is cited with that page alone.
    const before = this.#places.at(-1)?.place;
    if (!back && place?.kind === 'page' && before?.kind === 'page' && place.number > (before.to ?? before.number) && text !== this.#note) this.flush();
    for (const [index, piece] of piecesOf(text).entries()) {
      const joined = (before: string): string => `${ended(before)}\n\n${piece}`;
      const most = index === 0 && (back || (this.#open !== undefined && piece === this.#note)) ? MAX_PASSAGE : TARGET;
      if (this.#current !== '' && joined(this.#current).length > most) {
        const [head, last] = [this.#current.slice(0, this.#last).trimEnd(), this.#current.slice(this.#last)];
        // The rule goes along with its exception, and what stands before the rule stays behind.
        const along = index === 0 && back && this.#open === undefined && head !== '' && joined(last).length <= MAX_PASSAGE;
        const [stays, goes] = [this.#places.filter(({ at }) => at < this.#last), this.#places.filter(({ at }) => at >= this.#last)];
        if (along) [this.#current, this.#places] = [head, stays];
        this.flush();
        if (along) [this.#current, this.#places] = [last, goes.map((one) => ({ ...one, at: 0 }))];
      }
      this.#open = undefined;
      this.#last = this.#current === '' ? 0 : ended(this.#current).length + 2;
      this.#current = this.#current === '' ? piece : joined(this.#current);
      this.#places.push({ at: this.#last, place });
    }
    this.#note = '';
  }

  /** What the note takes of a passage whose text needs `beside` it. Where too little room is left the note does not go along, and stands behind its list only. */
  #below(beside: number): number {
    if (MAX_PASSAGE - this.#note.length - 2 - beside < LEAST_ROOM) this.#note = '';
    return this.#note === '' ? 0 : this.#note.length + 2;
  }

  /** A line of a list or a short table: with those before it, or in a new passage that says again what it is a line of. */
  line(text: string, { of, lead, depth, leadAt }: Line, place?: DocumentPlace): void {
    const shown = `${'  '.repeat(depth)}${BULLET}${text}`;
    const below = this.#below(lead.length + 3);
    if (this.#current !== '' && this.#current.length + 1 + shown.length <= Math.min(TARGET, MAX_PASSAGE - below) && (this.#open === of || (this.#open === undefined && this.#current.endsWith(lead) && lead !== ''))) {
      this.#places.push({ at: this.#current.length, place });
      this.#current += `\n${shown}`;
    } else {
      const [first = '', ...more] = piecesOf(text, MAX_PASSAGE - below - lead.length - 3);
      const start = lead === '' ? '' : `${lead}\n`;
      this.flush();
      for (const piece of [first, ...more]) {
        this.flush();
        this.#current = `${start}${BULLET}${piece}`;
        this.#places = [{ at: 0, place: leadAt }, { at: 0, place }];
        this.#open = of;
      }
    }
    this.#open = of;
  }

  /** A row of a longer table by itself: whoever asks for one of them is not told the others. */
  row(text: string, { of, lead, leadAt }: Line, place?: DocumentPlace): void {
    const start = lead === '' ? '' : `${lead}\n`;
    const name = text.slice(0, text.indexOf('; ') + 2).slice(0, 100);
    const below = this.#below(start.length + name.length);
    for (const [index, piece] of piecesOf(text, MAX_PASSAGE - below - start.length - name.length).entries()) {
      this.flush();
      this.#current = `${start}${index === 0 ? '' : name}${piece}`;
      this.#places = [{ at: 0, place: leadAt }, { at: 0, place }];
      this.#open = of;
    }
  }
}

/** The paragraph under the list or table that begins at `from`, when it is short enough to be repeated. */
function noteBelow(blocks: readonly Block[], from: number): Pick<Block, 'text' | 'place'> {
  const of = blocks[from]?.line?.of;
  let next = from;
  while (blocks[next]?.line?.of === of && next < blocks.length) next += 1;
  const { level, line, text = '', place } = blocks[next] ?? {};
  return level !== undefined || line || text.length > MAX_NOTE || text.length * (next - from) > MAX_REPEATED || !together(place, blocks[from]?.place) ? { text: '' } : { text, ...(place ? { place } : {}) };
}

export function passagesOf(blocks: readonly Block[], most: number): Passage[] {
  const sizes = new Map<number, { rows: number; length: number }>();
  for (const { text, line } of blocks) {
    if (line?.kind !== 'row') continue;
    const { rows, length } = sizes.get(line.of) ?? { rows: 0, length: line.lead.length };
    sizes.set(line.of, { rows: rows + 1, length: length + text.length + 3 });
  }
  const cutter = new Cutter(most);
  for (const [index, { level, text, line, place }] of blocks.entries()) {
    if (index > 0 && !together(place, blocks[index - 1]?.place)) cutter.next();
    if (line && line.of !== blocks[index - 1]?.line?.of) cutter.noted(noteBelow(blocks, index));
    if (level !== undefined) cutter.heading(level, text);
    else if (!line) cutter.paragraph(text, place);
    else {
      const table = line.kind === 'row' ? sizes.get(line.of) : undefined;
      if (table && table.length > TARGET && table.rows <= MAX_SINGLE_ROWS) cutter.row(text, line, place);
      else cutter.line(text, line, place);
    }
  }
  cutter.flush();
  const { passages } = cutter;
  // It goes on in the next passage of the same heading, in a part of it, or in what stands apart as its exceptions.
  const goesOn = (from: string, beside: Passage | undefined): boolean => beside !== undefined && (beside.heading === from || beside.heading.startsWith(`${from} › `) || pointsBack(beside.heading.split(' › ').at(-1) as string));
  // Two sheets or slides without a heading have nothing in common.
  const near = (passage: Passage, beside: Passage | undefined): Passage | undefined => (beside && (passage.heading !== '' || together(passage.place, beside.place)) ? beside : undefined);
  return passages.map((passage, index) => (near(passage, passages[index - 1])?.heading === passage.heading || goesOn(passage.heading, near(passage, passages[index + 1])) ? { ...passage, more: true } : passage));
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
