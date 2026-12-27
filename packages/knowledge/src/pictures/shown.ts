/**
 * The page as a person compares it with its text. It is made of what was read and not of the file:
 * what is see-through there is white here as well, and nothing of a file a stranger wrote gets to
 * the browser of whoever approves it. The process gives shades, and the server makes the PNG.
 */
import { promisify } from 'node:util';
import { crc32, deflate } from 'node:zlib';
import type { Picture } from './picture.js';

export interface Shown {
  readonly wide: number;
  readonly high: number;
  /** Rows of 16 shades, two to a byte, in Base64. */
  readonly shades: string;
}

/** Enough to read small print of a page of A4. */
export const SHOWN_SIDE = 1600;
export const rowBytes = (wide: number): number => (wide + 1) >> 1;

/** Each dot is the middle shade of those it stands for. */
export function shownOf({ width, height, grey }: Picture): Shown {
  const smaller = Math.min(1, SHOWN_SIDE / Math.max(width, height));
  const [wide, high] = [Math.max(1, Math.round(width * smaller)), Math.max(1, Math.round(height * smaller))];
  const rows = Buffer.alloc(rowBytes(wide) * high);
  for (let y = 0; y < high; y += 1) {
    const [top, foot] = [Math.floor((y * height) / high), Math.max(Math.floor(((y + 1) * height) / high), Math.floor((y * height) / high) + 1)];
    for (let x = 0; x < wide; x += 1) {
      const [left, right] = [Math.floor((x * width) / wide), Math.max(Math.floor(((x + 1) * width) / wide), Math.floor((x * width) / wide) + 1)];
      let sum = 0;
      for (let atY = top; atY < foot; atY += 1) for (let atX = left; atX < right; atX += 1) sum += grey[atY * width + atX] as number;
      const shade = Math.round(sum / ((foot - top) * (right - left)) / 17);
      const at = y * rowBytes(wide) + (x >> 1);
      rows[at] = (rows[at] as number) | (x % 2 === 0 ? shade << 4 : shade);
    }
  }
  return { wide, high, shades: rows.toString('base64') };
}

const pack = promisify(deflate);
const u32 = (value: number): Buffer => ((bytes) => (bytes.writeUInt32BE(value), bytes))(Buffer.alloc(4));
const chunk = (name: string, data: Uint8Array): Buffer => {
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
};

/** A PNG of our own making. `shown` was checked. */
export async function pngOf({ wide, high, shades }: Shown): Promise<Uint8Array> {
  const [rows, size] = [Buffer.from(shades, 'base64'), rowBytes(wide)];
  const lines = Buffer.alloc((size + 1) * high);
  for (let y = 0; y < high; y += 1) rows.copy(lines, y * (size + 1) + 1, y * size, (y + 1) * size);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.concat([u32(wide), u32(high), Buffer.from([4, 0, 0, 0, 0])])), chunk('IDAT', await pack(lines)), chunk('IEND', new Uint8Array())]);
}
