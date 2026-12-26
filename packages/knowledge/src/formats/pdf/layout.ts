/** Makes of the rows of a page what they are: columns of a text one after the other, or a table. */
import { BULLET, NUMBERED, type Piece, type Row } from './lines.js';
import { leaning } from './logical.js';
import type { Rule } from './shown.js';

/** A line of a text, with the edges of the column it stands in. */
export interface Line extends Piece {
  readonly kind: 'line';
  readonly left: number;
  readonly right: number;
  /** Another part of the page begins with it. */
  readonly apart: boolean;
}
export interface Table {
  readonly kind: 'table';
  readonly rows: readonly { readonly cells: readonly string[]; readonly bold: boolean }[];
  /** Where its columns are, to know it again on the next page. */
  readonly columns: readonly Span[];
}
export type Part = Line | Table;
interface Span {
  readonly from: number;
  readonly to: number;
}
interface Band {
  readonly rows: Row[];
  columns: Span[];
}

/** Letters in one line of a column of text, at least: cells of a table are shorter. */
const TEXT = 28;
const MOST_COLUMNS = 200;
const overlaps = (a: Span, b: Span): boolean => a.from < b.to && b.from < a.to;
const widen = (a: Span, b: Span): Span => ({ from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) });

/** Puts a row to the columns above it. `undefined`: one of its pieces goes over two of them. */
function fitted(columns: readonly Span[], { pieces }: Row): Span[] | undefined {
  // As many pieces as there are columns: each is of its own, also where a short name stands in the middle and nothing below it is under it.
  if (pieces.length === columns.length) {
    const each = columns.map((column, index) => widen(column, pieces[index] as Piece));
    if (!each.some((column, index) => index > 0 && overlaps(column, each[index - 1] as Span))) return each;
  }
  const next = [...columns];
  for (const piece of pieces) {
    const over = next.flatMap((column, index) => (overlaps(column, piece) ? [index] : []));
    if (over.length > 1) return undefined;
    const [index] = over;
    if (index === undefined) next.push({ from: piece.from, to: piece.to });
    else next[index] = widen(next[index] as Span, piece);
  }
  next.sort((a, b) => a.from - b.from);
  return next.some((column, index) => index > 0 && overlaps(column, next[index - 1] as Span)) || next.length > MOST_COLUMNS ? undefined : next;
}

function bandsOf(rows: readonly Row[]): Band[] {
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
    const columns = last && last.columns.length > 1 ? fitted(last.columns, row) : undefined;
    // A row over several columns, or far below, is not of the table above it.
    if (last && columns && !(columns.length > last.columns.length && row.pieces.length === 1) && wide < 4 * row.size) {
      last.rows.push(row);
      last.columns = columns;
    } else if (last && last.columns.length === 1 && row.pieces.length === 1) {
      last.rows.push(row);
      last.columns = [widen(last.columns[0] as Span, row.pieces[0] as Piece)];
    }
    else bands.push({ rows: [row], columns: row.pieces.map(({ from, to }) => ({ from, to })) });
  }
  for (const [index, band] of bands.entries()) pullUp(bands[index - 1], band);
  return bands.filter((band) => band.rows.length > 0);
}

/** A column may begin above the one beside it: its first lines were taken for a text over both. */
function pullUp(above: Band | undefined, band: Band): void {
  if (!above || above.columns.length > 1 || band.columns.length < 2 || !isText(band)) return;
  for (let row = above.rows.at(-1); row; row = above.rows.at(-1)) {
    const [next, columns] = [band.rows[0] as Row, fitted(band.columns, row)];
    if (columns?.length !== band.columns.length || next.down - row.down > 1.5 * row.size || Math.abs(row.size - next.size) > 0.1 * row.size) return;
    band.rows.unshift(row);
    band.columns = columns;
    above.rows.pop();
  }
}

const pitchOf = (rows: readonly Row[]): number => rows.slice(1).map((row, index) => row.down - (rows[index] as Row).down).sort((a, b) => a - b)[(rows.length - 1) >> 1] ?? 0;

