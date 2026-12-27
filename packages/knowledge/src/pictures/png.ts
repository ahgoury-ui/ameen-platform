/**
 * Unpacks a PNG over `node:zlib`. Strict where others are lenient: every part has its checksum, the
 * rows unpack to the size the sides say and not a byte more, and nothing stands behind the end.
 * What a person would see is what counts, so what is see-through lies on white, as it does on a page.
 */
import { crc32, inflateSync } from 'node:zlib';
import { refused } from '../reading/refused.js';
import { PICTURE_LIMITS, PNG_SIGN, assertSides, greyOf, type Picture } from './picture.js';

interface Head {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colour: number;
  readonly channels: number;
  readonly rowBytes: number;
}

/** Samples of a dot, and the depths allowed, by the kind of colour. */
const COLOURS: Readonly<Record<number, readonly [channels: number, depths: readonly number[]]>> = { 0: [1, [1, 2, 4, 8, 16]], 2: [3, [8, 16]], 3: [1, [1, 2, 4, 8]], 4: [2, [8, 16]], 6: [4, [8, 16]] };

function headOf(part: Buffer): Head {
  if (part.length !== 13) throw refused('malformed');
  const [width, height, depth, colour] = [part.readUInt32BE(0), part.readUInt32BE(4), part.readUInt8(8), part.readUInt8(9)];
  assertSides(width, height);
  const [channels, depths] = COLOURS[colour] ?? [0, []];
  if (!depths.includes(depth) || part.readUInt8(10) !== 0 || part.readUInt8(11) !== 0 || part.readUInt8(12) > 1) throw refused('malformed');
  if (part.readUInt8(12) === 1) throw refused('picture_form');
  const rowBytes = Math.ceil((width * channels * depth) / 8);
  if ((rowBytes + 1) * height > PICTURE_LIMITS.bytes) throw refused('picture_too_large');
  return { width, height, depth, colour, channels, rowBytes };
}

interface Parts {
  readonly head: Head;
  readonly palette: Buffer | undefined;
  readonly clear: Buffer | undefined;
  readonly packed: Buffer;
}

/** The parts in their order. An animated picture has more than one page in it, and which one a person sees depends on when he looks. */
function partsOf(file: Buffer): Parts {
  let head: Head | undefined;
  const found = new Map<string, Buffer>();
  const data: Buffer[] = [];
  let last = '';
  for (let at = PNG_SIGN.length; ; ) {
    if (at + 12 > file.length) throw refused('malformed');
    const size = file.readUInt32BE(at);
    if (size > file.length - at - 12) throw refused('malformed');
    const name = file.toString('latin1', at + 4, at + 8);
    const part = file.subarray(at + 8, at + 8 + size);
    if (!/^[A-Za-z]{4}$/.test(name) || crc32(file.subarray(at + 4, at + 8 + size)) !== file.readUInt32BE(at + 8 + size)) throw refused('malformed');
    at += 12 + size;
    if ((name === 'IHDR') !== (head === undefined)) throw refused('malformed');
    if (name === 'IHDR') head = headOf(part);
    else if (['acTL', 'fcTL', 'fdAT'].includes(name)) throw refused('picture_form');
    else if (name === 'IDAT') {
      if (data.length > 0 && last !== 'IDAT') throw refused('malformed');
      data.push(part);
    } else if (name === 'PLTE' || name === 'tRNS') {
      if (found.has(name) || data.length > 0) throw refused('malformed');
      found.set(name, part);
    } else if (name === 'IEND') {
      // What stands behind the end belongs to another file: such a file is two things at once.
      if (size !== 0 || at !== file.length || data.length === 0) throw refused('malformed');
      return { head: head as Head, palette: found.get('PLTE'), clear: found.get('tRNS'), packed: Buffer.concat(data) };
    } else if (/^[A-Z]/.test(name)) throw refused('malformed');
    last = name;
  }
}

function unpack(packed: Buffer, size: number): Buffer {
  try {
    const { buffer, engine } = inflateSync(packed, { maxOutputLength: size, info: true }) as unknown as { readonly buffer: Buffer; readonly engine: { readonly bytesWritten: number } };
    if (buffer.length === size && engine.bytesWritten === packed.length) return buffer;
  } catch {
    // Damaged, or more than its sides say.
  }
  throw refused('malformed');
}

