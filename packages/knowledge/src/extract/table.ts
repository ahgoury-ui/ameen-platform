/**
 * Writes the rows of a table, each with the names of its columns. Every format has its tables
 * written here, so that one reads like another. Where the names no longer hold for certain, the
 * rows are said as they stand, without names, and an approver is told.
 */
import type { Collector } from './blocks.js';
import { NAMING, Values, canHead, filled, hasDigits, headsOf, isBlank, isWhole, kindOf, startOf, type Row } from './heads.js';

export { hasDigits, type Row };

export interface Told {
  /** Is told the number of each row before it is written, for a table that goes over several pages. */
  readonly at?: (row: number) => void;
  /** Nothing but the places of its cells says that it is a table, as on a page of a PDF: then any row that is not whole ends the names, and a table without names is always told of. */
  readonly strict?: boolean;
  /** The tables beside it have names, so that one without them is told of. */
  readonly wanted?: boolean;
  /** Two tables may stand side by side in it: then a row with an empty cell may be of another one at either side. */
  readonly beside?: boolean;
  /** Its format cannot mark a row as names. */
  readonly unmarked?: boolean;
}

/** What each column is called, with the name above that goes over it. */
function namesOf(heads: readonly Row[]): string[] {
  const wide = Math.max(...heads.map(({ cells }) => cells.length));
  return Array.from({ length: wide }, (_, column) => [...new Set(heads.map(({ cells }) => (cells[column] ?? '').trim()))].filter((name) => name !== '').join(' '));
}

interface Fields {
  readonly values: readonly string[];
  readonly names: readonly string[];
}

/** Each cell in its place, without a name. What goes over several columns is said for each of them. Where the places are not certain, none is said. */
const bare = (row: Row): Fields => ({ values: row.loose ? [row.cells.filter((cell) => !isBlank(cell)).join(' … ')] : row.cells, names: [] });

/**
 * The first row of a table without names, where it stands to reason that it says what the columns
 * are: words over amounts, percentages or nothing in every column, and nothing below that is another table.
 * Nothing marks it, so it is no name of a figure, but it is said again before the rows.
 */
function lineOver(rows: readonly Row[], { strict = false, unmarked }: Told): readonly string[] | undefined {
  const [first, ...below] = rows;
  if (!NAMING.byLooks || strict || !first || first.cells.length < 2 || below.length === 0) return undefined;
  const isPlain = (row: Row): boolean => !isWhole(row) && row.fits !== false && row.cells.length === first.cells.length && row.cells.every((_, column) => startOf(row, column) === column);
  if (hasDigits(first.cells) || first.cells.some(isBlank) || !canHead(first.cells) || !isPlain(first)) return undefined;
  const values = new Values(unmarked);
  if (!below.every((row) => isPlain(row) && !isBlank(row.cells[0]) && filled(row).length > 1 && !values.ends(row))) return undefined;
  const isFigure = (column: number): boolean => ['', 'amount', 'percentage'].includes(kindOf(below.find(({ cells }) => kindOf(cells[column]) !== '')?.cells[column]));
  return first.cells.every((_, column) => column === 0 || isFigure(column)) ? first.cells : undefined;
}

/** The cells of a row by the names they stand under. `undefined`: they do not stand under them. */
function fieldsOf(row: Row, head: Row, names: readonly string[]): Fields | undefined {
  const { cells } = row;
  if (cells.length !== names.length) return undefined;
  if (row.from === undefined && head.from === undefined) return { values: cells, names };
  const [own, over] = [cells, head.cells].map((all, which) => all.map((_, column) => startOf(which === 0 ? row : head, column)));
  const starts = (of: readonly number[] = []): number[] => of.filter((start, column) => start === column);
  const isLine = (of: readonly number[] = [], column: number): boolean => column === of.length || of[column] === column;
  // Each cell stands under whole names, or within one.
  const [mine, theirs] = [starts(own), starts(over)];
  const endOf = (all: readonly number[], index: number): number => all[index + 1] ?? cells.length;
  const crossed = mine.some((start, index) => {
    const end = endOf(mine, index);
    return !(isLine(over, start) && isLine(over, end)) && !theirs.some((from, at) => from <= start && endOf(theirs, at) >= end);
  });
  // Borders that are not quite in line: as many cells as names are still one under the other.
  if (crossed) return mine.length === theirs.length ? { values: mine.map((column) => cells[column] as string), names: theirs.map((column) => names[column] as string) } : undefined;
  // Cells that share one name are said apart, one cell under several names with each.
  const said = cells.flatMap((_, column) => (own?.[column] === column || (names[column] !== names[column - 1] && names[column] !== '') ? [column] : []));
  return { values: said.map((column) => cells[column] as string), names: said.map((column) => names[column] as string) };
}

