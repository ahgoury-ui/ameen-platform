/** Makes PNG and JPEG files byte by byte, whole ones and broken ones. */
import { crc32, deflateSync } from 'node:zlib';

const u32 = (value: number): Buffer => ((bytes) => (bytes.writeUInt32BE(value), bytes))(Buffer.alloc(4));
export const chunk = (name: string, data: Uint8Array = new Uint8Array()): Buffer => {
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
};
export const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const header = (width: number, height: number, depth: number, colour: number, interlace = 0): Buffer => Buffer.concat([u32(width), u32(height), Buffer.from([depth, colour, 0, 0, interlace])]);

export interface PngParts {
  readonly width: number;
  readonly height: number;
  readonly depth?: number;
  readonly colour?: number;
  readonly interlace?: number;
  /** The rows, each with its first byte that says how it was made. */
  readonly rows: Uint8Array;
  readonly before?: readonly Buffer[];
  readonly after?: readonly Buffer[];
}
export const makePng = ({ width, height, depth = 8, colour = 0, interlace = 0, rows, before = [], after = [] }: PngParts): Buffer =>
  Buffer.concat([PNG_START, chunk('IHDR', header(width, height, depth, colour, interlace)), ...before, chunk('IDAT', deflateSync(rows)), ...after, chunk('IEND')]);

/** Rows of grey as they stand, all made in the first way. */
export const plainRows = (width: number, height: number, shade: (x: number, y: number) => number): Buffer =>
  Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.from([0, ...Array.from({ length: width }, (_none, x) => shade(x, y))])));

const segment = (mark: number, data: readonly number[]): Buffer => Buffer.from([0xff, mark, (data.length + 2) >> 8, (data.length + 2) & 255, ...data]);
export const jpegSegment = segment;

/** The simplest JPEG there is: one shade of grey in each block of 8 by 8, one table of each kind. */
export function makeJpeg(width: number, height: number, shades: readonly number[], { frame = 0xc0, extra = [] as readonly Buffer[], behind = Buffer.alloc(0), scans = 1 } = {}): Buffer {
  const quantities = segment(0xdb, [0, ...new Array<number>(64).fill(1)]);
  const start = segment(frame, [8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]);
  // Lengths of four bits for the twelve sizes of a step of shade; one sign, "nothing more", for the rest of a block.
  const steps = segment(0xc4, [0x00, 0, 0, 0, 12, ...new Array<number>(12).fill(0), ...Array.from({ length: 12 }, (_, size) => size)]);
  const rest = segment(0xc4, [0x10, 1, ...new Array<number>(15).fill(0), 0]);
  let [bits, before] = ['', 0];
  for (const shade of shades) {
    const step = (shade - 128) * 8 - before;
    before += step;
    const size = step === 0 ? 0 : Math.floor(Math.log2(Math.abs(step))) + 1;
    bits += size.toString(2).padStart(4, '0') + (size === 0 ? '' : (step > 0 ? step : step + 2 ** size - 1).toString(2).padStart(size, '0')) + '0';
  }
  const packed = (bits.match(/.{1,8}/g) ?? []).flatMap((byte) => ((value) => (value === 255 ? [255, 0] : [value]))(Number.parseInt(byte.padEnd(8, '1'), 2)));
  const scan = Buffer.concat([segment(0xda, [1, 1, 0, 0, 63, 0]), Buffer.from(packed)]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...extra, quantities, start, steps, rest, ...new Array<Buffer>(scans).fill(scan), Buffer.from([0xff, 0xd9]), behind]);
}

/** What a camera writes about how it was held. */
export const heldAs = (value: number): Buffer => segment(0xe1, [...Buffer.from('Exif\0\0MM\0*\0\0\0\x08', 'latin1'), 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0]);