const nearest = (left: number, up: number, corner: number): number => {
  const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
  return a <= b && a <= c ? left : b <= c ? up : corner;
};

/** Each row says how it was made from its neighbours. Undone in place. */
function unfilter(rows: Buffer, { height, rowBytes, channels, depth }: Head): void {
  const step = Math.max(1, (channels * depth) >> 3);
  for (let y = 0; y < height; y += 1) {
    const at = y * (rowBytes + 1);
    const how = rows[at] as number;
    if (how > 4) throw refused('malformed');
    if (how === 0) continue;
    for (let x = 0; x < rowBytes; x += 1) {
      const here = at + 1 + x;
      const left = x >= step ? (rows[here - step] as number) : 0;
      const up = y > 0 ? (rows[here - rowBytes - 1] as number) : 0;
      const corner = x >= step && y > 0 ? (rows[here - rowBytes - 1 - step] as number) : 0;
      const add = how === 1 ? left : how === 2 ? up : how === 3 ? (left + up) >> 1 : nearest(left, up, corner);
      rows[here] = ((rows[here] as number) + add) & 255;
    }
  }
}

const onWhite = (grey: number, alpha: number): number => 255 - Math.round(((255 - grey) * alpha) / 255);

/** The shade of each entry of the palette. */
function shadesOf({ palette, clear }: Parts): Uint8Array {
  if (!palette || palette.length === 0 || palette.length % 3 !== 0 || palette.length > 768) throw refused('malformed');
  return Uint8Array.from({ length: palette.length / 3 }, (_, at) => onWhite(greyOf(palette[at * 3] as number, palette[at * 3 + 1] as number, palette[at * 3 + 2] as number), clear?.[at] ?? 255));
}

export function readPng(bytes: Uint8Array): Picture {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const parts = partsOf(file);
  const { width, height, depth, colour, channels, rowBytes } = parts.head;
  const rows = unpack(parts.packed, (rowBytes + 1) * height);
  unfilter(rows, parts.head);
  const shades = colour === 3 ? shadesOf(parts) : undefined;
  const clear = (colour === 0 || colour === 2) && parts.clear ? parts.clear : undefined;
  if (clear && clear.length !== channels * 2) throw refused('malformed');
  const grey = new Uint8Array(width * height);
  const [most, wide] = [2 ** Math.min(depth, 8) - 1, depth === 16 ? 2 : 1];
  /** The sample as it stands: of 16 bits, or of fewer. */
  const whole = (row: number, at: number): number => depth === 16 ? rows.readUInt16BE(row + at * 2) : depth === 8 ? (rows[row + at] as number) : ((rows[row + ((at * depth) >> 3)] as number) >> (8 - depth - ((at * depth) & 7))) & most;
  const samples = clear ? Array.from({ length: channels }, (_, channel) => clear.readUInt16BE(channel * 2)) : [];
  /** The same as one of 256 shades. */
  const sample = (row: number, at: number): number => (depth >= 8 ? (rows[row + at * wide] as number) : Math.round((whole(row, at) * 255) / most));
  // All of these are asked for every dot, so nothing is made in them.
  const isClear = (row: number, at: number): boolean => {
    for (let channel = 0; channel < samples.length; channel += 1) if (whole(row, at + channel) !== samples[channel]) return false;
    return samples.length > 0;
  };
  for (let y = 0, dot = 0; y < height; y += 1) {
    const row = y * (rowBytes + 1) + 1;
    for (let x = 0; x < width; x += 1, dot += 1) {
      const at = x * channels;
      if (shades) {
        const shade = shades[whole(row, at)];
        if (shade === undefined) throw refused('malformed');
        grey[dot] = shade;
      } else {
        const shade = channels >= 3 ? greyOf(sample(row, at), sample(row, at + 1), sample(row, at + 2)) : sample(row, at);
        grey[dot] = isClear(row, at) ? 255 : colour >= 4 ? onWhite(shade, sample(row, at + channels - 1)) : shade;
      }
    }
  }
  return { width, height, grey };
}
