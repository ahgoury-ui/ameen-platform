/** Goes over the text of a Word file: its paragraphs, lists and tables, and what of them a reader does not see. */
import type { Collector } from '../../extract/blocks.js';
import { Joined } from '../../text/raised.js';
import { isOn, unshaped } from '../packed/package.js';
import { Grid, ONLY_PAGE, sight, spanOf, type Attributes, type Handler } from '../packed/seen.js';
import type { Numbers } from './numbers.js';
import { isTiny, levelOf, lookOf, type Look, type Styles } from './styles.js';

/** What a page does not show, whatever is in it: orders to Word, and what was deleted. */
const UNSHOWN = new Set(['w:delText', 'w:delInstrText', 'w:fldData', 'w:rt', 'w:sectPrChange', 'w:pPrChange', 'w:rPrChange', 'w:tblPrChange', 'w:tcPrChange', 'w:trPrChange', 'w:tblGridChange', 'w:tblPrExChange', 'w:numberingChange', 'w:docPartPr', 'w:placeholder']);
const DELETED = new Set(['w:del', 'w:moveFrom']);
/** A mark for done and one for not done, as Word takes them from its fonts of signs. */
const SIGNS: Readonly<Record<string, string>> = { F0FC: '✓', F0FB: '✗', F0FE: '☑', F0A8: '☐' };

interface Paragraph {
  readonly said: Joined;
  numbersPage: boolean;
  style: string | undefined;
  level: number | undefined;
  list: string | undefined;
  depth: number | undefined;
  /** What it says of the look of its letters, for all of them. */
  ground: string | undefined;
  /** The sign that ends it is hidden or deleted, and with it its number. */
  gone: boolean;
}

interface Table {
  readonly grid: Grid;
  /** Whether its style may colour its cells, which then are of a colour that is not known. */
  coloured: boolean;
  style: string | undefined;
  /** Its first row looks as its style says of one. */
  heads: boolean;
  cell: { readonly parts: string[]; span: number; goesOn: boolean; ground: string | undefined } | undefined;
  row: Row;
}
interface Row {
  names: boolean;
  before: number;
  hidden: boolean;
  deleted: boolean;
  cells: number;
  /** The first of its table. */
  readonly first: boolean;
  /** Letters of it that are bold, and others. */
  bold: boolean;
  plain: boolean;
}
const newRow = (first = false): Row => ({ first, names: false, before: 0, hidden: false, deleted: false, cells: 0, bold: false, plain: false });

export interface Around {
  readonly styles: Styles;
  readonly numbers: Numbers;
  /** The text of a note, by its number, which stands at the foot of a page and is told after the paragraph that names it. */
  note(kind: 'footnote' | 'endnote', id: string): string;
  /** Behind the page there is a colour. */
  readonly page: string | undefined;
}

export class Body implements Handler {
  #paragraph: Paragraph | undefined;
  /** Paragraphs a box stands in, and tables a table stands in. */
  readonly #outer: { readonly paragraph: Paragraph | undefined; readonly look: Look; readonly style: string | undefined }[] = [];
  readonly #tables: Table[] = [];
  readonly #properties: string[] = [];
  #look: Look = {};
  #runStyle: string | undefined;
  #skipping = 0;
  #inText = false;
  #drawings = 0;
  #front = false;
  /** How many boxes were open where a drawing began that is not shown. */
  #hiddenBox: number | undefined;
  #notes: string[] = [];
  /** The orders to Word that are open: what each says, and whether what follows is what came of it. */
  readonly #fields: { order: string; done: boolean }[] = [];
  #inOrder = false;

  constructor(private readonly into: Collector, private readonly around: Around) {}

