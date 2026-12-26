/** What a workbook says of its sheets, of its texts and of how its cells look. */
import type { Collector } from '../../extract/blocks.js';
import { refused } from '../../reading/refused.js';
import { isOn, unshaped, type OfficeFile } from '../packed/package.js';
import { TINY, isColour, sight } from '../packed/seen.js';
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

/** The texts of the workbook, which its cells name by number. Those no cell names are never used. */
export function textsOf(file: OfficeFile): readonly string[] {
  const texts: string[] = [];
  const xml = file.text(file.related(file.main, 'sharedStrings'));
  if (xml === undefined) return texts;
  let [current, reading, skipping]: [string, boolean, boolean] = ['', false, false];
  walk(xml, {
    open(name) {
      if (name === 'x:si') current = '';
      else if (name === 'x:rPh') skipping = true;
      else if (name === 'x:t') reading = !skipping;
    },
    close(name) {
      if (name === 'x:si') texts.push(unshaped(current));
      else if (name === 'x:rPh') skipping = false;
      else if (name === 'x:t') reading = false;
    },
    text(text) {
      if (reading) current += text;
    },
  });
  return texts;
}

export interface CellLook {
  readonly format: string;
  readonly bold: boolean;
  readonly seen: 'seen' | 'hidden' | 'doubt';
}
interface Font {
  bold: boolean;
  colour: string | undefined;
  points: number;
}

/** Colour of the usual theme by its number: only that of the ground matters. */
const colourOf = (given: Attributes): string | undefined => {
  const rgb = given.get('rgb')?.slice(-6);
  return isColour(rgb) ? rgb : given.get('theme') === '0' && !given.has('tint') ? 'FFFFFF' : given.get('indexed') === '9' || given.get('indexed') === '1' ? 'FFFFFF' : undefined;
};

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
        if (name === 'x:font') fonts.push({ bold: false, colour: undefined, points: 11 });
        else if (name === 'x:b' && font) font.bold = isOn(given.get('val'));
        else if (name === 'x:sz' && font) font.points = Number(given.get('val'));
        else if (name === 'x:color' && font) font.colour = colourOf(given);
      } else if (within === 'x:fills') {
        // No fill is white, and one of a pattern or of several colours is a ground nobody can tell.
        if (name === 'x:fill') fills.push('FFFFFF');
        else if (name === 'x:patternFill') fills[fills.length - 1] = given.get('patternType') === undefined || given.get('patternType') === 'none' ? 'FFFFFF' : '?';
        else if (name === 'x:fgColor' && fills.at(-1) === '?') fills[fills.length - 1] = colourOf(given) ?? '?';
        else if (name === 'x:gradientFill') fills[fills.length - 1] = '?';
      } else if (within === 'x:cellXfs' && name === 'x:xf') {
        const [id, look] = [Number(given.get('numFmtId') ?? 0), fonts[Number(given.get('fontId') ?? 0)]];
        looks.push({ format: formats.get(id) ?? builtIn(id), bold: look?.bold ?? false, seen: look && look.points > 0 && look.points < TINY ? 'hidden' : sight(look?.colour, fills[Number(given.get('fillId') ?? 0)] ?? 'FFFFFF') });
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
