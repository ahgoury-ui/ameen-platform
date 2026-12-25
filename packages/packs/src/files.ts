/**
 * The files of a pack, read once into memory. What is signed is what was read here and what is
 * parsed afterwards, so a file that changes on disk in between changes nothing. The set is closed:
 * a link, a directory of another name, or a file of a kind a pack does not have is refused.
 */
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorCodes, PlatformError } from './kernel.js';

/** Text by path relative to the pack, with forward slashes. Lines end with a line feed. */
export type PackFiles = ReadonlyMap<string, string>;

export const SIGNATURE_FILE = 'signature.json';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const KINDS = /\.(json|jsonl|ts|md)$/;
const MAX_FILES = 512;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 6;

const refused = (detail: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `pack files: ${detail}`);

/**
 * The content that is signed and used: a carriage return before a line feed is left out, so a
 * checkout with either line ending is the same pack. Anything else counts, byte for byte.
 */
export function normalise(bytes: Uint8Array, path: string): string {
  let text: string;
  try {
    // A byte order mark is kept, and so refused by the JSON parser and counted by the digest.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw refused(`${path} is not UTF-8 text`);
  }
  return text.replaceAll('\r\n', '\n');
}

export async function readPackFiles(directory: string): Promise<PackFiles> {
  const files = new Map<string, string>();
  let total = 0;
  const visit = async (below: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) throw refused(`${below} is nested too deep`);
    for (const name of (await readdir(join(directory, below))).sort()) {
      const path = below === '' ? name : `${below}/${name}`;
      if (!NAME.test(name)) throw refused(`${path} is not a usable name`);
      const about = await lstat(join(directory, path));
      if (about.isDirectory()) {
        await visit(path, depth + 1);
        continue;
      }
      if (!about.isFile()) throw refused(`${path} is neither a file nor a directory`);
      if (!KINDS.test(name)) throw refused(`${path} is not a kind of file a pack has`);
      total += about.size;
      if (about.size > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES || files.size >= MAX_FILES) throw refused(`${path} is over the size limits of a pack`);
      files.set(path, normalise(await readFile(join(directory, path)), path));
    }
  };
  try {
    await visit('', 0);
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the files of a pack cannot be read', { cause: error });
  }
  return files;
}
