/**
 * The order in which the boxes of a slide are read. A file lists them as they lie over each other,
 * which says nothing of that. From above to below, and from the side the writing begins on; where
 * boxes stand in rows and in columns at once, nobody can say which value stands under which
 * heading, and that is counted.
 */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
export interface Placed<T> {
  readonly box: Box | undefined;
  /** What it is, or what stands in it when it is a group. */
  readonly holds: T | readonly Placed<T>[];
}
interface Known<T> extends Placed<T> {
  readonly box: Box;
}
interface Cut<T> {
  readonly parts: readonly (readonly Known<T>[])[];
  /** The widest space between two of them. */
  readonly gap: number;
}

const MOST_DEPTH = 40;

export const around = (boxes: readonly Box[]): Box | undefined => (boxes.length === 0 ? undefined : boxes.reduce((a, b) => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) })));

/** Parts with a space between them, along one side. Boxes of a text are a little higher than it: they may touch. */
function cut<T>(all: readonly Known<T>[], from: 'top' | 'left', to: 'bottom' | 'right'): Cut<T> {
  const sorted = [...all].sort((a, b) => a.box[from] - b.box[from]);
  const parts: Known<T>[][] = [];
  let [end, gap, last] = [-Infinity, 0, 0];
  for (const one of sorted) {
    const long = one.box[to] - one.box[from];
    if (parts.length > 0 && one.box[from] < end - 0.2 * Math.min(long, last)) (parts.at(-1) as Known<T>[]).push(one);
    else {
      if (parts.length > 0) gap = Math.max(gap, one.box[from] - end);
      parts.push([one]);
    }
    if (one.box[to] > end) [end, last] = [one.box[to], long];
  }
  return { parts, gap };
}

/** Whether one goes to the end side with every step down, so that both ways of reading are the same. */
function isStair<T>(rows: Cut<T>, columns: Cut<T>): boolean {
  const place = new Map(columns.parts.flatMap((part, index) => part.map((one) => [one, index] as const)));
  let most = -1;
  for (const row of rows.parts) {
    const at = row.map((one) => place.get(one) as number);
    if (at.some((index) => index < most)) return false;
    most = Math.max(most, ...at);
  }
  return true;
}

export class Order<T> {
  doubt = false;

  constructor(private readonly fromRight: boolean, private readonly isOne: (holds: T | readonly Placed<T>[]) => holds is T) {}

  of(all: readonly Placed<T>[], depth = 0): T[] {
    const known = all.filter((one): one is Known<T> => one.box !== undefined);
    // Where a box stands that no part of the file places, is not known.
    if (known.length < all.length || depth > MOST_DEPTH) {
      this.doubt ||= all.length > 1;
      return all.flatMap((one) => this.#within(one, depth));
    }
    if (known.length < 2) return known.flatMap((one) => this.#within(one, depth));
    const [rows, columns] = [cut(known, 'top', 'bottom'), cut(known, 'left', 'right')];
    if (this.fromRight) (columns.parts as (readonly Known<T>[])[]).reverse();
    const [down, across] = [rows.parts.length > 1, columns.parts.length > 1];
    if (!down && !across) {
      this.doubt = true;
      const start = ({ box }: Known<T>): number => (this.fromRight ? -box.right : box.left);
      return [...known].sort((a, b) => a.box.top - b.box.top || start(a) - start(b)).flatMap((one) => this.#within(one, depth));
    }
    if (down && across && !isStair(rows, columns)) this.doubt = true;
    const { parts } = !across || (down && rows.gap > columns.gap) ? rows : columns;
    return parts.flatMap((part) => this.of(part, depth + 1));
  }

  #within({ holds }: Placed<T>, depth: number): T[] {
    return this.isOne(holds) ? [holds] : this.of(holds, depth + 1);
  }
}
