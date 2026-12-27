/**
 * Looks for a small mark right before a figure that no reader told of (decision 0085). Both readers
 * pass over a pale point before digits without a word, and .63 becomes 63. What the mark is does
 * not matter: a figure with something before it that nobody can name is unread.
 */
import { heightOf, lengthOf, pointAt, shadeAt, type Line } from './lines.js';
import type { Picture } from './picture.js';
import type { Sign } from './signs.js';

/** All in heights of the line: how far to the left is looked, the widest gap between a mark and its figure, how tall and how wide a mark is at most, and how close a sign has to be to be that mark. */
const [LOOKED, GAP, TALL, WIDE, SAME] = [1.2, 0.35, 0.4, 0.45, 0.2];
/** How much of the way from the paper to the ink is ink. A pale point has about a third. */
const PALE = 0.25;
/** The edges of a line belong to its neighbours. */
const [TOP, FOOT] = [0.1, 0.95];

interface Column {
  readonly from: number;
  readonly to: number;
}

/** Where in each column there is ink, from the left end of what is looked at to the figure. */
function columnsOf(picture: Picture, line: Line, start: number, count: number): readonly (Column | undefined)[] {
  const [height, columns]: [number, number[][]] = [heightOf(line), []];
  for (let at = 0; at < count; at += 1) {
    const shades: number[] = [];
    for (let across = line.above + TOP * height; across < line.above + FOOT * height; across += 1) shades.push(shadeAt(picture, ...pointAt(line, start + at, across)));
    columns.push(shades);
  }
  const sorted = columns.flat().sort((a, b) => a - b);
  const [paper, dark, light] = [sorted[sorted.length >> 1] ?? 0, sorted[Math.floor(sorted.length * 0.01)] ?? 0, sorted[Math.floor(sorted.length * 0.99)] ?? 0];
  // White on black is writing as well.
  const [ink, turn] = paper - dark >= light - paper ? [paper - dark, 1] : [light - paper, -1];
  return columns.map((shades) => {
    const inked = shades.flatMap((shade, across) => (turn * (paper - shade) > PALE * ink ? [across] : []));
    return inked.length > 0 ? { from: inked[0] as number, to: inked.at(-1) as number } : undefined;
  });
}

/** Tells of a figure whose first sign was seen at `x`, `y` whether there is such a mark before it. */
export function markFinder(picture: Picture, line: Line, readers: readonly (readonly Sign[])[]): (x: number, y: number) => boolean {
  const height = heightOf(line);
  const alongOf = ({ x, y }: { readonly x: number; readonly y: number }): number => (x - line.x) * line.cos + (y - line.y) * line.sin;
  const named = readers.map((signs) => signs.filter(({ sign }) => sign.trim() !== '').map(alongOf));
  return (x, y) => {
    const along = alongOf({ x, y });
    const start = Math.max(line.from - GAP * height, along - LOOKED * height);
    const columns = columnsOf(picture, line, start, Math.max(1, Math.min(Math.round(along - start + SAME * height), Math.round(lengthOf(line) + height))));
    let at = Math.min(columns.length - 1, Math.round(along - start));
    // To the first sign itself, through it, and over the gap before it.
    while (at >= 0 && !columns[at]) at -= 1;
    while (at >= 0 && columns[at]) at -= 1;
    const edge = at;
    while (at >= 0 && !columns[at]) at -= 1;
    if (at < 0 || edge - at > GAP * height) return false;
    const right = at;
    let [top, foot] = [Infinity, -Infinity];
    for (; at >= 0 && columns[at]; at -= 1) [top, foot] = [Math.min(top, (columns[at] as Column).from), Math.max(foot, (columns[at] as Column).to)];
    if (right - at > WIDE * height || foot - top + 1 > TALL * height) return false;
    const middle = start + (at + 1 + right) / 2;
    return !named.every((signs) => signs.some((sign) => sign < along - 1 && Math.abs(sign - middle) <= SAME * height));
  };
}
