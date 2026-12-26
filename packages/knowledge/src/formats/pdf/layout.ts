/** Makes of the rows of a page what they are: columns of a text one after the other, or a table. */
import { BULLET, NUMBERED, type Piece, type Row } from './lines.js';
import { leaning } from './logical.js';
import type { Counts } from './levels.js';
import type { Rule } from './shown.js';
import { edgesOf, type Edge } from './edges.js';
import { drawnOf } from './drawn.js';
import { fitted, isNear, overlaps, tablesOf, widen, type Band, type Span, type Table } from './table.js';

/** A line of a text, with the edges of the column it stands in. */
export interface Line extends Piece {
  readonly kind: 'line';
  readonly left: number;
  readonly right: number;
  /** Another part of the page begins with it. */
  readonly apart: boolean;
  /** It stands at the head or foot of the pages. */
  readonly frame?: boolean;
  /** A name and what it stands for, with room between them. */
  readonly pair?: boolean;
  /** Of how many texts with gaps between them it is made. */
  readonly pieces?: number;
  /** It may be a name of columns: no heading, however it looks. */
  readonly names?: boolean;
}
export type Part = Line | Table;

/** Letters in one line of a column of text, at least: cells of a table are shorter. */
const TEXT = 28;
const MOST_WORK = 20_000_000;

const leansRight = (rows: readonly Row[]): boolean => leaning(rows.flatMap(({ pieces }) => pieces.map(({ text }) => text)).join('')) > 0;

function bandsOf(rows: readonly Row[]): Band[] {
  const fromRight = leansRight(rows);
  const bands: Band[] = [];
  for (const [index, row] of rows.entries()) {
    const [last, above] = [bands.at(-1), rows[index - 1]];
    const wide = above ? row.down - above.down : 0;
    // Too near to stand below the row above it: the lines of two columns that are not level.
    const [one, other] = [row.pieces[0] as Piece, above?.pieces[0]];
    if (last && last.columns.length === 1 && above && other && row.pieces.length === 1 && wide < 0.95 * row.size && !overlaps(one, other)) {
      last.rows.pop();
      if (last.rows.length === 0) bands.pop();
      bands.push({ rows: [above, row], columns: [one, other].map(({ from, to }) => ({ from, to })).sort((a, b) => a.from - b.from) });
      continue;
    }
    const columns = last && last.columns.length > 1 ? fitted(last.columns, row, fromRight) : undefined;
    // A row over several columns, or far below, is not of those above it.
    if (last && columns && !(columns.length > last.columns.length && row.pieces.length === 1) && wide < 4 * row.size) {
      last.rows.push(row);
      last.columns = columns;
    } else if (last && last.columns.length === 1 && row.pieces.length === 1) {
      last.rows.push(row);
      last.columns = [widen(last.columns[0] as Span, row.pieces[0] as Piece)];
    } else bands.push({ rows: [row], columns: row.pieces.map(({ from, to }) => ({ from, to })) });
  }
  for (const [index, band] of bands.entries()) pullUp(bands[index - 1], band, fromRight);
  return bands.filter((band) => band.rows.length > 0);
}

/** A column may begin above the one beside it: its first lines were taken for a text over both. */
function pullUp(above: Band | undefined, band: Band, fromRight: boolean): void {
  if (!above || above.columns.length > 1 || band.columns.length < 2 || !isText(band)) return;
  for (let row = above.rows.at(-1); row; row = above.rows.at(-1)) {
    const [next, columns] = [band.rows[0] as Row, fitted(band.columns, row, fromRight)];
    if (columns?.length !== band.columns.length || next.down - row.down > 1.5 * row.size || Math.abs(row.size - next.size) > 0.1 * row.size) return;
    band.rows.unshift(row);
    band.columns = columns;
    above.rows.pop();
  }
}

function linesOf(rows: readonly Row[], column: Span): Line[] {
  return rows.flatMap(({ pieces }, index) => pieces.map((piece): Line => ({ ...piece, kind: 'line', left: column.from, right: column.to, apart: index === 0 })));
}

/** Whether two or more texts stand side by side, each to be read to its end. */
function isText({ rows, columns }: Band): boolean {
  if (columns.length > 4 || rows.length < 3) return false;
  return columns.every((column) => {
    const lengths = rows.flatMap(({ pieces }) => pieces.filter((piece) => overlaps(column, piece)).map(({ text }) => text.length)).sort((a, b) => a - b);
    return (lengths[lengths.length >> 1] ?? 0) >= TEXT;
  });
}

