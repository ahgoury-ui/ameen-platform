/**
 * Finds the tables whose cells stand in boxes of drawn lines. There nothing is guessed: which
 * column a text is in and where a row ends is what the lines say. Where they do not say it, the
 * row does not fit, and its cells are told without names.
 */
import { hasFigure } from '../../text/raised.js';
import { NEAR, covers, edgesOf, heightOf, type Edge } from './edges.js';
import type { Row } from './lines.js';
import type { Rule } from './shown.js';
import { join, type Counts, type Table, type TableRow } from './table.js';

export interface Drawn {
  /** The first of its rows on the page, and the one behind its last. */
  readonly from: number;
  readonly to: number;
  readonly table: Table;
}

const MOST_WORK = 20_000_000;

/** A row of the page between the lines beside it. */
interface Boxed {
  readonly row: Row;
  readonly edges: readonly Edge[];
  /** For each box, the texts in it, and whether all their letters are bold. */
  readonly cells: readonly (readonly string[])[];
  readonly bold: readonly boolean[];
}

function boxed(row: Row, uprights: readonly Edge[]): Boxed | undefined {
  const at = heightOf(row);
  const edges = uprights.filter((edge) => covers(edge, at, at));
  if (edges.length < 3) return undefined;
  const cells = edges.slice(1).map((): string[] => []);
  const bold = cells.map(() => true);
  let index = 0;
  for (const piece of row.pieces) {
    while (index < cells.length && (edges[index + 1] as Edge).at < piece.from + 1) index += 1;
    if (index >= cells.length || (edges[index] as Edge).at > piece.from + 1 || (edges[index + 1] as Edge).at < piece.to - 1) return undefined;
    (cells[index] as string[]).push(piece.text);
    bold[index] &&= piece.bold;
  }
  return { row, edges, cells, bold };
}

const outer = ({ edges }: Boxed): readonly [Edge, Edge] => [edges[0] as Edge, edges.at(-1) as Edge];
/** Whether two rows stand between the same outer lines, drawn from one to the other. */
const isOne = (above: Boxed, below: Boxed): boolean => outer(above).every((edge, side) => edge === outer(below)[side] && covers(edge, heightOf(above.row), heightOf(below.row)));

/** What parts two rows: a line over the whole table, one over some of its columns, or none. */
function between(above: Boxed, below: Boxed, levels: readonly Edge[]): 'line' | 'part' | 'none' {
  const [left, right] = outer(above).map(({ at }) => at) as [number, number];
  const lines = levels.filter(({ at, parts }) => at > heightOf(above.row) && at < heightOf(below.row) && parts.some(([from, to]) => Math.min(to, right) - Math.max(from, left) > 10));
  if (lines.length === 0) return 'none';
  return lines.some((line) => covers(line, left + NEAR, right - NEAR)) ? 'line' : 'part';
}

/** The texts between two lines are one row, unless they are figures one below the other. */
function rowsIn(group: readonly Boxed[], counts: Counts): { readonly rows: string[][]; readonly bold: boolean[] }[] {
  const isStart = ({ cells }: Boxed): boolean => cells[0]?.length !== 0 && cells.slice(1).some((cell) => cell.some(hasFigure));
  const figures = (group[0] as Boxed).cells.map((_, column) => group.filter(({ cells }) => cells[column]?.some(hasFigure)).length);
  const isParted = group.length > 1 && (group.filter(isStart).length > 1 || figures.some((count) => count > 1));
  if (isParted) counts.unreadStyles += 1;
  const isBold = (some: readonly Boxed[]): boolean[] => (group[0] as Boxed).cells.map((_, column) => some.every(({ bold }) => bold[column] === true));
  return isParted ? group.map((one) => ({ rows: one.cells.map((cell) => [...cell]), bold: isBold([one]) })) : [{ rows: (group[0] as Boxed).cells.map((_, column) => group.flatMap(({ cells }) => cells[column] ?? [])), bold: isBold(group) }];
}

function tableOf(all: readonly Boxed[], levels: readonly Edge[], fromRight: boolean, counts: Counts): Table | undefined {
  const [first] = all;
  if (!first) return undefined;
  const ways = all.slice(1).map((one, index) => between(all[index] as Boxed, one, levels));
  if (!ways.includes('line')) return undefined;
  const rows: { cells: string[]; readonly bold: boolean[]; readonly fits: boolean }[] = [];
  const isSame = ({ edges }: Boxed): boolean => edges.length === first.edges.length && edges.every((edge, index) => edge === first.edges[index]);
  for (let from = 0; from < all.length;) {
    let to = from + 1;
    while (to < all.length && ways[to - 1] === 'none' && (all[to] as Boxed).edges.length === (all[from] as Boxed).edges.length) to += 1;
    const group = all.slice(from, to);
    const fits = group.every(isSame) && ways[from - 1] !== 'part' && ways[to - 1] !== 'part' && !(from > 0 && ways[from - 1] === 'none');
    for (const { rows: cells, bold } of rowsIn(group, counts)) {
      const texts = cells.map((cell) => cell.reduce((text, part) => join(text, part, counts), ''));
      rows.push({ cells: fromRight ? texts.reverse() : texts, bold: fromRight ? bold.reverse() : bold, fits });
    }
    from = to;
  }
  // A frame around the page makes columns without a text.
  const used = first.cells.map((_, column) => rows.some(({ cells }) => (cells[column] ?? '') !== ''));
  const [begin, end] = [used.indexOf(true), used.lastIndexOf(true) + 1];
  const trimmed = rows.map(({ cells, bold, fits }): TableRow => (fits ? { cells: cells.slice(begin, end), bold: bold.slice(begin, end), fits: cells[begin] !== '' } : { cells, bold, fits }));
  return { kind: 'table', rows: trimmed, size: first.row.size };
}

/** The tables among the rows of a page that lines are drawn around, from above to below. */
export function drawnOf(rows: readonly Row[], rules: readonly Rule[], leansRight: (rows: readonly Row[]) => boolean, counts: Counts): Drawn[] {
  const [uprights, levels] = [edgesOf(rules.filter(({ level }) => !level), NEAR), edgesOf(rules.filter(({ level }) => level), 1.5)];
  if (uprights.length < 3 || levels.length < 2) return [];
  if (rows.length * rules.length > MOST_WORK) {
    counts.unreadStyles += 1;
    return [];
  }
  const all = rows.map((row) => boxed(row, uprights));
  const found: Drawn[] = [];
  for (let from = 0; from < rows.length;) {
    let to = from + 1;
    while (to < rows.length && all[from] && all[to] && isOne(all[to - 1] as Boxed, all[to] as Boxed)) to += 1;
    const some = all.slice(from, to).filter((one) => one !== undefined);
    const table = some.length > 1 ? tableOf(some, levels, leansRight(rows.slice(from, to)), counts) : undefined;
    if (table) found.push({ from, to, table });
    from = to;
  }
  return found;
}
