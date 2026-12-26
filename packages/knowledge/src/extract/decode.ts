/** From bytes to text. An encoding is the one that is declared, and otherwise UTF-8; it is never guessed. */
import { refused } from '../reading/refused.js';

const KNOWN: Readonly<Record<string, string>> = {
  'utf-8': 'utf-8', utf8: 'utf-8', 'us-ascii': 'utf-8', ascii: 'utf-8', 'utf-16': 'utf-16le', 'utf-16le': 'utf-16le', 'utf-16be': 'utf-16be', 'iso-8859-1': 'windows-1252', latin1: 'windows-1252', 'windows-1252': 'windows-1252', 'iso-8859-6': 'iso-8859-6', 'windows-1256': 'windows-1256',
};

/** Begins like a file of another kind, whatever it is called. */
const BINARY: readonly (readonly [string, string])[] = [['%PDF-', 'a PDF file'], ['PK\u0003\u0004', 'a Word file or another packed file'], ['\u00d0\u00cf\u0011\u00e0', 'an old Office file'], ['{\\rtf', 'an RTF file']];

export function assertText(start: string): void {
  const found = BINARY.find(([sign]) => start.trimStart().startsWith(sign));
  if (found) throw refused('format_unsupported', `this is ${found[1]}: only text, Markdown, HTML, JSON and CSV can be read. Save it as one of these`);
}

const byMark = (bytes: Uint8Array): string | undefined => {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  return bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : undefined;
};

/** `charset`: what the answer's content type says. */
export function decodeBytes(bytes: Uint8Array, charset?: string): string {
  const start = Buffer.from(bytes.subarray(0, 4096)).toString('latin1');
  assertText(start.slice(0, 64));
  const declared = charset ?? /<meta[^>]{0,200}?charset\s{0,8}=\s{0,8}["']?([A-Za-z0-9_-]{1,32})/i.exec(start)?.[1] ?? 'utf-8';
  const name = byMark(bytes) ?? KNOWN[declared.toLowerCase()];
  if (name === undefined) throw refused('encoding_unknown', 'the encoding this document names is not one that can be read. Save it as UTF-8');
  try {
    return assertDecoded(new TextDecoder(name, { fatal: true }).decode(bytes));
  } catch {
    throw refused('encoding_broken', 'the document is not written in the encoding it names. Save it as UTF-8');
  }
}

/** Refuses a text that lost characters on its way, or that is no text. */
export function assertDecoded(text: string): string {
  assertText(text.slice(0, 64));
  if (text.includes('\u0000') || text.includes('\ufffd') || !text.isWellFormed()) throw refused('encoding_broken', 'the document is not readable text. Save it as UTF-8');
  return text;
}