class Written {
  #names: readonly string[] | undefined;
  /** The rows of those names, and which of them no value was told with. */
  #heads: readonly Row[] = [];
  #untold = new Set<string>();
  #head: Row | undefined;
  /** A row of one cell came since the names: the rows below it may be of something else, unless they fill all columns. */
  #parted = false;
  #under = '';
  #values = new Values();
  #doubt = false;

  constructor(private readonly into: Collector, private readonly rows: readonly Row[], private readonly told: Told) {}

  /** Takes the names that begin at a row, and says how many rows they are. */
  #begin(at: number): number {
    this.#tellNames();
    if (this.#parted) this.into.parted();
    const heads = headsOf(this.rows, at);
    this.#doubt ||= heads.doubt;
    this.#names = heads.rows > 0 ? namesOf(this.rows.slice(at, at + heads.rows)) : undefined;
    this.#head = this.rows[at + heads.rows - 1];
    this.#heads = this.rows.slice(at, at + heads.rows);
    this.#untold = new Set(this.#names?.filter((name) => name !== ''));
    // An empty place between two names may part two tables side by side as well.
    const last = this.#names?.findLastIndex((name) => name !== '') ?? 0;
    const isBeside = this.told.beside === true || this.#names?.some((name, column) => name === '' && column > 0 && column < last) === true;
    [this.#parted, this.#under, this.#values] = [isBeside, '', new Values(this.told.unmarked)];
    return heads.rows;
  }

  /** Names no value was told with are said as they stand. The others were said, and are not said again: they would seem to name what follows. */
  #tellNames(): void {
    if (this.#untold.size === 0) return;
    const all = new Set(this.#names?.filter((name) => name !== ''));
    if (this.#untold.size === all.size) for (const row of this.#heads) this.into.row(bare(row).values);
    else for (const name of this.#untold) this.into.row([name]);
    this.#untold.clear();
  }

  /** The names are not said any more. */
  #end(): void {
    this.#tellNames();
    if (this.#parted) this.into.parted();
    [this.#names, this.#under, this.#doubt] = [undefined, '', true];
  }

  #fieldsOf(row: Row, names: readonly string[]): Fields | undefined {
    const [columns, { strict = false }] = [filled(row), this.told];
    if (columns.length < 2 && (strict || names.filter((name) => name !== '').length > 1)) {
      if (strict) return undefined;
      [this.#parted, this.#under] = [true, ''];
    } else if (this.#parted && names.some((name, column) => name !== '' && isBlank(row.cells[column]))) return undefined;
    if (row.fits === false || this.#values.ends(row)) return undefined;
    return fieldsOf(row, this.#head as Row, names);
  }

  #row(row: Row): void {
    if (isWhole(row)) {
      const [cell = ''] = row.cells;
      if (this.#names && this.told.strict) this.#end();
      this.#parted = true;
      // One cell over all columns heads the rows below it.
      if (this.#names && !isBlank(cell)) this.#under = cell;
      this.into.row([cell]);
      if (!this.#names) this.into.parted();
      return;
    }
    const fields = this.#names && this.#fieldsOf(row, this.#names);
    if (this.#names && !fields) this.#end();
    const { values, names } = fields ?? bare(row);
    for (const [at, value] of (fields?.values ?? []).entries()) if (!isBlank(value)) this.#untold.delete(fields?.names[at] ?? '');
    this.into.row(values, names, this.#under);
    if (!this.#names && filled(row).length === 1) this.into.parted();
  }

  /** Says whether it has names. Gives each row it has worked at, so that others may have a turn. */
  *write(): Generator<Row, boolean> {
    const { rows, told: { at, strict = false, wanted = strict } } = this;
    let next = this.#begin(0);
    const named = next > 0;
    const over = named || this.#doubt ? undefined : lineOver(rows, this.told);
    for (; next < rows.length; next += 1) {
      const [row, before] = [rows[next] as Row, rows[next - 1]];
      // Where the file marks names once more, they hold from there on.
      if (row.names && before && !before.names && !isWhole(row)) {
        // A row above that may be the upper part of these names: how far each of its cells goes, nobody can say.
        const isUpper = filled(before).some((column) => column > 0) && (!hasDigits(before.cells) || canHead(before.cells));
        const count = isUpper ? 0 : this.#begin(next);
        if (isUpper) this.#end();
        this.#doubt ||= count === 0;
        next += count;
      }
      at?.(next);
      this.#row(rows[next] as Row);
      if (next === 0 && over) this.into.over(over);
      yield rows[next] as Row;
    }
    // A column in which nothing stands needs no name.
    if (this.#untold.size === new Set(this.#names?.filter((name) => name !== '')).size) this.#tellNames();
    // In two columns it may be a name and what it stands for, `Late payment | 50`, unless words stand over the figures: they may say the currency.
    const isWide = rows.some((row) => filled(row).length > (wanted || !hasDigits(rows[0]?.cells ?? []) ? 1 : 2));
    if (this.#doubt || (!named && rows.length > 1 && isWide && rows.some(({ cells }) => hasDigits(cells)))) this.into.unreadStyles += 1;
    return named;
  }
}

/** A row of a table that is written as lines of text. */
export interface Line {
  readonly cells: readonly string[];
  names: boolean;
}

/** Writes such a table. A row that is shorter than its names has the rest empty. */
export async function writeLines(into: Collector, lines: readonly Line[]): Promise<void> {
  const wide = (lines.find(({ names }) => names) ?? lines[0])?.cells.length ?? 0;
  const rows = lines.map(({ cells, names }): Row => {
    let end = cells.length;
    while (end > wide && isBlank(cells[end - 1])) end -= 1;
    return { cells: [...cells.slice(0, end), ...Array.from({ length: Math.max(0, wide - end) }, () => '')], names };
  });
  for (const { cells } of stepsOf(into, rows, { unmarked: true })) if (into.pace.due(cells.reduce((sum, cell) => sum + cell.length + 8, 0))) await into.pace.rest();
}

export function writeTable(into: Collector, all: readonly Row[], told: Told = {}): boolean {
  const steps = stepsOf(into, all, told);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

function* stepsOf(into: Collector, all: readonly Row[], told: Told = {}): Generator<Row, boolean> {
  // What stands over the whole table before its names is said of it as a sentence is.
  const begins = all.findIndex((row) => !isWhole(row));
  const titles = begins < all.length - 1 ? Math.max(0, begins) : 0;
  for (const [index, { cells }] of all.slice(0, titles).entries()) {
    told.at?.(index);
    into.add(cells[0] ?? '');
  }
  const wide = all.reduce((most, { cells }) => Math.max(most, cells.length), 0);
  // A row that ends after its first cell has the others empty. It is no cell over all columns, and heads nothing.
  const full = (row: Row): Row => (row.cells.length === 1 && wide > 1 && row.whole !== true ? { ...row, cells: [...row.cells, ...Array.from({ length: wide - 1 }, () => '')], ...(row.from ? { from: Array.from({ length: wide }, (_, column) => column) } : {}) } : row);
  const [rows, { at }] = [all.slice(titles).map(full), told];
  if (rows.length > 0) into.apart();
  const named = yield* new Written(into, rows, { ...told, ...(at ? { at: (row) => at(titles + row) } : {}) }).write();
  into.apart();
  return named;
}
