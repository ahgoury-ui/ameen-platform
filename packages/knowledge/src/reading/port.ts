/**
 * What reading a document is. Documents are written by strangers, so whoever reads one may be led
 * astray by it, may never end, or may fall over. The server gives a reader that works in a process
 * of its own (decision 0081), and what comes back is data that nobody trusts: it is checked here
 * before anything is made of it.
 */
import type { TenantScope } from '@ameen/kernel';
import { MAX_PASSAGE, type Passage } from '../chunk.js';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { refusal } from '../common.js';
import { clean } from '../text/clean.js';
import type { Format } from './kinds.js';
import { isPlace } from './place.js';
import { READ_REFUSALS, isReadReason, type ReadReason } from './refused.js';

/** What a reader has to keep to. Everything here is known to the process that reads: nothing of the tenant is in it. */
export interface ReadLimits {
  readonly maxDocumentCharacters: number;
  readonly maxSourceCharacters: number;
  readonly maxSourcePassages: number;
}

export interface ReadRequest {
  readonly bytes: Uint8Array;
  readonly format: Format;
  /** The encoding an address named. A file that names none is UTF-8. */
  readonly charset?: string;
  readonly limits: ReadLimits;
}

export interface DocumentReader {
  /**
   * What the document holds, or why it is not read: `{ passages, … }` or `{ refused }`, to be given to
   * `checkRead`. The tenant is named so that turns can be shared out fairly, and for nothing else.
   * Rejects with a refusal of its own when reading was cut short or could not begin.
   */
  read(scope: TenantScope, request: ReadRequest): Promise<unknown>;
}

/** What was left out of a document or could not be told. Whoever approves its text is told each. */
export interface LeftOut {
  /** Parts no reader would have seen, and notes, comments and deleted text: they are never used. */
  readonly hiddenParts: number;
  /** What may hide text and could not be judged: hidden text may be among the passages. */
  readonly unreadStyles: number;
  readonly unseenCharacters: number;
  /** Pictures, drawings and pages without text. What is written in them was not read. */
  readonly pictures: number;
}

export interface DocumentRead extends LeftOut {
  readonly passages: readonly Passage[];
}

/** The longest line of headings a passage carries. */
const MAX_HEADING = 300;
const MEMBERS = ['heading', 'text', 'more', 'place'];
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** One passage as somebody else made it: by itself short, plain and without signs nobody sees. `undefined`: it is not usable. */
export function passageIn(value: unknown): Passage | undefined {
  if (!isRecord(value) || Object.keys(value).some((key) => !MEMBERS.includes(key))) return undefined;
  const { heading, text, more, place } = value;
  if (typeof heading !== 'string' || heading.length > MAX_HEADING || typeof text !== 'string' || text.trim() === '' || text.length > MAX_PASSAGE) return undefined;
  if ((more !== undefined && more !== true) || (place !== undefined && !isPlace(place)) || clean(heading).unseen + clean(text).unseen > 0) return undefined;
  return { heading, text, ...(more ? { more } : {}), ...(place === undefined ? {} : { place }) };
}

export const refusedReading = (reason: ReadReason): PlatformError => refusal(reason, READ_REFUSALS[reason]);
/** Too many documents wait to be read. */
export const readerBusy = (): PlatformError => refusal('reader_busy', 'too many documents are being read at this moment. Try again in a minute', ErrorCodes.CONFLICT);

/** Takes nothing on trust that a reader gives. Of a refusal only its name counts, because its words could be the document's. */
export function checkRead(value: unknown, limits: ReadLimits): DocumentRead {
  if (isRecord(value) && Object.keys(value).length === 1 && isReadReason(value['refused'])) throw refusedReading(value['refused']);
  if (!isRecord(value) || Object.keys(value).length !== 5) throw refusedReading('reading_failed');
  const { passages, hiddenParts, unreadStyles, unseenCharacters, pictures } = value;
  if (!Array.isArray(passages) || passages.length === 0 || passages.length > limits.maxSourcePassages || !isCount(hiddenParts) || !isCount(unreadStyles) || !isCount(unseenCharacters) || !isCount(pictures)) throw refusedReading('reading_failed');
  const sound = passages.map(passageIn).filter((passage) => passage !== undefined);
  if (sound.length !== passages.length) throw refusedReading('reading_failed');
  return { passages: sound, hiddenParts, unreadStyles, unseenCharacters, pictures };
}
