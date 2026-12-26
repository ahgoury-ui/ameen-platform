/** Writes the rows of a table, each with the names of its columns. Every format has its tables written here, so that one reads like another. */
import type { Collector } from './blocks.js';

export interface Row {
  readonly cells: string[];
  /** Whether every cell so far is a heading. */
  names: boolean;
}

export const hasDigits = (cells: readonly string[]): boolean => cells.some((cell) => /\p{N}/u.test(cell));

/** The first row names the columns when the page marks it so, or when it holds no figure and those below do. */
function namesIn(rows: readonly Row[]): readonly string[] | undefined {
  const [first, ...rest] = rows;
  if (!first || rest.length === 0 || first.cells.length < 2) return undefined;
  return first.names || (!hasDigits(first.cells) && first.cells.every((cell) => cell.trim() !== '') && rest.every(({ cells }) => hasDigits(cells))) ? first.cells : undefined;
}

export function writeTable(into: Collector, rows: readonly Row[]): void {
  const names = namesIn(rows);
  let under = '';
  if (rows.length > 0) into.apart();
  for (const { cells } of names && rows.length > 1 ? rows.slice(1) : rows) {
    const said = cells.filter((cell) => cell.trim() !== '');
    // One cell over all columns heads the rows below it.
    if (names && said.length === 1 && cells.length === 1) under = said[0] as string;
    into.row(cells, cells.length === names?.length ? names : [], names && cells.length > 1 ? under : '');
  }
  into.apart();
}
