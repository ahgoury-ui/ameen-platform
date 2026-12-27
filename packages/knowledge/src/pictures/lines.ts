/** Finds the lines of writing in a picture, and cuts long ones where the writing has its widest gaps. */
import type { Picture } from './picture.js';
import type { Model } from './runtime.js';

/** A line of writing: its middle, its direction, and how far it goes along that direction and across it. */
export interface Line {
  readonly x: number;
  readonly y: number;
  readonly cos: number;
  readonly sin: number;
  readonly from: number;
  readonly to: number;
  readonly above: number;
  readonly below: number;
}
export const heightOf = ({ above, below }: Line): number => below - above;
export const lengthOf = ({ from, to }: Line): number => to - from;
export const pointAt = (line: Line, along: number, across = 0): readonly [x: number, y: number] => [line.x + along * line.cos - across * line.sin, line.y + along * line.sin + across * line.cos];

/** The shade between four dots. Beyond the edge the last one goes on. */
export function shadeAt({ width, height, grey }: Picture, x: number, y: number): number {
  const [atX, atY] = [Math.min(Math.max(x, 0), width - 1), Math.min(Math.max(y, 0), height - 1)];
  const [left, top] = [Math.floor(atX), Math.floor(atY)];
  const [right, low] = [Math.min(left + 1, width - 1) - left, top + 1 < height ? width : 0];
  const [a, b, at] = [atX - left, atY - top, top * width + left];
  return ((grey[at] as number) * (1 - a) + (grey[at + right] as number) * a) * (1 - b) + ((grey[at + low] as number) * (1 - a) + (grey[at + low + right] as number) * a) * b;
}

/** The longest side the finder is shown. */
const SHOWN_SIDE = 1920;
/** What the finder was trained with: the middle and the spread of each colour. */
const [MIDDLE, SPREAD] = [[0.485, 0.456, 0.406], [0.229, 0.224, 0.225]] as const;
const [INK, SURE, WIDER] = [0.2, 0.45, 1.4];
const SMALLEST = 20;

/** All dots of one patch that hang together, and how sure the finder was of them. */
function patchFrom(start: number, wide: number, high: number, found: Float32Array, seen: Uint8Array): { readonly dots: readonly number[]; readonly sure: number } {
  const [dots, open]: [number[], number[]] = [[], [start]];
  let sum = 0;
  seen[start] = 1;
  for (let dot = open.pop(); dot !== undefined; dot = open.pop()) {
    dots.push(dot);
    sum += found[dot] as number;
    const [x, y] = [dot % wide, Math.floor(dot / wide)];
    for (let toY = Math.max(0, y - 1); toY <= Math.min(high - 1, y + 1); toY += 1) {
      for (let toX = Math.max(0, x - 1); toX <= Math.min(wide - 1, x + 1); toX += 1) {
        const next = toY * wide + toX;
        if (seen[next] || (found[next] as number) < INK) continue;
        seen[next] = 1;
        open.push(next);
      }
    }
  }
  return { dots, sure: sum / dots.length };
}

/** The line a patch stands for. A patch is thinner than the writing it was found in, so the line is made wider. */
function lineOf(dots: readonly number[], wide: number, scaleX: number, scaleY: number): Line | undefined {
  let [sumX, sumY, xx, xy, yy] = [0, 0, 0, 0, 0];
  for (const dot of dots) (sumX += dot % wide), (sumY += Math.floor(dot / wide));
  const [midX, midY] = [sumX / dots.length, sumY / dots.length];
  for (const dot of dots) {
    const [x, y] = [(dot % wide) - midX, Math.floor(dot / wide) - midY];
    (xx += x * x), (xy += x * y), (yy += y * y);
  }
  const lean = 0.5 * Math.atan2(2 * xy, xx - yy);
  // The direction of a short word says nothing.
  const angle = xx < 9 * yy || Math.abs(lean) > 0.3 ? 0 : lean;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  let [from, to, above, below] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const dot of dots) {
    const [x, y] = [(dot % wide) - midX, Math.floor(dot / wide) - midY];
    const [along, across] = [x * cos + y * sin, y * cos - x * sin];
    (from = Math.min(from, along)), (to = Math.max(to, along)), (above = Math.min(above, across)), (below = Math.max(below, across));
  }
  const [long, tall] = [to - from + 1, below - above + 1];
  if (tall < 3) return undefined;
  const more = (long * tall * WIDER) / (2 * (long + tall));
  return { x: (midX + 0.5) * scaleX, y: (midY + 0.5) * scaleY, cos, sin, from: (from - more) * scaleX, to: (to + more) * scaleX, above: (above - more) * scaleY, below: (below + more) * scaleY };
}

