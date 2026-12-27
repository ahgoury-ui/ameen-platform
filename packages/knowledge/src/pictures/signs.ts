/** Reads the signs of one line with one of the two readers. */
import { heightOf, lengthOf, pointAt, shadeAt, type Line } from './lines.js';
import type { Picture } from './picture.js';
import type { Model } from './runtime.js';

/** One sign as it was seen, from left to right, whatever the writing. */
export interface Sign {
  readonly sign: string;
  /** 0 to 100, as the reader says itself. */
  readonly certainty: number;
  readonly x: number;
  readonly y: number;
}
export type SignReader = (picture: Picture, line: Line, stretch: number) => Promise<readonly Sign[]>;

/** The height every line is shown at, and the longest it may be then. */
const [TALL, LONGEST] = [48, 3200];

export function signReader(model: Model, signs: readonly string[]): SignReader {
  return async (picture, line, stretch) => {
    const step = heightOf(line) / TALL;
    const wide = Math.max(16, Math.min(LONGEST, Math.ceil((lengthOf(line) / step) * stretch)));
    const [along, size] = [lengthOf(line) / wide, wide * TALL];
    const shown = new Float32Array(3 * size);
    for (let y = 0, dot = 0; y < TALL; y += 1) {
      for (let x = 0; x < wide; x += 1, dot += 1) {
        const shade = shadeAt(picture, ...pointAt(line, line.from + (x + 0.5) * along, line.above + (y + 0.5) * step)) / 127.5 - 1;
        shown[dot] = shown[size + dot] = shown[2 * size + dot] = shade;
      }
    }
    const { data, dims: [, times = 0, known = 0] } = await model({ data: shown, dims: [1, 3, TALL, wide] });
    if (known !== signs.length || data.length !== times * known) throw new Error('the reader and its signs do not belong together');
    const read: { sign: string; certainty: number; x: number; y: number }[] = [];
    for (let time = 0, before = 0; time < times; time += 1) {
      let [best, sure] = [0, -1];
      for (let one = 0; one < known; one += 1) if ((data[time * known + one] as number) > sure) [best, sure] = [one, data[time * known + one] as number];
      const last = read.at(-1);
      if (best !== 0 && best !== before) {
        const [x, y] = pointAt(line, line.from + ((time + 0.5) * lengthOf(line)) / times);
        read.push({ sign: signs[best] as string, certainty: sure * 100, x, y });
      } else if (best !== 0 && last) last.certainty = Math.max(last.certainty, sure * 100);
      before = best;
    }
    return read;
  };
}
