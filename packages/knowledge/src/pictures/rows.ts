/**
 * Which lines of a page stand beside each other. Whoever finds the lines finds a name and its price
 * as two of them. They are put together only where nothing speaks against it: a page that is
 * photographed at an angle has the price of the next row at the same height. Nothing else is made of
 * the layout, no columns and no names of columns (decision 0085).
 */
import { heightOf, lengthOf, pointAt, type Line } from './lines.js';

export interface Placed {
  readonly place: Line;
  readonly rightToLeft: boolean;
}
interface Spot {
  readonly at: number;
  readonly from: number;
  readonly to: number;
  readonly down: number;
  readonly height: number;
  readonly rightToLeft: boolean;
}

/** In heights of the lower one: up to where two lines are at one height, and from where on they are certainly not. */
const [SAME, OTHER] = [0.3, 0.75];

/** How far the page is turned: the middle one of its long lines. */
function tiltOf(lines: readonly Line[]): number {
  const long = lines.filter((line) => lengthOf(line) > 5 * heightOf(line)).map(({ sin }) => Math.asin(sin)).sort((a, b) => a - b);
  return long[long.length >> 1] ?? 0;
}

const apart = (a: Spot, b: Spot): number => Math.abs(a.down - b.down) / Math.min(a.height, b.height);
const areBeside = (a: Spot, b: Spot): boolean => a.to <= b.from || b.to <= a.from;

/** The rows from the top down, each with the numbers of its lines in the order they are read. */
export function rowsOf(lines: readonly Placed[]): readonly (readonly number[])[] {
  const tilt = tiltOf(lines.map(({ place }) => place));
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  const spots = lines.map(({ place, rightToLeft }, at): Spot => {
    const ends = [pointAt(place, place.from), pointAt(place, place.to)].map(([x, y]) => x * cos + y * sin);
    const [x, y] = pointAt(place, (place.from + place.to) / 2, (place.above + place.below) / 2);
    return { at, from: Math.min(...ends), to: Math.max(...ends), down: y * cos - x * sin, height: heightOf(place), rightToLeft };
  }).sort((a, b) => a.down - b.down);
  const rows: Spot[][] = [];
  const taken = new Set<Spot>();
  for (const spot of spots) {
    if (taken.has(spot)) continue;
    const near = spots.filter((other) => other === spot || apart(spot, other) < OTHER);
    const row = near.filter((other) => !taken.has(other) && apart(spot, other) < SAME);
    // Every two of them beside each other and at one height, and nobody else who could be meant.
    const isSure = row.every((one) => row.every((other) => one === other || (areBeside(one, other) && apart(one, other) < SAME)) && !spots.some((other) => !row.includes(other) && areBeside(one, other) && apart(one, other) < OTHER));
    const sure = isSure ? row : [spot];
    for (const one of sure) taken.add(one);
    rows.push(sure);
  }
  return rows.map((row) => {
    const backwards = row.some(({ rightToLeft }) => rightToLeft);
    return [...row].sort((a, b) => (backwards ? b.from - a.from : a.from - b.from)).map(({ at }) => at);
  });
}
