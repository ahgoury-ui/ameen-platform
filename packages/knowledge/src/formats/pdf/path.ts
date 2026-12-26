/** The parts of a drawn path: which are plain boxes, and which only have a box around them. */
import { around, isUpright, type Box, type Matrix } from './paint.js';

export interface Figure {
  readonly box: Box;
  /** Whether the box is all of it. */
  readonly plain: boolean;
}
const [MOVE, LINE, CURVE, QUADRATIC, CLOSE] = [0, 1, 2, 3, 4];
const MOST_FIGURES = 20_000;

const inside = (a: Box, b: Box): boolean => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;

/** `data` is a row of numbers: what is done, and the points it is done with. */
export function figuresOf(data: ArrayLike<number>, matrix: Matrix): Figure[] {
  const figures: Figure[] = [];
  let points: (readonly [number, number])[] = [];
  let straight = true;
  const end = (): void => {
    if (points.length > 1 && figures.length < MOST_FIGURES) {
      const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
      const box = [xs.reduce((a, b) => Math.min(a, b)), ys.reduce((a, b) => Math.min(a, b)), xs.reduce((a, b) => Math.max(a, b)), ys.reduce((a, b) => Math.max(a, b))] as const;
      const corners = points.every(([x, y], index) => (x === box[0] || x === box[2]) && (y === box[1] || y === box[3]) && (index === 0 || x === points[index - 1]?.[0] || y === points[index - 1]?.[1]));
      figures.push({ box: around(matrix, box), plain: straight && corners && points.length <= 5 && isUpright(matrix) });
    }
    points = [];
    straight = true;
  };
  for (let index = 0; index < data.length;) {
    const step = data[index] as number;
    const many = step === MOVE || step === LINE ? 1 : step === CURVE ? 3 : step === QUADRATIC ? 2 : 0;
    if (step === MOVE) end();
    else if (step !== LINE && step !== CLOSE) straight = false;
    for (let point = 0; point < many; point += 1) points.push([data[index + 1 + 2 * point] as number, data[index + 2 + 2 * point] as number]);
    index += 1 + 2 * many;
  }
  end();
  // A box within a box is a frame, and one does not hide what the other surrounds.
  if (figures.length > 1 && figures.length < 200) return figures.map((figure, index) => (figures.some((other, at) => at !== index && (inside(figure.box, other.box) || inside(other.box, figure.box))) ? { ...figure, plain: false } : figure));
  return figures;
}
