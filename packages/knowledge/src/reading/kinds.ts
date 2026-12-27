/** The formats there are, and what a file is by its content. */
import { TEXT_FORMATS, type TextFormat } from '../extract/index.js';
import { PICTURE_FORMATS, type PictureFormat } from '../pictures/picture.js';
import { refused } from './refused.js';

export const FILE_FORMATS = Object.freeze(['pdf', 'docx', 'xlsx', 'pptx'] as const);
export type FileFormat = (typeof FILE_FORMATS)[number];
export type Format = TextFormat | FileFormat | PictureFormat;
export const FORMATS: readonly Format[] = Object.freeze([...TEXT_FORMATS, ...FILE_FORMATS, ...PICTURE_FORMATS]);
export const isFileFormat = (format: Format): format is FileFormat => (FILE_FORMATS as readonly string[]).includes(format);
export const isPictureFormat = (format: Format): format is PictureFormat => (PICTURE_FORMATS as readonly string[]).includes(format);

export type Content = 'pdf' | 'zip' | 'office_before_2007' | 'rtf';

/** How files begin that are no text. */
const SIGNS: readonly (readonly [Content, string])[] = [['zip', 'PK\u0003\u0004'], ['zip', 'PK\u0005\u0006'], ['office_before_2007', '\u00d0\u00cf\u0011\u00e0\u00a1\u00b1\u001a\u00e1'], ['rtf', '{\\rtf'], ['pdf', '%PDF-']];

/** `undefined`: nothing speaks against its being text. What is no text and begins otherwise fails when its letters are read. */
function contentOf(bytes: Uint8Array, format: Format): Content | undefined {
  const start = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  const found = SIGNS.find(([, sign]) => start.startsWith(sign))?.[0];
  // Some programs write a few signs before a PDF, and everything that shows one accepts that.
  return found ?? (start.trimStart().startsWith('%PDF-') || (format === 'pdf' && start.includes('%PDF-')) ? 'pdf' : undefined);
}

/** Letters of two bytes each, as the old container of Office writes the names of its parts. */
const wide = (name: string): string => [...name].map((sign) => `${sign}\u0000`).join('');

/** Refuses a file whose content is of another kind than its name says. A name can be wrong by mistake or on purpose, and a second reader that guesses is a second way in. */
export function assertContent(bytes: Uint8Array, format: Format): void {
  const found = contentOf(bytes, format);
  if (found === (isFileFormat(format) ? (format === 'pdf' ? 'pdf' : 'zip') : undefined)) return;
  // An Office file with a password is an old container with the locked file in it.
  if (found === 'office_before_2007' && isFileFormat(format) && Buffer.from(bytes).toString('latin1').includes(wide('EncryptedPackage'))) throw refused('locked');
  throw refused('format_mismatch');
}
