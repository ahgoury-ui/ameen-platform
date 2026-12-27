/**
 * Reads a PDF. A PDF knows no words, lines or tables: it says which letter is drawn where. What a
 * page shows is put together again from that, and each passage knows its page.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { Collector } from '../../extract/blocks.js';
import { refused } from '../../reading/refused.js';
import { withoutFrames } from './frames.js';
import { partsOf, type Part } from './layout.js';
import { withoutStruck } from './levels.js';
import { arabicOnly, toRows, type Row } from './lines.js';
import { guarded, openPdf, type Library } from './open.js';
import type { Matrix } from './paint.js';
import { Drawing, type Font, type Letter, type Rule } from './shown.js';
import { PdfWriter } from './write.js';

interface Sheet {
  rows: Row[];
  frame: Row[];
  readonly height: number;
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
    // A line drawn through the text by hand: what it is through is not known.
    if (subtype === 'StrikeOut') into.unreadStyles += 1;
    else if (subtype === 'Widget' ? typeof fieldValue === 'string' && fieldValue !== '' && fieldValue !== 'Off' : hasAppearance === true && subtype !== 'Text' && subtype !== 'Highlight' && subtype !== 'Underline') into.pictures += 1;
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
  const [rules, dots] = main?.[0] === 0 ? [shown.rules, shown.dots] : [[], []];
  const rows = main ? toRows(withoutStruck(main[1], rules, into), rules, into, dots) : [];
  // A page without a letter is a picture as a whole.
  into.pictures += Math.max(shown.pictures, rows.length === 0 && shown.hidden === 0 ? 1 : 0);
  // Text that nobody sees may be what another program made of the picture. It is not used.
  if (rows.length === 0 && shown.pictures > 0) into.scans.push(page.pageNumber);
  await countBeside(page, into);
  return { sheet: { rows, frame: [], height: view.height, rules, turned: others.map(([, letters]) => toRows(letters, [], into)) }, letters: shown.letters.length };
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
  withoutFrames(sheets, into);
  const pages = sheets.map(({ rows, frame, rules, turned }): Part[] => [...frame.flatMap((row) => partsOf(arabicOnly([row]), [], into)).map((part) => (part.kind === 'line' ? { ...part, frame: true } : part)), ...partsOf(arabicOnly(rows), rules, into), ...turned.flatMap((others) => partsOf(arabicOnly(others), [], into))]);
  new PdfWriter(into, pages).write();
}
