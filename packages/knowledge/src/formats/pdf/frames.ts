/**
 * What stands at the head and foot of every page. Only the same words at the same place of the
 * page are taken for that, and they are said once and counted. Lines that differ in a figure are
 * never the same: they are fees of two cards.
 */
import { hasFigure } from '../../text/raised.js';
import { ONLY_PAGE } from '../packed/seen.js';
import type { Counts } from './levels.js';
import type { Row } from './lines.js';

export interface Framed {
  rows: Row[];
  /** Those that stand on other pages as well, said with the first. */
  frame: Row[];
  readonly height: number;
}

const NUMBER = /[\d٠-٩]+/g;
const YEAR = /(?<!\p{N})(?:19|20|١٩|٢٠)[\d٠-٩]{2}(?!\p{N})/gu;
const PAGE_WORD = /(?:page|صفحة)\s*$/iu;
const valueOf = (digits: string): number => Number([...digits].map((sign) => (sign >= '٠' ? sign.charCodeAt(0) - 0x660 : sign)).join(''));
const textOf = (row: Row): string => row.pieces.map(({ text }) => text).join(' ');

/** The text of a line without the number of its page, where it names that: "Fees 2026 – page 3 of 9". */
function withoutPage(text: string, page: number, pages: number): string {
  return text.replace(NUMBER, (digits, at: number) => (valueOf(digits) === page && (PAGE_WORD.test(text.slice(Math.max(0, at - 40), at)) || new RegExp(`^\\s*(?:/|of|من)\\s*(?:${pages}|${[...String(pages)].map((sign) => String.fromCharCode(0x630 + sign.charCodeAt(0))).join('')})(?!\\p{N})`, 'iu').test(text.slice(at + digits.length, at + digits.length + 40))) ? '#' : digits));
}

/** Rows at the edges of a page, and whether a space sets them apart from the rest of it. */
function edgesOf({ rows }: Framed): ReadonlyMap<number, boolean> {
  const steps = rows.slice(1).map((row, index) => row.down - (rows[index] as Row).down);
  const usual = [...steps].sort((a, b) => a - b)[steps.length >> 1] ?? 0;
  const edges = new Map<number, boolean>();
  const isWide = (step: number | undefined, { size }: Row): boolean => step !== undefined && step > Math.max(1.8 * size, 1.5 * usual);
  for (const at of [0, 1, 2]) {
    const [head, foot] = [at, rows.length - 1 - at];
    if (head < rows.length) edges.set(head, [0, 1, 2].some((next) => next >= at && isWide(steps[next], rows[head] as Row)));
    if (foot >= 0 && (foot > 2 || rows.length < 6)) edges.set(foot, (edges.get(foot) ?? false) || [0, 1, 2].some((next) => next >= at && isWide(steps[steps.length - 1 - next], rows[foot] as Row)));
  }
  return edges;
}

/** Whether a line says only which page it is. */
function numbersPages(sheets: readonly Framed[]): (sheet: number, at: number) => boolean {
  const steps = new Map<number, number>();
  const stepAt = (sheet: number, at: number): number | undefined => {
    const { rows } = sheets[sheet] as Framed;
    const text = (at === 0 || at === rows.length - 1) && rows[at] ? textOf(rows[at]) : '';
    const [digits] = text.match(NUMBER) ?? [];
    return digits !== undefined && ONLY_PAGE.test(text) ? valueOf(digits) - sheet : undefined;
  };
  for (const [sheet, { rows }] of sheets.entries()) {
    for (const at of new Set([0, rows.length - 1])) {
      const step = stepAt(sheet, at);
      if (step !== undefined) steps.set(step, (steps.get(step) ?? 0) + 1);
    }
  }
  return (sheet, at) => {
    const step = stepAt(sheet, at);
    if (step === undefined) return false;
    const { rows } = sheets[sheet] as Framed;
    // A figure alone may be one of the text. It numbers the pages only when it counts them.
    return /page|صفحة/i.test(textOf(rows[at] as Row)) || (steps.get(step) ?? 0) >= 2;
  };
}

export function withoutFrames(sheets: readonly Framed[], counts: Counts): void {
  const isNumber = numbersPages(sheets);
  const keyOf = (row: Row, sheet: number): string => `${Math.round(row.size)}:${Math.round(row.pieces[0]?.from ?? 0)}:${withoutPage(textOf(row), sheet + 1, sheets.length)}`;
  /** Where the same line stands, on how many pages, and on how many of them it is apart. */
  const found = new Map<string, { readonly downs: number[]; apart: number }>();
  const edges = sheets.map(edgesOf);
  for (const [sheet, { rows }] of sheets.entries()) {
    for (const [at, apart] of edges[sheet] as ReadonlyMap<number, boolean>) {
      const row = rows[at] as Row;
      const one = found.get(keyOf(row, sheet)) ?? { downs: [], apart: 0 };
      found.set(keyOf(row, sheet), one);
      one.downs.push(row.down);
      if (apart) one.apart += 1;
    }
  }
  const isFrame = (row: Row, sheet: number): boolean => {
    const { downs, apart } = found.get(keyOf(row, sheet)) ?? { downs: [], apart: 0 };
    const same = downs.filter((down) => Math.abs(down - row.down) < 1.5).length;
    if (same < Math.max(2, sheets.length / 2)) return false;
    if (apart >= same) return true;
    // Without a space before the text it is one only at the very edge, in one piece, without a figure, and on more than two pages.
    const { height } = sheets[sheet] as Framed;
    const isAtEdge = row.down < 0.1 * height || row.down > 0.9 * height;
    return same > 2 && isAtEdge && row.pieces.length === 1 && !hasFigure(withoutPage(textOf(row), sheet + 1, sheets.length).replace(YEAR, ''));
  };
  const said = new Set<string>();
  for (const [index, sheet] of sheets.entries()) {
    sheet.rows = sheet.rows.filter((row, at) => {
      if (!edges[index]?.has(at)) return true;
      if (isNumber(index, at)) return false;
      if (!isFrame(row, index)) return true;
      const key = keyOf(row, index);
      if (!said.has(key)) {
        said.add(key);
        counts.hiddenParts += 1;
        sheet.frame.push(row);
      }
      return false;
    });
  }
}
