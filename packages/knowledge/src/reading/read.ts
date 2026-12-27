/** Reads a document of any format whole: from its bytes to passages. This is what runs in the process of its own. */
import { passagesOf } from '../chunk.js';
import { decodeBytes } from '../extract/decode.js';
import { Collector, type Extracted } from '../extract/blocks.js';
import { extract } from '../extract/index.js';
import { Pace, type GiveWay } from '../pace.js';
import { assertContent, isFileFormat, isPictureFormat, type FileFormat } from './kinds.js';
import { refused } from './refused.js';
import type { DocumentRead, ReadRequest } from './port.js';

type FileReader = (bytes: Uint8Array, into: Collector) => Promise<void>;
/** Each is loaded only when a file of its format is there: the library for PDF takes longer to load than a small file to read. */
const READERS: Readonly<Record<FileFormat, () => Promise<FileReader>>> = {
  docx: async () => (await import('../formats/word/index.js')).readWord,
  xlsx: async () => (await import('../formats/excel/index.js')).readExcel,
  pptx: async () => (await import('../formats/slides/index.js')).readSlides,
  pdf: async () => (await import('../formats/pdf/index.js')).readPdf,
};

export async function extractFile(bytes: Uint8Array, format: FileFormat, maxCharacters: number, giveWay?: GiveWay, scansToo = false): Promise<Extracted> {
  assertContent(bytes, format);
  const into = new Collector(maxCharacters, new Pace(giveWay));
  await (await READERS[format]())(bytes, into);
  return into.done(scansToo);
}

export async function readDocument({ bytes, format, charset, limits }: ReadRequest): Promise<DocumentRead> {
  // Those have a program of their own.
  if (isPictureFormat(format)) throw refused('format_unsupported');
  if (!isFileFormat(format)) assertContent(bytes, format);
  const { blocks, hiddenParts, unreadStyles, unseenCharacters, pictures, scans } = isFileFormat(format) ? await extractFile(bytes, format, limits.maxSourceCharacters, undefined, true) : await extract(decodeBytes(bytes, charset), format, limits);
  return { passages: passagesOf(blocks, limits.maxSourcePassages), hiddenParts, unreadStyles, unseenCharacters, pictures, ...(scans ? { scans } : {}) };
}
