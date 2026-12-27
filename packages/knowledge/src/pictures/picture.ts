/** What a picture is here, and how large one may be. Its sides are known from its first bytes, and nothing is unpacked before they are found to be small enough. */
import { refused } from '../reading/refused.js';

export const PICTURE_FORMATS = Object.freeze(['png', 'jpeg'] as const);
export type PictureFormat = (typeof PICTURE_FORMATS)[number];

/** Shades of grey, 0 is black, row after row from the top. Colours say nothing that is needed to read letters. */
export interface Picture {
  readonly width: number;
  readonly height: number;
  readonly grey: Uint8Array;
}

export const PICTURE_LIMITS = Object.freeze({
  /** A page of A4 has 9900 dots along its side at 850 dots an inch. */
  side: 10_000,
  /** A page of A4 at 450 dots an inch, or a photo of 20 megapixels. */
  dots: 20_000_000,
  /** What the rows of one picture unpack to. */
  bytes: 100_000_000,
});

/** Refuses sides nobody needs, before anything is made of that size. */
export function assertSides(width: number, height: number): void {
  if (width < 1 || height < 1) throw refused('malformed');
  if (width > PICTURE_LIMITS.side || height > PICTURE_LIMITS.side || width * height > PICTURE_LIMITS.dots) throw refused('picture_too_large');
}

const begins = (bytes: Uint8Array, signs: readonly number[]): boolean => signs.every((sign, at) => bytes[at] === sign);
export const PNG_SIGN: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** What a picture is by its first bytes and never by its name. Kinds that are known and not read are told apart from what is no picture. */
export function pictureFormatOf(bytes: Uint8Array): PictureFormat {
  if (begins(bytes, PNG_SIGN)) return 'png';
  if (begins(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  const start = Buffer.from(bytes.subarray(0, 16)).toString('latin1');
  if (/^(?:II\*\0|MM\0\*|II\+\0|MM\0\+|GIF8|BM|RIFF....WEBP|\0\0\0.ftyp)/s.test(start)) throw refused('picture_form');
  throw refused('format_mismatch');
}

/** How bright a colour looks. */
export const greyOf = (red: number, green: number, blue: number): number => (red * 77 + green * 151 + blue * 28 + 128) >> 8;
