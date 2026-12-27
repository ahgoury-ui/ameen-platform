/** What every reader of a format gives: headings and texts in their order, and what it left out. */
import type { DocumentPlace } from '@ameen/kernel';
import type { Pace } from '../pace.js';
import { refused } from '../reading/refused.js';
import { clean, oneLine } from '../text/clean.js';
import { apartFromFigures } from '../text/raised.js';
import { lastSentenceOf } from '../text/sentences.js';

/** One item of a list, or one row of a table with the names of its columns. */
export interface Line {
  readonly kind: 'item' | 'row';
  /** Lines of the same list or table have the same number. */
  readonly of: number;
  /** What stands before it and says what it is an item of: the sentence before the list, the items it stands under. Without it the line may say the opposite. */
  readonly lead: string;
  /** How deep it stands in lists within lists. */
  readonly depth: number;
  /** Where its lead stands, when that is on another page. */
  readonly leadAt?: DocumentPlace;
}

export interface Block {
  /** 1 to 6 for a heading. */
  readonly level?: number;
  readonly text: string;
  readonly line?: Line;
  /** Where in the file it stands, for one that has pages, sheets or slides. */
  readonly place?: DocumentPlace;
}

export interface Extracted {
  readonly title?: string;
  readonly blocks: readonly Block[];
  /** Parts a visitor of the page would not have seen: they are never used, and an approver is told. */
  readonly hiddenParts: number;
  /** Places where the look or the layout leaves open what a reader sees, or what belongs together: the approver is told to compare. */
  readonly unreadStyles: number;
  /** Characters without a shape that were taken out. */
  readonly unseenCharacters: number;
  /** Pictures, drawings and pages without text: what is written in them was not read, and an approver is told. */
  readonly pictures: number;
  /** Pages that are pictures and have no text, where there are any. */
  readonly scans?: readonly number[];
}

const MAX_DEPTH = 6;
/** The longest sentence before a list that is repeated with its items. */
const MAX_LEAD = 200;

/** How often the text of a document may stand in its rows, which say the names of their columns each time. */
const MOST_REPEATED = 4;
/** The name of a column, or what heads some rows. It is said again with every row, so it is short. */
const nameOf = (raw = ''): string => apartFromFigures(oneLine(clean(raw.slice(0, MAX_LEAD)).text)).text;

/** Collects blocks within a limit. */
export class Collector {
  readonly blocks: Block[] = [];
  hiddenParts = 0;
  unreadStyles = 0;
  unseenCharacters = 0;
  pictures = 0;
  readonly scans: number[] = [];
  /** Where the text that comes stands. */
  place: DocumentPlace | undefined;
  title: string | undefined;
  #characters = 0;
  /** What stands in the rows a second time: the names of columns, and the row above. */
  #repeated = 0;
  #list = 0;
  /** The sentence right before the list that may come. */
  #before = '';
  #beforeAt: DocumentPlace | undefined;
  /** What came after that sentence. */
  #after: Line['kind'] | undefined;
  /** What the rows of a table within an item are rows of. */
  #within: { readonly lead: string; readonly at: DocumentPlace | undefined } | undefined;
  /** The items above the next one, by depth. */
  #above: { readonly text: string; readonly at: DocumentPlace | undefined }[] = [];
  /** The names of the table that is read, made ready once: it says them again with every row. */
  readonly #names = new Map<string, string>();
  #under = { raw: '', ready: '' };
  /** The row that is said before others of its table, which have no names. */
  #over = '';

  constructor(private readonly most: number, readonly pace: Pace) {}