/** What stands below a table in its first column only, a little further away, is a text again. */
function tailOf(band: Band, ruled: readonly Rule[]): Row[] {
  const { rows } = band;
  let end = rows.length;
  while (end > 1 && (rows[end - 1] as Row).pieces.length === 1) end -= 1;
  const [last, next] = [rows[end - 1], rows[end]];
  if (!last || !next) return [];
  const far = next.down - last.down > 1.4 * Math.max(pitchOf(rows.slice(0, end)), last.size) || ruled.some(({ at }) => at > last.down && at < next.down - 0.3 * next.size);
  return far && !ruled.some(({ at }) => at > next.down) ? rows.splice(end) : [];
}

/** Rows that are one row of the table: those between two lines of it, or those that go on in cells whose first is empty. */
function tableOf(band: Band, ruled: readonly Rule[], fromRight: boolean): Table {
  const columns = fromRight ? [...band.columns].reverse() : band.columns;
  const rows: { cells: string[]; bold: boolean; down: number }[] = [];
  const lines = ruled.map(({ at }) => at).sort((a, b) => a - b);
  // Lines stand between its rows only if there are about as many of them.
  const parted = lines.filter((at) => at > (band.rows[0] as Row).down && at < (band.rows.at(-1) as Row).down).length >= 2;
  for (const row of band.rows) {
    const cells = columns.map((column) => row.pieces.filter((piece) => overlaps(column, piece)).map(({ text }) => text).join(' '));
    const last = rows.at(-1);
    const bold = row.pieces.every((piece) => piece.bold);
    const goesOn = last && (parted ? !lines.some((at) => at > last.down - 0.2 * row.size && at < row.down) : cells[0] === '' && row.down - last.down <= 1.5 * row.size && row.pieces.length < columns.length);
    if (last && goesOn) {
      last.cells = last.cells.map((cell, index) => `${cell} ${cells[index] as string}`.trim());
      last.down = row.down;
      last.bold &&= bold;
    } else rows.push({ cells, bold, down: row.down });
  }
  return { kind: 'table', rows, columns: band.columns };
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

export function partsOf(rows: readonly Row[], rules: readonly Rule[]): Part[] {
  const parts: Part[] = [];
  const level = rules.filter((rule) => rule.level);
  for (const band of bandsOf(rows)) {
    const width = band.columns.reduce(widen);
    if (band.columns.length === 1) {
      parts.push(...linesOf(band.rows, width));
      continue;
    }
    const fromRight = leaning(band.rows.flatMap(({ pieces }) => pieces.map(({ text }) => text)).join('')) > 0;
    const first = (band.rows[0] as Row).down - 3 * (band.rows[0] as Row).size;
    const ruled = level.filter(({ at, from, to }) => at > first && at < (band.rows.at(-1) as Row).down + 3 * (band.rows.at(-1) as Row).size && to - from > 0.5 * (width.to - width.from));
    if ((isText(band) && ruled.length < 3) || isList(band)) {
      const columns = fromRight ? [...band.columns].reverse() : band.columns;
      for (const column of columns) parts.push(...linesOf(band.rows.flatMap((row) => ((pieces) => (pieces.length === 0 ? [] : [{ ...row, pieces }]))(row.pieces.filter((piece) => overlaps(column, piece)))), column));
      continue;
    }
    const tail = tailOf(band, ruled);
    // One row of pieces is a line with wide gaps in it: a name and what it stands for.
    if (band.rows.length === 1) parts.push(...oneLine(band.rows[0] as Row, width, fromRight));
    else parts.push(tableOf(band, ruled, fromRight));
    parts.push(...linesOf(tail, width));
  }
  return parts;
}

function oneLine({ pieces }: Row, width: Span, fromRight: boolean): Line[] {
  const [first] = pieces;
  if (!first) return [];
  const text = (fromRight ? [...pieces].reverse() : pieces).map((piece) => piece.text).join(' ');
  return [{ ...first, text, from: width.from, to: width.to, bold: pieces.every(({ bold }) => bold), kind: 'line', left: width.from, right: width.to, apart: true }];
}