export async function findLines(picture: Picture, finder: Model): Promise<readonly Line[]> {
  const { width, height } = picture;
  const smaller = Math.min(1, SHOWN_SIDE / Math.max(width, height));
  const [wide, high] = [width, height].map((side) => Math.max(1, Math.round((side * smaller) / 32)) * 32) as [number, number];
  const [scaleX, scaleY, size] = [width / wide, height / high, wide * high];
  const shown = new Float32Array(3 * size);
  for (let y = 0, dot = 0; y < high; y += 1) {
    for (let x = 0; x < wide; x += 1, dot += 1) {
      const shade = shadeAt(picture, (x + 0.5) * scaleX - 0.5, (y + 0.5) * scaleY - 0.5) / 255;
      for (let colour = 0; colour < 3; colour += 1) shown[colour * size + dot] = (shade - (MIDDLE[colour] as number)) / (SPREAD[colour] as number);
    }
  }
  const { data } = await finder({ data: shown, dims: [1, 3, high, wide] });
  if (data.length !== size) throw new Error('the finder of lines answers in another form');
  const seen = new Uint8Array(size);
  const lines: Line[] = [];
  for (let dot = 0; dot < size; dot += 1) {
    if (seen[dot] || (data[dot] as number) < INK) continue;
    const { dots, sure } = patchFrom(dot, wide, high, data, seen);
    const line = dots.length >= SMALLEST && sure >= SURE ? lineOf(dots, wide, scaleX, scaleY) : undefined;
    if (line) lines.push(line);
  }
  return lines;
}

/** In heights of the line: what is short enough, what has to be cut even at a narrow gap, and how wide a gap between words is. */
const [SHORT, LONG, GAP, NARROW_GAP] = [2.5, 7, 0.2, 0.14];

/** The gaps of a line: how wide, in heights of the line, and where their middle is. */
function gapsOf(picture: Picture, line: Line): readonly (readonly [wide: number, at: number])[] {
  const [height, length] = [heightOf(line), Math.round(lengthOf(line))];
  const contrast = Float32Array.from({ length }, (_, along) => {
    let [dark, light] = [255, 0];
    for (let across = line.above + height * 0.15; across < line.below - height * 0.15; across += 1) {
      const shade = shadeAt(picture, ...pointAt(line, line.from + along, across));
      (dark = Math.min(dark, shade)), (light = Math.max(light, shade));
    }
    return light - dark;
  });
  const sorted = contrast.slice().sort();
  const calm = sorted[length >> 5] ?? 0;
  const empty = calm + 0.3 * ((sorted[Math.floor(length * 0.95)] ?? 0) - calm);
  const gaps: [number, number][] = [];
  let run = 0;
  contrast.forEach((ink, along) => {
    if (ink < empty) return void (run += 1);
    if (run > 0 && along > run) gaps.push([run / height, along - run / 2]);
    run = 0;
  });
  return gaps;
}

/** Readers lose figures out of long lines of Arabic without a word about it. So such a line is cut at its widest gaps, again and again, until its pieces are short. */
export function cutLine(picture: Picture, line: Line): readonly Line[] {
  const height = heightOf(line);
  if (lengthOf(line) <= SHORT * height) return [line];
  const gaps = gapsOf(picture, line);
  const pieces: Line[] = [];
  const open: [number, number][] = [[0, lengthOf(line)]];
  for (let part = open.pop(); part; part = open.pop()) {
    const [from, to] = part;
    let widest: readonly [number, number] | undefined;
    if (to - from > SHORT * height) for (const gap of gaps) if (gap[1] > from + 0.3 * height && gap[1] < to - 0.3 * height && (!widest || gap[0] > widest[0])) widest = gap;
    if (widest && widest[0] >= (to - from > LONG * height ? NARROW_GAP : GAP)) open.push([widest[1], to], [from, widest[1]]);
    else pieces.push({ ...line, from: line.from + from, to: line.from + to });
  }
  return pieces;
}
