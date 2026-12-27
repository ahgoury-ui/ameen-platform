/**
 * Unpacks a JPEG with the decoder of pdf.js, which this package has anyway (decision 0085). That one
 * takes what it is told and mends what it can, so the marks of the file are looked at first: its
 * sides, its colours, how often it goes over the whole picture, and where it ends. What it would
 * mend in silence is refused, because nobody could see which part of the page is missing.
 */
import { refused } from '../reading/refused.js';
import { assertSides, greyOf, type Picture } from './picture.js';

/** Programs that make a picture appear bit by bit go over it about ten times. Each time costs as much as the whole picture. */
const MOST_SCANS = 20;
/** Frames that are read: plain, longer tables, bit by bit. */
const READ_FRAMES = [0xc0, 0xc1, 0xc2];
/** Others: without loss, with another packing, in steps. */
const OTHER_FRAMES = [0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf];

interface Marks {
  /** Up to its end. Phones write further pictures and films behind it: they are never looked at. */
  readonly end: number;
  /** How the camera was held, 1 to 8. */
  readonly held: number;
  readonly width: number;
  readonly height: number;
}

/** Which way up the camera says the picture is. Whatever cannot be read says nothing. */
function heldOf(part: Buffer): number {
  if (part.toString('latin1', 0, 6) !== 'Exif\0\0' || part.length < 20) return 1;
  const tiff = part.subarray(6);
  const order = tiff.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return 1;
  const short = (at: number): number => (at + 2 > tiff.length ? 0 : order === 'II' ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const list = order === 'II' ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  if (list > tiff.length - 2) return 1;
  for (let entry = 0; entry < Math.min(short(list), 200); entry += 1) {
    const at = list + 2 + entry * 12;
    if (short(at) === 0x0112) return short(at + 8) >= 1 && short(at + 8) <= 8 ? short(at + 8) : 1;
  }
  return 1;
}

function frameOf(part: Buffer): Pick<Marks, 'width' | 'height'> {
  if (part.length < 6) throw refused('malformed');
  const [height, width, colours] = [part.readUInt16BE(1), part.readUInt16BE(3), part.readUInt8(5)];
  // Without a height the picture says it at its end, after everything was made.
  assertSides(width, height);
  if (part.readUInt8(0) !== 8 || (colours !== 1 && colours !== 3)) throw refused('picture_form');
  if (part.length !== 6 + colours * 3) throw refused('malformed');
  for (let one = 0; one < colours; one += 1) {
    const [across, down] = [part.readUInt8(7 + one * 3) >> 4, part.readUInt8(7 + one * 3) & 15];
    if (across < 1 || across > 4 || down < 1 || down > 4) throw refused('malformed');
  }
  return { width, height };
}

/** Goes over what is packed to the next mark. */
function afterScan(file: Buffer, from: number): number {
  for (let at = file.indexOf(0xff, from); at >= 0; at = file.indexOf(0xff, at + 1)) {
    const next = file[at + 1];
    if (next === undefined) break;
    if (next !== 0 && next !== 0xff && (next < 0xd0 || next > 0xd7)) return at;
  }
  throw refused('malformed');
}

export function marksOf(bytes: Uint8Array): Marks {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  let [scans, held]: [number, number] = [0, 1];
  let frame: Pick<Marks, 'width' | 'height'> | undefined;
  for (let at = 2; ; ) {
    if (file[at] !== 0xff) throw refused('malformed');
    while (file[at + 1] === 0xff) at += 1;
    const mark = file[at + 1];
    if (mark === 0xd9) {
      if (!frame || scans === 0) throw refused('malformed');
      return { ...frame, held, end: at + 2 };
    }
    if (mark === undefined || mark < 0xc0 || (mark >= 0xd0 && mark <= 0xd8) || at + 4 > file.length) throw refused('malformed');
    const size = file.readUInt16BE(at + 2);
    if (size < 2 || at + 2 + size > file.length) throw refused('malformed');
    const part = file.subarray(at + 4, at + 2 + size);
    at += 2 + size;
    if (OTHER_FRAMES.includes(mark)) throw refused('picture_form');
    if (READ_FRAMES.includes(mark)) {
      if (frame) throw refused('malformed');
      frame = frameOf(part);
    } else if (mark === 0xdc) throw refused('malformed');
    else if (mark === 0xe1 && held === 1) held = heldOf(part);
    else if (mark === 0xda) {
      scans += 1;
      if (!frame) throw refused('malformed');
      if (scans > MOST_SCANS) throw refused('picture_form');
      at = afterScan(file, at);
    }
  }
}

/** Turns the picture the way the camera was held, as every program that shows it does. */
export function upright({ width, height, grey }: Picture, held: number): Picture {
  if (held === 1) return { width, height, grey };
  const [wide, high] = held > 4 ? [height, width] : [width, height];
  const out = new Uint8Array(width * height);
  for (let y = 0, dot = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1, dot += 1) {
      const [right, low] = [width - 1 - x, height - 1 - y];
      const [toX, toY] = ([[x, y], [right, y], [right, low], [x, low], [y, x], [low, x], [low, right], [y, right]] as const)[held - 1] as readonly [number, number];
      out[toY * wide + toX] = grey[dot] as number;
    }
  }
  return { width: wide, height: high, grey: out };
}

interface Decoder {
  readonly width: number;
  readonly height: number;
  readonly numComponents: number;
  parse(bytes: Uint8Array): void;
  getData(wanted: { width: number; height: number; forceRGB: boolean }): Uint8Array | Uint8ClampedArray;
}

export async function readJpeg(bytes: Uint8Array): Promise<Picture> {
  const { end, held, width, height } = marksOf(bytes);
  const { JpegImage, setVerbosityLevel } = await import('pdfjs-dist/image_decoders/pdf.image_decoders.mjs' as string) as { readonly JpegImage: new () => Decoder; setVerbosityLevel(level: number): void };
  const [log, warn] = [console.log, console.warn];
  let mended = false;
  setVerbosityLevel(1);
  console.log = console.warn = () => void (mended = true);
  try {
    const picture = new JpegImage();
    picture.parse(bytes.subarray(0, end));
    const colours = picture.numComponents;
    if (picture.width !== width || picture.height !== height || (colours !== 1 && colours !== 3)) throw refused('malformed');
    const dots = picture.getData({ width, height, forceRGB: false });
    if (mended || dots.length !== width * height * colours) throw refused('malformed');
    const grey = colours === 1 ? new Uint8Array(dots) : new Uint8Array(width * height);
    if (colours === 3) for (let dot = 0, at = 0; dot < grey.length; dot += 1, at += 3) grey[dot] = greyOf(dots[at] as number, dots[at + 1] as number, dots[at + 2] as number);
    return upright({ width, height, grey }, held);
  } catch {
    throw refused('malformed');
  } finally {
    [console.log, console.warn] = [log, warn];
  }
}
