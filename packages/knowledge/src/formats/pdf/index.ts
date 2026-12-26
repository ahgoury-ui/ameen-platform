/**
 * Reads a PDF. A PDF knows no words, lines or tables: it says which letter is drawn where. What a
 * page shows is put together again from that, and each passage knows its page.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { Collector } from '../../extract/blocks.js';
import { refused } from '../../reading/refused.js';
import { ONLY_PAGE } from '../packed/seen.js';
import { partsOf, type Part } from './layout.js';
import { arabicOnly, toRows, type Row } from './lines.js';
import { guarded, openPdf, type Library } from './open.js';
import type { Matrix } from './paint.js';
import { Drawing, type Font, type Letter, type Rule } from './shown.js';
import { PdfWriter } from './write.js';

interface Sheet {
  rows: Row[];
  readonly rules: readonly Rule[];
  /** What is written at another angle, as pages of their own. */
  readonly turned: readonly (readonly Row[])[];
}
/** Letters of all pages, those with spaces included. */
const MOST_LETTERS = 1_500_000;

/** Forms that are filled in and notes put on the page are drawn beside its text. */
async function countBeside(page: PDFPageProxy, into: Collector): Promise<void> {
  const notes = await page.getAnnotations().catch(() => []) as readonly Record<string, unknown>[];
  for (const { subtype, fieldValue, contentsObj, hasAppearance } of notes) {
    if (subtype === 'Link' || subtype === 'Popup') continue;
    const said = (contentsObj as { readonly str?: unknown } | undefined)?.str;
    if (subtype === 'Widget' ? typeof fieldValue === 'string' && fieldValue !== '' && fieldValue !== 'Off' : hasAppearance === true && subtype !== 'Text' && subtype !== 'Highlight' && subtype !== 'Underline') into.pictures += 1;
    else if (typeof said === 'string' && said.trim() !== '') into.hiddenParts += 1;
  }
}

async function sheetOf(library: Library, document: PDFDocumentProxy, page: PDFPageProxy, into: Collector): Promise<{ readonly sheet: Sheet; readonly letters: number }> {
  const steps = await page.getOperatorList({ annotationMode: 0 });
  const view = page.getViewport({ scale: 1 });
  const layers = await document.getOptionalContentConfig();
  const shown = new Drawing({
    codes: library.OPS, steps: steps.fnArray, given: steps.argsArray as readonly unknown[], matrix: view.transform as unknown as Matrix, width: view.width, height: view.height,
    font: (name) => (page.commonObjs.has(name) ? page.commonObjs.get(name) as Font : undefined),
    isOn: (part) => layers.isVisible(part),
  }).show();
  into.hiddenParts += shown.hidden;
  into.unreadStyles += shown.doubts;
  const byAngle = new Map<number, Letter[]>();
  for (const letter of shown.letters) {
    const same = byAngle.get(letter.turned);
    if (same) same.push(letter);
    else byAngle.set(letter.turned, [letter]);
  }
  const [main, ...others] = [...byAngle].sort((a, b) => b[1].length - a[1].length);
  const rows = main ? toRows(main[1], ...(main[0] === 0 ? [shown.rules, shown.dots] as const : [[], []] as const)) : [];
  // A page without a letter is a picture as a whole.
  into.pictures += Math.max(shown.pictures, rows.length === 0 && shown.hidden === 0 ? 1 : 0);
  await countBeside(page, into);
  return { sheet: { rows, rules: main?.[0] === 0 ? shown.rules : [], turned: others.map(([, letters]) => toRows(letters, [])) }, letters: shown.letters.length };
}

const textOf = (row: Row): string => row.pieces.map(({ text }) => text).join(' ');
/** The same line on another page may name another page. */
const alike = (row: Row): string => `${Math.round(row.size)}:${textOf(row).replace(/[\d٠-٩]+/g, '#')}`;
const numberIn = (text: string): number => Number([...(/[\d٠-٩]+/.exec(text)?.[0] ?? '')].map((sign) => (sign >= '٠' ? sign.charCodeAt(0) - 0x660 : sign)).join(''));

/** Lines at the head and foot of the pages are said once, and the number of a page not at all. */
function withoutFrames(sheets: readonly Sheet[]): void {
  const edge = (rows: readonly Row[]): readonly number[] => [...new Set([0, 1, 2, rows.length - 3, rows.length - 2, rows.length - 1])].filter((index) => index >= 0 && index < rows.length && (rows.length > 6 || index === 0 || index === rows.length - 1));
  const pages = new Map<string, number>();
  const steps = new Map<number, number>();
  for (const [index, { rows }] of sheets.entries()) {
    for (const text of new Set(edge(rows).map((at) => alike(rows[at] as Row)))) pages.set(text, (pages.get(text) ?? 0) + 1);
    for (const at of new Set([0, rows.length - 1])) if (rows[at] && ONLY_PAGE.test(textOf(rows[at]))) steps.set(numberIn(textOf(rows[at])) - index, (steps.get(numberIn(textOf(rows[at])) - index) ?? 0) + 1);
  }
  const often = Math.max(2, sheets.length / 2);
  const said = new Set<string>();
  for (const [index, sheet] of sheets.entries()) {
    const { rows } = sheet;
    const edges = new Set(edge(rows));
    const isNumber = (at: number): boolean => (at === 0 || at === rows.length - 1) && ONLY_PAGE.test(textOf(rows[at] as Row)) && (/\p{L}/u.test(textOf(rows[at] as Row)) || (steps.get(numberIn(textOf(rows[at] as Row)) - index) ?? 0) >= 2);
    sheet.rows = rows.filter((row, at) => {
      if (!edges.has(at)) return true;
      if (isNumber(at)) return false;
      const text = alike(row);
      if ((pages.get(text) ?? 0) < often) return true;
      const again = said.has(text);
      said.add(text);
      return !again;
    });
  }
}

export async function readPdf(bytes: Uint8Array, into: Collector): Promise<void> {
  const { document, library, wire } = await openPdf(bytes, into);
  const sheets: Sheet[] = [];
  let all = 0;
  for (let number = 1; number <= document.numPages; number += 1) {
    const { sheet, letters } = await guarded(async () => {
      const page = await document.getPage(number);
      const read = await sheetOf(library, document, page, into);
      page.cleanup();
      // A page that is not whole is worse than none.
      if (wire.faults > 0) throw refused('malformed');
      return read;
    });
    all += letters;
    if (all > MOST_LETTERS) throw refused('too_large');
    sheets.push(sheet);
  }
  withoutFrames(sheets);
  const pages = sheets.map(({ rows, rules, turned }): Part[] => [...partsOf(arabicOnly(rows), rules), ...turned.flatMap((others) => partsOf(arabicOnly(others), []))]);
  new PdfWriter(into, pages).write();
}
