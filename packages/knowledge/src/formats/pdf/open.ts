/**
 * Opens a PDF with pdf.js (decision 0082) and nothing of it that is not needed for its text: no
 * script runs, no font is given to a screen and nothing is fetched. Pictures are not asked for, and their
 * packings are made unknown where the file names them in the open (`withoutPictures`).
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Collector } from '../../extract/blocks.js';
import { PICTURE_LIMITS } from '../../pictures/picture.js';
import { Refused, refused } from '../../reading/refused.js';
import { Wire } from './wire.js';

export type Library = typeof import('pdfjs-dist');
/** More than a page of A4 scanned at 600 dots an inch. */
const MOST_DOTS = 40_000_000;
const MOST_PAGES = 5000;

/**
 * Takes away the names of the packings of pictures, so that the library finds none it knows and
 * leaves the dots as they are. Text needs none of them, and what unpacks pictures is slow and has
 * had more faults than all the rest. The names stand in the open in nearly every file, a locked one
 * included, because what describes a picture stands in front of it. Where a file hides such a name,
 * in a packed part or in another spelling, the library may still unpack that picture: then the
 * limits of the process hold, and nothing else.
 */
export function withoutPictures(bytes: Uint8Array): Uint8Array {
  const file = Buffer.from(bytes);
  const text = file.toString('latin1');
  for (const found of text.matchAll(/\/Filter\s*\[?\s*(?:\/[A-Za-z0-9]{1,16}\s*){0,3}?\/(DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode)\b/g)) file.write('X', found.index + found[0].length - 1, 'latin1');
  return new Uint8Array(file.buffer, file.byteOffset, file.length);
}

/** Runs what may fail in the library. Its messages can quote the document, so none is passed on. */
export async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refused) throw error;
    throw refused((error as { readonly name?: unknown } | null)?.name === 'PasswordException' ? 'locked' : 'malformed');
  }
}

/** `pictures`: for the program that reads scanned pages, and for no other. */
export async function openPdf(bytes: Uint8Array, into: Collector, pictures = false): Promise<{ readonly document: PDFDocumentProxy; readonly library: Library; readonly wire: Wire }> {
  const library = await import('pdfjs-dist/legacy/build/pdf.mjs') as unknown as Library;
  const { WorkerMessageHandler } = await import('pdfjs-dist/legacy/build/pdf.worker.mjs' as string) as { readonly WorkerMessageHandler: { initializeFromPort(port: unknown): void } };
  const wire = new Wire();
  const worker = new library.PDFWorker({ port: wire as never, verbosity: 0 });
  WorkerMessageHandler.initializeFromPort(wire);
  const document = await guarded(async () => library.getDocument({
    worker,
    data: pictures ? new Uint8Array(bytes) : withoutPictures(bytes), verbosity: 0, stopAtErrors: true, maxImageSize: pictures ? PICTURE_LIMITS.dots : MOST_DOTS, isEvalSupported: false, enableXfa: false, useWasm: false, useWorkerFetch: false, useSystemFonts: false, disableFontFace: true, fontExtraProperties: true, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, disableAutoFetch: true, disableStream: true, disableRange: true,
  } as Parameters<Library['getDocument']>[0]).promise);
  if (document.numPages > MOST_PAGES) throw refused('too_large');
  // Files within the file are what they are in every other format: there, and never opened.
  const files: unknown = await document.getAttachments().catch(() => undefined);
  into.hiddenParts += files instanceof Map ? files.size : typeof files === 'object' && files !== null ? Object.keys(files).length : 0;
  return { document, library, wire };
}
