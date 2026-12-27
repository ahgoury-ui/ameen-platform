/** What reading a picture is, for the server that has it done and for whoever uses what comes back. That is data nobody trusts: it is checked here before anything is made of it. */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TenantScope } from '@ameen/kernel';
import { isRecord, refusedReading } from '../reading/port.js';
import { isReadReason } from '../reading/refused.js';
import { isClean } from '../text/clean.js';
import { FIGURE, FIGURE_CERTAINTY, NUMBER, WORD_CERTAINTY, type Part } from './judge.js';
import { PICTURE_LIMITS } from './picture.js';
import { SHOWN_SIDE, rowBytes, type Shown } from './shown.js';
import type { PictureLanguage, Scan, ScannedLine } from './scan.js';
import { MOST_LINES } from './scan.js';

export interface PictureReader {
  /** `page`: the bytes are a PDF, and this page of it is one picture. What the picture holds or why it is not read, to be given to `checkScan`. Rejects with a refusal of its own when reading was cut short or could not begin. */
  read(scope: TenantScope, bytes: Uint8Array, page?: number): Promise<unknown>;
  /** What the operator switched on. Without any no picture is read. */
  readonly languages: readonly PictureLanguage[];
}

const home = fileURLToPath(new URL('..', import.meta.url).href.replace(/\/(?:src|dist)\/$/, '/'));
/** The directory of a package, wherever the package manager put it. */
const homeOf = (file: string, within: RegExp): readonly string[] => {
  try {
    return [fileURLToPath(new URL('.', import.meta.resolve(file))).replace(within, '')];
  } catch {
    return [];
  }
};
/** Where a program that asks for the kernel by its name comes by: the name in `node_modules`, and what that name leads to. */
function kernelFiles(): readonly string[] {
  const [kernel] = homeOf('@ameen/kernel', /[\\/](?:src|dist)[\\/]?$/);
  if (!kernel) return [];
  const names: string[] = [];
  for (let at = home; dirname(at) !== at; at = dirname(at)) {
    const name = join(at, 'node_modules', '@ameen', 'kernel');
    if (existsSync(name)) names.push(name);
  }
  return [...names, join(kernel, 'package.json'), join(kernel, 'dist')];
}
export const PICTURE_ENTRY = join(home, 'dist', 'pictures', 'main.js');
/** Code and nothing else. The kernel is there for the digests of the files the reader works with. */
export const PICTURE_FILES: readonly string[] = Object.freeze([
  join(home, 'dist'), ...kernelFiles(), ...homeOf('onnxruntime-web/ort-wasm-simd-threaded.wasm', /[\\/]dist[\\/]?$/), ...homeOf('pdfjs-dist/package.json', /[\\/]$/),
]);

const [MOST_PARTS, MOST_SIGNS] = [20_000, 200];
/** The most bytes an answer has: every part is named by its members and has a word in it. */
export const MOST_SCAN_BYTES = 6 * 1024 * 1024;
const isWithin = (value: unknown, least: number, most: number): value is number => Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most;
const hasOnly = (value: Record<string, unknown>, names: readonly string[]): boolean => Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name));

function partIn(value: unknown): Part | undefined {
  if (!isRecord(value) || !hasOnly(value, ['kind', 'text', 'certainty', 'figure', 'from', 'to'])) return undefined;
  const { kind, text, certainty, figure, from, to } = value;
  const place = [from, to].every((side) => isWithin(side, -PICTURE_LIMITS.side, 2 * PICTURE_LIMITS.side));
  if (typeof text !== 'string' || text.length > MOST_SIGNS || !isClean(text) || /\s/u.test(text) || !isWithin(certainty, 0, 100) || typeof figure !== 'boolean' || !place) return undefined;
  const sound = kind === 'unread' ? text === '' : kind === 'figure' ? figure && certainty >= FIGURE_CERTAINTY && FIGURE.test(text) : kind === 'word' && !figure && text !== '' && certainty >= WORD_CERTAINTY && !NUMBER.test(text);
  return sound ? { kind: kind as Part['kind'], text, certainty, figure, from: from as number, to: to as number } : undefined;
}

function lineIn(value: unknown, width: number, height: number): ScannedLine | undefined {
  if (!isRecord(value) || !hasOnly(value, ['row', 'box', 'rightToLeft', 'parts'])) return undefined;
  const { row, box, rightToLeft, parts } = value;
  if (!isWithin(row, 0, MOST_LINES) || !Array.isArray(box) || box.length !== 4 || !box.every((side, at) => isWithin(side, 0, at % 2 === 0 ? width : height)) || typeof rightToLeft !== 'boolean' || !Array.isArray(parts) || parts.length === 0 || parts.length > MOST_PARTS) return undefined;
  const sound = parts.map(partIn);
  return sound.includes(undefined) ? undefined : { row, box: box as unknown as ScannedLine['box'], rightToLeft, parts: sound as Part[] };
}

/** Shades alone: whatever they are, they are a picture and nothing else. */
function shownIn(value: unknown, width: number, height: number): Shown | undefined {
  if (!isRecord(value) || !hasOnly(value, ['wide', 'high', 'shades'])) return undefined;
  const { wide, high, shades } = value;
  if (!isWithin(wide, 1, SHOWN_SIDE) || !isWithin(high, 1, SHOWN_SIDE) || Math.abs(wide / width - high / height) > 2 / Math.min(width, height) || typeof shades !== 'string') return undefined;
  const size = rowBytes(wide) * high;
  return shades.length === 4 * Math.ceil(size / 3) && Buffer.from(shades, 'base64').length === size ? { wide, high, shades } : undefined;
}

/** Takes nothing on trust. A word with a number in it is never a word: it would be told without a person having confirmed it. */
export function checkScan(value: unknown): Scan {
  if (isRecord(value) && Object.keys(value).length === 1 && isReadReason(value['refused'])) throw refusedReading(value['refused']);
  if (!isRecord(value) || !hasOnly(value, ['width', 'height', 'lines', 'shown'])) throw refusedReading('reading_failed');
  const { width, height, lines } = value;
  if (!isWithin(width, 1, PICTURE_LIMITS.side) || !isWithin(height, 1, PICTURE_LIMITS.side) || !Array.isArray(lines) || lines.length === 0 || lines.length > MOST_LINES) throw refusedReading('reading_failed');
  const [sound, shown] = [lines.map((line) => lineIn(line, width, height)), shownIn(value['shown'], width, height)];
  const inOrder = (sound as (ScannedLine | undefined)[]).every((line, at) => at === 0 || (line?.row ?? 0) >= (sound[at - 1]?.row ?? 0));
  if (!shown || !inOrder || sound.includes(undefined) || (sound as ScannedLine[]).reduce((sum, { parts }) => sum + parts.length, 0) > MOST_PARTS) throw refusedReading('reading_failed');
  return { width, height, lines: sound as ScannedLine[], shown };
}