const isList = ({ rows }: Band): boolean => rows.every(({ pieces }) => pieces.every(({ text }) => BULLET.test(text) || NUMBERED.test(text)));

/** Whether a text alone right above a table looks like the texts in it: a label with nothing beside it, and no heading. */
const isLike = (above: Row | undefined, { rows }: Band): boolean => above?.pieces.length === 1 && above.pieces[0]?.bold === false && above.size <= 1.1 * (rows[0] as Row).size && isNear(above, rows);

/** Whether a row stands as near above a table as its rows to each other, and not where their names begin: it may be the upper of two rows of names. */
function isOver(above: Row | undefined, { rows, columns }: Band, fromRight: boolean): boolean {
  const [first, side] = [rows[0] as Row, columns.at(fromRight ? -1 : 0) as Span];
  if (!above || Math.abs(above.size - first.size) > 0.15 * first.size) return false;
  return isNear(above, rows) && (above.pieces.length > 1 || !overlaps(side, above.pieces[0] as Piece));
}

/** What rows are that no lines are drawn around. */
function looseOf(rows: readonly Row[], levels: readonly Rule[], lines: readonly Edge[], counts: Counts): Part[] {
  const parts: Part[] = [];
  let above: Row | undefined;
  let next: Row | undefined;
  for (const band of bandsOf(rows)) {
    [above, next] = [next, band.rows.at(-1)];
    const width = band.columns.reduce(widen);
    if (band.columns.length === 1) {
      parts.push(...linesOf(band.rows, width));
      continue;
    }
    const fromRight = leansRight(band.rows);
    const [first, last] = [band.rows[0] as Row, band.rows.at(-1) as Row];
    const ruled = levels.filter(({ at, from, to }) => at > first.down - 3 * first.size && at < last.down + 3 * last.size && to - from > 0.5 * (width.to - width.from)).length;
    if ((isText(band) && ruled < 3) || isList(band)) {
      // Lines between texts that stand side by side: they may be cells of a table.
      if (ruled > 0) counts.unreadStyles += 1;
      const columns = fromRight ? [...band.columns].reverse() : band.columns;
      for (const column of columns) parts.push(...linesOf(band.rows.flatMap((row) => ((pieces) => (pieces.length === 0 ? [] : [{ ...row, pieces }]))(row.pieces.filter((piece) => overlaps(column, piece)))), column));
      continue;
    }
    // One row of pieces is a line with wide gaps in it: a name and what it stands for.
    if (band.rows.length === 1) parts.push(...oneLine(first, width, fromRight));
    else {
      const [unnamed, last] = [isOver(above, band, fromRight), parts.at(-1)];
      if ((unnamed || isLike(above, band)) && last?.kind === 'line') parts[parts.length - 1] = { ...last, names: true };
      for (const [index, piece] of tablesOf(band, fromRight, lines, counts).entries()) parts.push(...('table' in piece ? [index === 0 && unnamed ? { ...piece.table, unnamed } : piece.table] : linesOf([piece.alone], width).map((line) => ({ ...line, names: piece.names }))));
    }
  }
  return parts;
}

export function partsOf(rows: readonly Row[], rules: readonly Rule[], counts: Counts): Part[] {
  const parts: Part[] = [];
  let levels = rules.filter(({ level }) => level);
  if (levels.length * rows.length > MOST_WORK) {
    levels = [];
    counts.unreadStyles += 1;
  }
  const lines = edgesOf(levels, 1.5);
  let at = 0;
  for (const { from, to, table } of drawnOf(rows, rules, leansRight, counts)) {
    parts.push(...looseOf(rows.slice(at, from), levels, lines, counts), table);
    at = to;
  }
  return [...parts, ...looseOf(rows.slice(at), levels, lines, counts)];
}

function oneLine({ pieces }: Row, width: Span, fromRight: boolean): Line[] {
  const [first] = pieces;
  if (!first) return [];
  // Which of its columns are empty, a row by itself does not say.
  const text = pieces.length > 2 ? (fromRight ? [...pieces].reverse() : pieces).map((piece) => piece.text).join(' … ') : (fromRight ? [...pieces].reverse() : pieces).map((piece) => piece.text).reduce((before, piece) => `${before}${/\p{Nd}$/u.test(before.slice(-1)) && /^\p{Nd}/u.test(piece) ? ';' : ''} ${piece}`);
  return [{ ...first, text, from: width.from, to: width.to, bold: pieces.every(({ bold }) => bold), kind: 'line', left: width.from, right: width.to, apart: true, pair: pieces.length > 1, ...(pieces.length > 1 ? { pieces: pieces.length } : {}) }];
}
