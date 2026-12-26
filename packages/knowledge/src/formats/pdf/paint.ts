/** Keeps in mind what was painted where on a page, coarsely: on which ground a letter stands, and whether something was painted over it. */

/** `?`: a picture, a pattern or a form nobody can tell the inside of. */
export type Colour = string;
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
interface Paint {
  readonly colour: Colour;
  /** Whether nothing can be seen through it. */
  readonly closed: boolean;
}

const MOST_CELLS = 512;
/** Of cells written on one page. */
const MOST_WORK = 60_000_000;
/** Lower or narrower than this it is a line. A line through a word does not hide it. */
const LINE = 3;

export class Ground {
  readonly #cell: number;
  readonly #columns: number;
  readonly #rows: number;
  readonly #cells: Uint32Array;
  readonly #paints: Paint[] = [{ colour: 'FFFFFF', closed: true }];
  #work = 0;

  constructor(width: number, height: number) {
    this.#cell = Math.max(2, Math.max(width, height) / MOST_CELLS);
    this.#columns = Math.max(1, Math.ceil(width / this.#cell));
    this.#rows = Math.max(1, Math.ceil(height / this.#cell));
    this.#cells = new Uint32Array(this.#columns * this.#rows);
  }

  paint({ left, top, right, bottom }: Box, paint: Paint): void {
    if (!(right - left >= LINE && bottom - top >= LINE)) return;
    const [from, to] = [Math.max(0, Math.round(left / this.#cell)), Math.min(this.#columns, Math.round(right / this.#cell))];
    const [first, last] = [Math.max(0, Math.round(top / this.#cell)), Math.min(this.#rows, Math.round(bottom / this.#cell))];
    if (to <= from || last <= first) return;
    this.#work += (to - from) * (last - first);
    // A page of a million fields one over the other: from here on every ground is one nobody can tell.
    if (this.#work > MOST_WORK) return;
    this.#paints.push(paint);
    for (let row = first; row < last; row += 1) this.#cells.fill(this.#paints.length - 1, row * this.#columns + from, row * this.#columns + to);
  }

  /** The number of what was painted last at a place. */
  at(x: number, y: number): number {
    const [column, row] = [Math.min(this.#columns - 1, Math.max(0, Math.floor(x / this.#cell))), Math.min(this.#rows - 1, Math.max(0, Math.floor(y / this.#cell)))];
    return this.#cells[row * this.#columns + column] as number;
  }

  colour(paint: number): Colour {
    return this.#work > MOST_WORK ? '?' : (this.#paints[paint] as Paint).colour;
  }

  /** What became of a letter that was written on `paint`, now that the page is done. */
  later(x: number, y: number, paint: number): 'seen' | 'hidden' | 'doubt' {
    if (this.#work > MOST_WORK) return 'doubt';
    const last = this.at(x, y);
    return last === paint ? 'seen' : this.#paints[last]?.closed ? 'hidden' : 'doubt';
  }
}

export type Matrix = readonly [number, number, number, number, number, number];
/** First `b`, then `a`. */
export const times = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
export const at = (m: Matrix, x: number, y: number): readonly [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** The upright box around a box that a matrix turned. */
export function around(m: Matrix, [x0, y0, x1, y1]: readonly [number, number, number, number]): Box {
  const points = [at(m, x0, y0), at(m, x1, y0), at(m, x0, y1), at(m, x1, y1)];
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}
export const common = (a: Box, b: Box): Box => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
export const isUpright = (m: Matrix): boolean => (Math.abs(m[1]) < 1e-3 && Math.abs(m[2]) < 1e-3) || (Math.abs(m[0]) < 1e-3 && Math.abs(m[3]) < 1e-3);
