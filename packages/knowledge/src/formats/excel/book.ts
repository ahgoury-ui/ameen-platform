/** What a workbook says of its sheets, of its texts and of how its cells look. */
import type { Collector } from '../../extract/blocks.js';
import { refused } from '../../reading/refused.js';
import { isOn, unshaped, type OfficeFile } from '../packed/package.js';
import { TINY, isColour, sight } from '../packed/seen.js';
import type { Stand } from '../../text/raised.js';
import { walk, type Attributes } from '../packed/xml.js';
import { builtIn } from './numbers.js';

export interface SheetNamed {
  readonly name: string;
  readonly part: string;
  /** From 1, among all sheets, as they stand side by side in Excel. */
  readonly number: number;
  readonly hidden: boolean;
}

export function sheetsOf(file: OfficeFile): { readonly sheets: readonly SheetNamed[]; readonly from1904: boolean } {
  const relations = file.relations(file.main);
  const sheets: SheetNamed[] = [];
  let from1904 = false;
  walk(file.need(file.main), {
    open(name, given) {
      if (name === 'x:workbookPr') from1904 = given.has('date1904') && isOn(given.get('date1904'));
      if (name !== 'x:sheet') return;
      const relation = relations.get(given.get('r:id') ?? '');
      // A sheet of its own that is a chart has no cells.
      sheets.push({ name: given.get('name') ?? '', part: relation?.type === 'worksheet' ? relation.part : '', number: sheets.length + 1, hidden: (given.get('state') ?? 'visible') !== 'visible' });
    },
    close: () => undefined,
  });
  if (sheets.length > 1000) throw refused('too_large');
  return { sheets, from1904 };
}

/** Colour of the usual theme by its number: only that of the ground matters. */
const colourOf = (given: Attributes): string | undefined => {
  const rgb = given.get('rgb')?.slice(-6);
  return isColour(rgb) ? rgb : given.get('theme') === '0' && !given.has('tint') ? 'FFFFFF' : given.get('indexed') === '9' || given.get('indexed') === '1' ? 'FFFFFF' : undefined;
};

/** Letters within a cell that have a look of their own. */
export interface Run {
  readonly text: string;
  readonly look: Font | undefined;
}
/** The text of a cell, in parts where they differ in how they look. */
export type CellText = string | readonly Run[];

const plainFont = (): Font => ({ bold: false, colour: undefined, points: 11, struck: false, stand: undefined });

function lookOf(font: Font, name: string, given: Attributes): void {
  if (name === 'x:b') font.bold = isOn(given.get('val'));
  else if (name === 'x:sz') font.points = Number(given.get('val'));
  else if (name === 'x:color') font.colour = colourOf(given);
  else if (name === 'x:strike') font.struck = isOn(given.get('val'));
  else if (name === 'x:vertAlign') font.stand = given.get('val') === 'superscript' ? 'up' : given.get('val') === 'subscript' ? 'down' : undefined;
}

/** Reads one text, in a list of them or within a cell. */
export class TextReader {
  #runs: { text: string; look: Font | undefined }[] = [];
  #look: Font | undefined;
  #inLook = false;
  #reading = false;
  #aside = false;

