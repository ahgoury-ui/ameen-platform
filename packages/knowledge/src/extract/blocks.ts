/** What every reader of a format gives: headings and texts in their order, and what it left out. */
import type { DocumentPlace } from '@ameen/kernel';
import type { Pace } from '../pace.js';
import { refused } from '../reading/refused.js';
import { clean, oneLine } from '../text/clean.js';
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
  /** Style sheets and rules that may hide text and could not be read: hidden text may be among the blocks, and an approver is told. */
  readonly unreadStyles: number;
  /** Characters without a shape that were taken out. */
  readonly unseenCharacters: number;
  /** Pictures, drawings and pages without text: what is written in them was not read, and an approver is told. */
  readonly pictures: number;
}

const MAX_DEPTH = 6;
/** The longest sentence before a list that is repeated with its items. */
const MAX_LEAD = 200;

/** How often the text of a document may stand in its rows, which say the names of their columns each time. */
const MOST_REPEATED = 4;
/** The name of a column, or what heads some rows. It is said again with every row, so it is short. */
const nameOf = (raw = ''): string => oneLine(clean(raw.slice(0, MAX_LEAD)).text);

/** Collects blocks within a limit. */
export class Collector {
  readonly blocks: Block[] = [];
  hiddenParts = 0;
  unreadStyles = 0;
  unseenCharacters = 0;
  pictures = 0;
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
  /** The items above the next one, by depth. */
  #above: { readonly text: string; readonly at: DocumentPlace | undefined }[] = [];
  /** The names of the table that is read, made ready once: it says them again with every row. */
  #names: { readonly raw: readonly string[]; readonly ready: readonly string[] } = { raw: [], ready: [] };
  #under = { raw: '', ready: '' };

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
    const line = oneLine(text);
    this.#characters += line.length;
    if (this.#characters > this.most) throw refused('too_large', `the document holds more than ${this.most} characters of text`);
    return line;
  }

  /** A heading or a paragraph. */
  add(raw: string, level?: number): void {
    const line = this.#taken(raw);
    if (line === '') return;
    this.apart();
    this.#before = level === undefined ? lastSentenceOf(line, MAX_LEAD) : '';
    this.#beforeAt = this.place;
    this.#after = undefined;
    this.#push(level === undefined ? { text: line } : { level, text: line });
  }

  /** What comes is another list or table. */
  apart(): void {
    this.#list += 1;
    this.#above = [];
  }

  /** A sentence belongs to the list after it and not to a table after that list, nor the other way round. */
  #leadOf(kind: Line['kind']): void {
    if (this.#after !== undefined && this.#after !== kind) this.#before = '';
    this.#after = kind;
  }

  item(raw: string, depth = 0): void {
    const text = this.#taken(raw);
    if (text === '') return;
    this.#leadOf('item');
    const at = Math.min(depth, MAX_DEPTH, this.#above.length);
    this.#above.length = at;
    const leads = [{ text: this.#before, at: this.#beforeAt }, ...this.#above].filter((part) => part.text !== '');
    const lead = leads.map((part) => part.text).join(' ').slice(-2 * MAX_LEAD);
    this.#push({ text, line: { kind: 'item', of: this.#list, lead, depth: at, ...this.#leadAt(leads[0]?.at) } });
    this.#above.push({ text: lastSentenceOf(text, MAX_LEAD), at: this.place });
  }

  /** One row: each field by the name of its column, where it has one. `under`: the row that heads those below it. */
  row(cells: readonly string[], names: readonly string[] = [], under = ''): void {
    if (names.length > 0 && this.#names.raw !== names) this.#names = { raw: names, ready: names.map(nameOf) };
    const ready = names.length > 0 ? this.#names.ready : [];
    const fields = cells.flatMap((cell, index) => {
      const [value, name = ''] = [this.#taken(cell), ready[index]];
      return value === '' ? [] : [name === '' ? value : `${name}: ${value}`];
    });
    // Whoever reads the rows asks after each whether to give way: a wide row is much work, however short it is.
    this.pace.due(16 * cells.length);
    if (fields.length === 0) return;
    if (under !== this.#under.raw) this.#under = { raw: under, ready: nameOf(under) };
    this.#leadOf('row');
    const above = this.#under.ready;
    const text = `${above === '' ? '' : `${above} – `}${fields.join('; ')}`;
    this.#repeated += text.length;
    this.pace.due(text.length);
    if (this.#repeated > MOST_REPEATED * this.most) throw refused('too_large', `the rows of the document hold more than ${MOST_REPEATED * this.most} characters with the names of their columns`);
    this.#push({ text, line: { kind: 'row', of: this.#list, lead: this.#before, depth: 0, ...(this.#before === '' ? {} : this.#leadAt(this.#beforeAt)) } });
  }

  done(): Extracted {
    const { blocks, hiddenParts, unreadStyles, unseenCharacters, pictures, title } = this;
    if (!blocks.some(({ level }) => level === undefined)) throw refused('no_text', 'the document holds no text that can be searched');
    return { blocks, hiddenParts, unreadStyles, unseenCharacters, pictures, ...(title === undefined ? {} : { title }) };
  }
}
