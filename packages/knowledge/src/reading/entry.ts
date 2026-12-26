/** Where the program is that reads documents in a process of its own, and which files that process has to open. */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Compiled code in both cases: a process that may open next to nothing cannot compile its own.
const home = fileURLToPath(new URL('..', import.meta.url).href.replace(/\/(?:src|dist)\/$/, '/'));

export const READER_ENTRY = join(home, 'dist', 'reading', 'main.js');
/** Directories, with everything in them. */
export const READER_FILES: readonly string[] = Object.freeze([join(home, 'dist'), ...pdfHome()]);

/** The library for PDF, wherever the package manager put it. */
function pdfHome(): readonly string[] {
  try {
    return [fileURLToPath(new URL('.', import.meta.resolve('pdfjs-dist/package.json')))];
  } catch {
    return [];
  }
}