  #push(block: Block): void {
    this.blocks.push(this.place === undefined ? block : { ...block, place: this.place });
  }

  /** Of what stands before a line: where it is, unless that is where the line is. */
  #leadAt(at: DocumentPlace | undefined): { readonly leadAt?: DocumentPlace } {
    return at === undefined || at.number === this.place?.number ? {} : { leadAt: at };
  }

  #taken(raw: string): string {
    if (raw === '') return '';
    const { text, unseen } = clean(raw);
    this.unseenCharacters += unseen;
    const { text: line, times } = apartFromFigures(oneLine(text));
    // Whether it is a mark or a power, only a reader can say.
    this.unreadStyles += times;
    this.#characters += line.length;
    if (this.#characters > this.most) throw refused('too_large', `the document holds more than ${this.most} characters of text`);
    return line;
  }

  /** A heading or a paragraph. */
  add(raw: string, level?: number): void {
    const line = this.#taken(raw);
    if (line === '') return;
    // A paragraph between two items of one list may be a part of the first.
    if (level !== undefined) this.#left = undefined;
    else if (this.#after === 'item' && this.#listed !== undefined && this.#before !== '') this.#left = { list: this.#listed, before: this.#before, at: this.#beforeAt };
    this.apart();
    this.#before = level === undefined ? lastSentenceOf(line, MAX_LEAD) : '';
    this.#beforeAt = this.place;
    [this.#after, this.#others, this.#isParted] = [undefined, 0, false];
    this.#push(level === undefined ? { text: line } : { level, text: line });
  }

  /** What comes is another list or table. */
  apart(): void {
    this.#list += 1;
    this.#above = [];
    this.#names.clear();
    this.#over = '';
  }

  /** What is said of the line before it: a note at the foot of the page, say. The list it stands in goes on. */
  aside(raw: string): void {
    const text = this.#taken(raw);
    if (text !== '') this.#push({ text });
  }

  /** What `write` gives stands within the item above it, and the list goes on behind it. */
  within(write: () => void): void {
    const above = [...this.#above];
    this.#within = { lead: this.#leads(above, this.#after !== 'row' && this.#others < 2).lead, at: this.#beforeAt };
    const isParted = this.#isParted;
    this.#isParted = false;
    write();
    [this.#within, this.#isParted] = [undefined, isParted];
    this.#above = above;
  }

  #leads(above: readonly { readonly text: string; readonly at: DocumentPlace | undefined }[], sentence: boolean): { readonly lead: string; readonly at: DocumentPlace | undefined } {
    const leads = [{ text: sentence ? this.#before : '', at: this.#beforeAt }, ...above].filter((part) => part.text !== '');
    return { lead: leads.map((part) => part.text).join(' ').slice(-2 * MAX_LEAD), at: leads[0]?.at };
  }

  /** A sentence belongs to the list after it and not to a table after that list, nor the other way round. A row by itself only parts two lists, a table ends what the sentence holds for. */
  #leadsTo(kind: Line['kind']): boolean {
    this.#after ??= kind;
    if (this.#after === kind) return this.#others < 2;
    // "We do not cover:" may have been said of both.
    if (this.#others === 0 && /[:：]$/.test(this.#before)) this.unreadStyles += 1;
    this.#others += 1;
    return false;
  }
  /** Lines of the other kind since that sentence. */
  #others = 0;
  /** The list of the last item, and the sentence before a list that a paragraph has broken off. */
  #listed: string | undefined;
  #left: { readonly list: string; readonly before: string; readonly at: DocumentPlace | undefined } | undefined;

  /** `list`: which one it is of, where the file says so. */
  item(raw: string, depth = 0, list?: string): void {
    const text = this.#taken(raw);
    if (text === '') return;
    if (list !== undefined && this.#left?.list === list && this.#after === undefined && /[:：]$/.test(this.#left.before) && !/[:：]$/.test(this.#before)) {
      // The list goes on, and its items are still items of the sentence before it. That sentence may have been about the first of them only.
      [this.#before, this.#beforeAt] = [this.#left.before, this.#left.at];
      this.unreadStyles += 1;
    }
    this.#listed = list;
    const sentence = this.#leadsTo('item');
    const at = Math.min(depth, MAX_DEPTH, this.#above.length);
    this.#above.length = at;
    const { lead, at: leadAt } = this.#leads(this.#above, sentence);
    this.#push({ text, line: { kind: 'item', of: this.#list, lead, depth: at, ...this.#leadAt(leadAt) } });
    this.#above.push({ text: lastSentenceOf(text, MAX_LEAD), at: this.place });
  }

  /** The row just written goes before those below it: they say their fields in the same order, and may be told apart from it. */
  over(cells: readonly string[]): void {
    const line = cells.map(nameOf).join('; ');
    this.#over = line.length <= MAX_LEAD ? line : '';
  }

  /** A row of one cell in a table without names may be the title of another: what stands before the table is not said of the rows below it. */
  parted(): void {
    this.#isParted = true;
  }
  #isParted = false;

  /** One row: each field by the name of its column, where it has one. Without names an empty cell is a dash, so that each value keeps its place. `under`: the row that heads those below it. */
  row(cells: readonly string[], names: readonly string[] = [], under = ''): void {
    const fields = cells.flatMap((cell, index) => {
      const [value, name = ''] = [this.#taken(cell), names[index]];
      if (names.length === 0) return [value === '' ? '–' : value];
      if (value === '' || name === '') return value === '' ? [] : [value];
      const ready = this.#names.get(name) ?? nameOf(name);
      this.#names.set(name, ready);
      return [ready === '' ? value : `${ready}: ${value}`];
    });
    if (names.length === 0) while (fields.at(-1) === '–') fields.pop();
    // Whoever reads the rows asks after each whether to give way: a wide row is much work, however short it is.
    this.pace.due(16 * cells.length);
    if (fields.length === 0) return;
    if (under !== this.#under.raw) this.#under = { raw: under, ready: nameOf(under) };
    const { lead: said, at } = this.#within ?? (this.#leadsTo('row') ? { lead: this.#before, at: this.#beforeAt } : { lead: '', at: undefined });
    const lead = this.#isParted ? '' : [said, this.#over].filter((part) => part !== '').join('\n');
    const above = this.#under.ready;
    const text = `${above === '' ? '' : `${above} – `}${fields.join('; ')}`;
    this.#repeated += text.length;
    this.pace.due(text.length);
    if (this.#repeated > MOST_REPEATED * this.most) throw refused('too_large', `the rows of the document hold more than ${MOST_REPEATED * this.most} characters with the names of their columns`);
    this.#push({ text, line: { kind: 'row', of: this.#list, lead, depth: 0, ...(said === '' ? {} : this.#leadAt(at)) } });
  }

  /** `scansToo`: a document of pictures alone is taken too, for whoever has them read. */
  done(scansToo = false): Extracted {
    const { blocks, hiddenParts, unreadStyles, unseenCharacters, pictures, scans, title } = this;
    if (!(scansToo && scans.length > 0) && !blocks.some(({ level }) => level === undefined)) throw refused('no_text', 'the document holds no text that can be searched');
    return { blocks, hiddenParts, unreadStyles, unseenCharacters, pictures, ...(scans.length > 0 ? { scans } : {}), ...(title === undefined ? {} : { title }) };
  }
}