  open(name: string, given: Attributes): void {
    if (name === 'x:rPh') this.#aside = true;
    else if (name === 'x:rPr') [this.#look, this.#inLook] = [plainFont(), true];
    else if (this.#inLook && this.#look) lookOf(this.#look, name, given);
    else if (name === 'x:t') {
      this.#reading = !this.#aside;
      if (this.#reading) this.#runs.push({ text: '', look: this.#look });
    }
  }

  close(name: string): void {
    if (name === 'x:rPh') this.#aside = false;
    else if (name === 'x:rPr') this.#inLook = false;
    else if (name === 'x:t') this.#reading = false;
    else if (name === 'x:r') this.#look = undefined;
  }

  text(text: string): void {
    const run = this.#runs.at(-1);
    if (this.#reading && run) run.text += text;
  }

  take(): CellText {
    const runs = this.#runs.map(({ text, look }) => ({ text: unshaped(text), look }));
    this.#runs = [];
    return runs.some(({ look }) => look !== undefined) ? runs : runs.map(({ text }) => text).join('');
  }
}

/** The texts of the workbook, which its cells name by number. Those no cell names are never used. */
export function textsOf(file: OfficeFile): readonly CellText[] {
  const texts: CellText[] = [];
  const xml = file.text(file.related(file.main, 'sharedStrings'));
  if (xml === undefined) return texts;
  const reader = new TextReader();
  walk(xml, {
    open: (name, given) => reader.open(name, given),
    close(name) {
      if (name === 'x:si') texts.push(reader.take());
      else reader.close(name);
    },
    text: (text) => reader.text(text),
  });
  return texts;
}

export interface CellLook {
  readonly format: string;
  readonly bold: boolean;
  readonly seen: Seen;
  /** The colour behind its letters. */
  readonly ground: string;
}
type Seen = 'seen' | 'hidden' | 'doubt';
export interface Font {
  bold: boolean;
  colour: string | undefined;
  points: number;
  struck: boolean;
  stand: Stand | undefined;
}
/** Whether letters hold on their ground. What is struck through does not hold any more. */
export const seenOn = (look: Font | undefined, ground: string): Seen => (look && ((look.points > 0 && look.points < TINY) || look.struck) ? 'hidden' : sight(look?.colour, ground));

export function looksOf(file: OfficeFile): readonly CellLook[] {
  const formats = new Map<number, string>();
  const [fonts, fills, looks]: [Font[], (string | undefined)[], CellLook[]] = [[], [], []];
  const xml = file.text(file.related(file.main, 'styles'));
  if (xml === undefined) return looks;
  let within = '';
  walk(xml, {
    open(name, given) {
      const font = fonts.at(-1);
      if (['x:fonts', 'x:fills', 'x:cellXfs', 'x:cellStyleXfs', 'x:dxfs'].includes(name)) within = name;
      else if (name === 'x:numFmt' && within !== 'x:dxfs') formats.set(Number(given.get('numFmtId')), given.get('formatCode') ?? '');
      else if (within === 'x:fonts') {
        if (name === 'x:font') fonts.push(plainFont());
        else if (font) lookOf(font, name, given);
      } else if (within === 'x:fills') {
        // No fill is white, and one of a pattern or of several colours is a ground nobody can tell.
        if (name === 'x:fill') fills.push('FFFFFF');
        else if (name === 'x:patternFill') fills[fills.length - 1] = given.get('patternType') === undefined || given.get('patternType') === 'none' ? 'FFFFFF' : '?';
        else if (name === 'x:fgColor' && fills.at(-1) === '?') fills[fills.length - 1] = colourOf(given) ?? '?';
        else if (name === 'x:gradientFill') fills[fills.length - 1] = '?';
      } else if (within === 'x:cellXfs' && name === 'x:xf') {
        const [id, look] = [Number(given.get('numFmtId') ?? 0), fonts[Number(given.get('fontId') ?? 0)]];
        const ground = fills[Number(given.get('fillId') ?? 0)] ?? 'FFFFFF';
        looks.push({ format: formats.get(id) ?? builtIn(id), bold: look?.bold ?? false, seen: seenOn(look, ground), ground });
      }
    },
    close: () => undefined,
  });
  return looks;
}

/** Comments, which nobody sees who only looks at the sheet, and boxes with text, which lie over the cells and belong to none. */
export function countBeside(file: OfficeFile, sheet: string, into: Collector): void {
  for (const { type, part } of file.relations(sheet).values()) {
    const xml = type === 'comments' || type === 'drawing' ? file.text(part) : undefined;
    if (xml === undefined) continue;
    walk(xml, {
      open(name) {
        if (type === 'comments' && name === 'x:comment') into.hiddenParts += 1;
        if (type === 'drawing' && name === '?:txBody') into.pictures += 1;
      },
      close: () => undefined,
    });
  }
}
