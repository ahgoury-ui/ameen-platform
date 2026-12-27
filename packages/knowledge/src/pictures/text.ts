/**
 * What the pages that were read from pictures say, as passages (decision 0085). A place that was not
 * read with certainty keeps its place as a gap, so that no sentence looks whole that is not. A
 * figure is told only beside a word of its own row: alone it would be told of whatever stands near.
 */
import { MAX_PASSAGE, type Passage } from '../chunk.js';
import type { Part } from './judge.js';
import type { Scan, ScannedLine } from './scan.js';

/** What everybody sees where something was not read. */
export const GAP = '[…]';
/** Rows are put together up to here, so that what they are about stands with them. */
const TARGET = 450;

/** What is kept of a page that was read. */
export type PageScan = Omit<Scan, 'shown'> & { readonly page: number };

export type Box = readonly [left: number, top: number, right: number, bottom: number];
export interface FigureSeen {
  /** Page, line and part: the same whatever becomes of the others. */
  readonly id: string;
  readonly page: number;
  readonly text: string;
  readonly certainty: number;
  readonly box: Box;
}
export interface GapSeen {
  readonly page: number;
  readonly box: Box;
  /** Whether a figure may stand there. */
  readonly figure: boolean;
}
/** What a person has to look at before the text is used. */
export interface Marks {
  readonly pages: readonly { readonly page: number; readonly width: number; readonly height: number }[];
  readonly figures: readonly FigureSeen[];
  readonly gaps: readonly GapSeen[];
}
export interface PicturesRead {
  readonly passages: readonly Passage[];
  readonly marks: Marks;
}

const isWord = ({ kind, text }: Part): boolean => kind === 'word' && /\p{L}/u.test(text);
const boxOf = ({ box: [left, top, right, bottom] }: ScannedLine, { from, to }: Part): Box => [Math.max(left, Math.min(from, right)), top, Math.min(right, Math.max(to, left)), bottom];

interface Row {
  readonly text: string;
  readonly certainty: number;
}

/** One row: what stands beside each other is kept apart, as cells whose columns have no names. */
function rowOf(page: number, lines: readonly (readonly [at: number, line: ScannedLine])[], struck: ReadonlySet<string>, into: { readonly figures: FigureSeen[]; readonly gaps: GapSeen[] }): Row {
  const named = lines.some(([, { parts }]) => parts.some(isWord));
  let certainty = 100;
  const cells = lines.map(([at, line]) => {
    const words: string[] = [];
    line.parts.forEach((part, index) => {
      const id = `${page}-${at}-${index}`;
      if (part.kind !== 'unread' && !(part.kind === 'figure' && (!named || struck.has(id)))) {
        words.push(part.text);
        certainty = Math.min(certainty, part.certainty);
        if (part.kind === 'figure') into.figures.push({ id, page, text: part.text, certainty: part.certainty, box: boxOf(line, part) });
        return;
      }
      into.gaps.push({ page, box: boxOf(line, part), figure: part.figure });
      if (words.at(-1) !== GAP) words.push(GAP);
    });
    return words.join(' ');
  });
  return { text: cells.filter((cell, at) => cell !== GAP || cells[at - 1] !== GAP).join('; '), certainty };
}

/** A row is longer than a passage only where a line of writing goes over a whole poster. */
function pieces(text: string): string[] {
  const all: string[] = [];
  for (let rest = text; rest !== '';) {
    const space = rest.length > MAX_PASSAGE ? rest.lastIndexOf(' ', MAX_PASSAGE) : rest.length;
    const end = space > 0 ? space : MAX_PASSAGE;
    all.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  return all;
}

/** `placed`: the document has more than one page. `struck`: figures a person found to be wrong. */
export function textOf(pages: readonly PageScan[], struck: ReadonlySet<string>, placed: boolean): PicturesRead {
  const [figures, gaps]: [FigureSeen[], GapSeen[]] = [[], []];
  const passages = pages.flatMap(({ page, lines }) => {
    const numbered = lines.map((line, at) => [at, line] as const);
    const rows = [...new Set(lines.map(({ row }) => row))].map((row) => rowOf(page, numbered.filter(([, line]) => line.row === row), struck, { figures, gaps }));
    const found: Row[] = [];
    let last: string | undefined;
    for (const { text, certainty } of rows.flatMap((row) => pieces(row.text).map((text) => ({ ...row, text })))) {
      const open = found.at(-1);
      if (text === GAP && last === GAP) continue;
      if (open && open.text.length + 1 + text.length <= TARGET) found[found.length - 1] = { text: `${open.text}\n${text}`, certainty: Math.min(open.certainty, certainty) };
      else found.push({ text, certainty });
      last = text;
    }
    // Nothing but gaps says nothing, and the passages beside it say that there is more.
    return found.filter(({ text }) => /[\p{L}]/u.test(text)).map(({ text, certainty }): Passage => ({ heading: '', text, ...(found.length > 1 || text.includes(GAP) ? { more: true } : {}), ...(placed ? { place: { kind: 'page', number: page } } : {}), certainty }));
  });
  return { passages, marks: { pages: pages.map(({ page, width, height }) => ({ page, width, height })), figures, gaps } };
}

/**
 * Marks what goes on in a page that is a picture, or comes from one: pages go on in each other, and
 * a rule on one of them may have its exception on the next. `scans`: those pages, read or not.
 */
export function goingOn(passages: readonly Passage[], scans: readonly number[]): readonly Passage[] {
  const first = (passage: Passage | undefined): number => passage?.place?.number ?? Infinity;
  const last = (passage: Passage | undefined): number => (passage ? passage.place?.to ?? passage.place?.number ?? 0 : -Infinity);
  const isAlone = passages.length === 1 && scans.length === 1 && passages[0]?.certainty !== undefined;
  if (isAlone) return passages;
  // The nearest passage before such a page, those of it, and the nearest one after it.
  return passages.map((passage, index) => (scans.some((page) => (page >= last(passage) && page <= first(passages[index + 1])) || (page <= first(passage) && page >= last(passages[index - 1]))) ? { ...passage, more: true } : passage));
}