  open(name: string, given: Attributes): void {
    if (this.#skipping > 0) this.#skipping += 1;
    else if (DELETED.has(name) && this.#properties.length === 0) {
      this.into.hiddenParts += 1;
      this.#skipping = 1;
    } else if (UNSHOWN.has(name)) this.#skipping = 1;
    else if (name.startsWith('m:oMath')) {
      this.into.pictures += 1;
      this.#skipping = 1;
    } else if (/^w:(?:p|r|t|tr|tc|tbl)Pr$/.test(name)) this.#properties.push(name);
    else if (this.#properties.length > 0) this.#property(name, given);
    else if (name.startsWith('w:')) this.#element(name, given);
    else this.#drawing(name, given);
  }

  close(name: string): void {
    if (this.#skipping > 0) this.#skipping -= 1;
    else if (name === this.#properties.at(-1)) this.#properties.pop();
    else if (this.#properties.length > 0) return;
    else if (name === 'w:t') this.#inText = false;
    else if (name === 'w:instrText') this.#inOrder = false;
    else if (name === 'w:fldSimple') this.#fields.pop();
    else if (name === 'w:p') this.#endParagraph();
    else if (name === 'w:txbxContent') {
      const outer = this.#outer.pop();
      [this.#paragraph, this.#look, this.#runStyle] = [outer?.paragraph, outer?.look ?? {}, outer?.style];
    }
    else if (name === 'w:drawing' || name === 'w:pict') {
      this.#drawings -= 1;
      if (this.#hiddenBox === this.#outer.length) this.#hiddenBox = undefined;
    }
    else if (name === 'w:tc') this.#endCell();
    else if (name === 'w:tr') this.#endRow();
    else if (name === 'w:tbl') this.#endTable();
  }

  text(text: string): void {
    if (this.#skipping > 0) return;
    const field = this.#fields.at(-1);
    if (this.#inOrder && field) field.order += text;
    // The number of the page is another one on each.
    else if (this.#inText && this.#fields.some(({ order, done }) => done && /^\s*(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i.test(order))) {
      if (this.#paragraph) this.#paragraph.numbersPage = true;
    } else if (this.#inText) this.#write(text);
  }

  #write(raw: string): void {
    if (!this.#paragraph) return;
    if (raw.trim() === '') {
      this.#paragraph.said.add(raw);
      return;
    }
    const { styles, page } = this.around;
    const style = styles.get(this.#paragraph.style ?? styles.usual).look;
    const look: Look = { ...style, ...(this.#runStyle === undefined ? {} : styles.get(this.#runStyle).look), ...this.#look };
    const table = this.#tables.at(-1);
    const ground = look.ground ?? this.#paragraph.ground ?? table?.cell?.ground ?? (table?.coloured || this.#outer.length > 0 ? '?' : (page ?? 'FFFFFF'));
    const seen = sight(look.colour, ground);
    if (look.hidden || look.struck || isTiny(look) || seen === 'hidden') {
      this.into.hiddenParts += 1;
      return;
    }
    if (seen === 'doubt') this.into.unreadStyles += 1;
    this.#paragraph.said.add(unshaped(raw), look.stand);
    if (table) table.row[(look.bold ?? (table.row.first && table.heads && styles.get(table.style).boldHead === true)) ? 'bold' : 'plain'] = true;
  }

  #element(name: string, given: Attributes): void {
    if (name === 'w:p') this.#paragraph = { said: new Joined(), numbersPage: false, style: undefined, level: undefined, list: undefined, depth: undefined, ground: undefined, gone: false };
    else if (name === 'w:r') [this.#look, this.#runStyle] = [{}, undefined];
    else if (name === 'w:t') this.#inText = true;
    else if (name === 'w:instrText') this.#inOrder = true;
    else if (name === 'w:fldSimple') this.#fields.push({ order: given.get('w:instr') ?? '', done: true });
    else if (name === 'w:fldChar') this.#field(given.get('w:fldCharType'));
    else if (name === 'w:tab' || name === 'w:br' || name === 'w:cr' || name === 'w:ptab') this.#write(' ');
    else if (name === 'w:noBreakHyphen') this.#write('-');
    else if (name === 'w:sym') {
      const sign = SIGNS[(given.get('w:char') ?? '').toUpperCase()];
      if (sign === undefined) this.into.pictures += 1;
      else this.#write(sign);
    } else if (name === 'w:footnoteReference' || name === 'w:endnoteReference') {
      const note = this.around.note(name === 'w:footnoteReference' ? 'footnote' : 'endnote', given.get('w:id') ?? '');
      if (note !== '') this.#notes.push(note);
    } else if (name === 'w:object' || name === 'w:altChunk' || name === 'w:subDoc') this.into.pictures += 1;
    else if (name === 'w:drawing' || name === 'w:pict') this.#drawings += 1;
    else if (name === 'w:txbxContent') {
      this.#outer.push({ paragraph: this.#paragraph, look: this.#look, style: this.#runStyle });
      this.#paragraph = undefined;
    } else if (name === 'w:tbl') {
      // What stands in a table within a cell is said in the cell.
      this.#tables.push({ grid: new Grid(), coloured: false, style: undefined, heads: false, cell: undefined, row: { ...newRow(), cells: -1 } });
    } else if (name === 'w:tr') {
      const table = this.#tables.at(-1);
      if (table) table.row = newRow(table.row.cells < 0);
    } else if (name === 'w:tc') {
      const table = this.#tables.at(-1);
      if (table) table.cell = { parts: [], span: 1, goesOn: false, ground: undefined };
    }
  }

  #field(step: string | undefined): void {
    const field = this.#fields.at(-1);
    if (step === 'begin') this.#fields.push({ order: '', done: false });
    else if (step === 'separate' && field) field.done = true;
    else if (step === 'end') this.#fields.pop();
  }

  /** What is drawn is looked at only for whether it hides something. */
  #drawing(name: string, given: Attributes): void {
    if (this.#drawings === 0) return;
    if (name === '?:docPr' && given.has('hidden') && isOn(given.get('hidden'))) {
      this.into.hiddenParts += 1;
      // Nor are the boxes in it.
      this.#hiddenBox = this.#outer.length;
    } else if (name === '?:anchor') this.#front = !isOn(given.get('behindDoc') ?? '0');
    // A picture that lies over the text, and nobody can say over which.
    else if (name === '?:wrapNone' && this.#front) this.into.unreadStyles += 1;
  }

  #property(name: string, given: Attributes): void {
    const value = given.get('w:val');
    const of = this.#properties[0];
    const table = this.#tables.at(-1);
    if (this.#properties.includes('w:rPr')) {
      // Within `pPr` it is the look of the sign that ends the paragraph, which nobody sees.
      if (of !== 'w:rPr') {
        if (this.#paragraph && (DELETED.has(name) || lookOf(name, given).hidden)) this.#paragraph.gone = true;
        return;
      }
      if (name === 'w:rStyle') this.#runStyle = value;
      else this.#look = { ...this.#look, ...lookOf(name, given) };
    } else if (of === 'w:pPr' && this.#paragraph) {
      if (name === 'w:pStyle') this.#paragraph.style = value;
      else if (name === 'w:outlineLvl') this.#paragraph.level = levelOf(value) ?? 0;
      else if (name === 'w:numId') this.#paragraph.list = value;
      else if (name === 'w:ilvl') this.#paragraph.depth = Number(value) || 0;
      else if (name === 'w:shd') this.#paragraph.ground = lookOf(name, given).ground;
    } else if (of === 'w:tblPr' && table) {
      if (name === 'w:tblStyle') [table.coloured, table.style] = [!/^(?:TableGrid|TableNormal)$/i.test(value ?? ''), value];
      else if (name === 'w:tblLook') table.heads = given.has('w:firstRow') ? isOn(given.get('w:firstRow')) : (Number.parseInt(value ?? '0', 16) & 0x20) !== 0;
    } else if (of === 'w:trPr' && table) {
      if (name === 'w:tblHeader') table.row.names = isOn(value);
      else if (name === 'w:gridBefore') table.row.before = spanOf(value);
      else if (name === 'w:hidden') table.row.hidden = isOn(value);
      else if (name === 'w:del') table.row.deleted = true;
    } else if (of === 'w:tcPr' && table?.cell) {
      if (name === 'w:gridSpan') table.cell.span = spanOf(value);
      else if (name === 'w:vMerge') table.cell.goesOn = value === undefined || value === 'continue';
      else if (name === 'w:shd') table.cell.ground = lookOf(name, given).ground;
    }
  }

  #endParagraph(): void {
    const paragraph = this.#paragraph;
    this.#paragraph = undefined;
    if (!paragraph) return;
    const style = this.around.styles.get(paragraph.style ?? this.around.styles.usual);
    const [list, level] = [paragraph.list ?? style.list ?? '0', paragraph.level ?? style.level];
    const { numbers } = this.around;
    const depth = Math.min(8, Math.max(0, paragraph.depth ?? style.depth ?? numbers.depthOf(list, paragraph.style) ?? 0));
    const said = paragraph.said.take();
    const empty = said.trim() === '';
    // An empty paragraph has its number as well, unless it is not there for a reader.
    const mark = list === '0' || (empty && paragraph.gone) ? undefined : numbers.next(list, depth);
    if (empty) return;
    const text = `${mark === undefined || mark === '' ? '' : `${mark} `}${said}`;
    if (this.#hiddenBox !== undefined && this.#outer.length > this.#hiddenBox) return;
    if (paragraph.numbersPage && ONLY_PAGE.test(text)) return;
    const table = this.#tables.at(-1);
    if (table) {
      if (level) table.grid.arranges = true;
      if (text.trim() !== '') table.cell?.parts.push(text);
      return;
    }
    if (level) this.into.add(text, level);
    else if (mark !== undefined) this.into.item(text, depth, list);
    else this.into.add(text);
    if (this.#outer.length === 0) this.#endNotes();
  }

  #endNotes(): void {
    for (const note of this.#notes.splice(0)) this.into.aside(note);
  }

  #endCell(): void {
    const table = this.#tables.at(-1);
    if (!table?.cell) return;
    const { parts, span, goesOn } = table.cell;
    if (table.row.cells === 0) table.grid.row(table.row.before);
    table.row.cells += 1;
    // A note holds for its cell. One of a name stands below the table: it would else be said with every row.
    const notes = table.grid.rows > 1 ? this.#notes.splice(0).map((note) => `(${note.trim()})`) : [];
    table.grid.cell([...parts, ...notes].join(' '), span, goesOn);
    table.cell = undefined;
  }

  #endRow(): void {
    const table = this.#tables.at(-1);
    if (!table || table.row.cells === 0) return;
    if (table.row.hidden || table.row.deleted) {
      this.into.hiddenParts += 1;
      table.grid.drop();
      return;
    }
    table.grid.ended({ names: table.row.names, looks: table.row.bold && !table.row.plain, whole: table.row.cells === 1 });
  }

  #endTable(): void {
    const table = this.#tables.pop();
    const outer = this.#tables.at(-1);
    if (!table) return;
    if (outer) {
      outer.cell?.parts.push(table.grid.flat(this.into));
      return;
    }
    table.grid.write(this.into);
    this.#endNotes();
  }
}
