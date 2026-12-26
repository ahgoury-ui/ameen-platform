/** The lines that are drawn on a page, where tables ask for them. */
import type { Row } from './lines.js';
import type { Rule } from './shown.js';

/** Lines at one place, with the parts of it that are drawn. */
export interface Edge {
  readonly at: number;
  readonly parts: (readonly [from: number, to: number])[];
}
export const NEAR = 3;

/** Lines that are drawn piece by piece, for each cell its own, put together. */
export function edgesOf(rules: readonly Rule[], apart: number): Edge[] {
  const edges: { at: number; last: number; parts: [number, number][] }[] = [];
  for (const { at, from, to } of [...rules].sort((a, b) => a.at - b.at)) {
    const last = edges.at(-1);
    if (last && at - last.last <= apart) {
      last.last = at;
      last.parts.push([from, to]);
    } else edges.push({ at, last: at, parts: [[from, to]] });
  }
  return edges.map(({ at, parts }) => {
    const whole: [number, number][] = [];
    for (const [from, to] of parts.sort((a, b) => a[0] - b[0])) {
      const last = whole.at(-1);
      if (last && from <= last[1] + NEAR) last[1] = Math.max(last[1], to);
      else whole.push([from, to]);
    }
    return { at, parts: whole };
  });
}

export const covers = ({ parts }: Edge, from: number, to: number): boolean => parts.some(([a, b]) => a <= from + 1 && b >= to - 1);
/** Where a line through the middle of its letters would be. */
export const heightOf = ({ down, size }: Row): number => down - 0.3 * size;
