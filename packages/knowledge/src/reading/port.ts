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
import { Pace, type GiveWay } from '../pace.js';
import { isClean } from '../text/clean.js';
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
  /** Whether a document of this tenant would be taken now, if only to wait for its turn. Asked before a page is fetched, so that nobody's server is asked for what cannot be read. */
  hasRoom?(scope: TenantScope): boolean;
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
  /** Pages of a PDF that are pictures and have no text. Each is among `pictures` too. Where there are none it is left out, and only where there are some may there be no passage. */
  readonly scans?: readonly number[];
}

/** Pages from the first to the last, each once. A document may have 5000. */
const isScans = (value: unknown): value is readonly number[] => Array.isArray(value) && value.length > 0 && value.length <= 5000 && value.every((page, at) => isCount(page) && page > (at === 0 ? 0 : (value[at - 1] as number)));

/** The longest line of headings a passage carries. */
const MAX_HEADING = 300;
const MEMBERS = ['heading', 'text', 'more', 'place', 'certainty'];
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** One passage as somebody else made it: by itself short, plain and without signs nobody sees. `undefined`: it is not usable. */
export function passageIn(value: unknown): Passage | undefined {
  if (!isRecord(value) || Object.keys(value).some((key) => !MEMBERS.includes(key))) return undefined;
  const { heading, text, more, place, certainty } = value;
  if (typeof heading !== 'string' || heading.length > MAX_HEADING || typeof text !== 'string' || text.trim() === '' || text.length > MAX_PASSAGE) return undefined;
  if ((more !== undefined && more !== true) || (place !== undefined && !isPlace(place)) || (certainty !== undefined && !(isCount(certainty) && certainty <= 100)) || !isClean(heading) || !isClean(text)) return undefined;
  return { heading, text, ...(more ? { more } : {}), ...(place === undefined ? {} : { place }), ...(certainty === undefined ? {} : { certainty: certainty as number }) };
}

export const refusedReading = (reason: ReadReason): PlatformError => refusal(reason, READ_REFUSALS[reason]);
/** Too many documents wait to be read. */
export const readerBusy = (): PlatformError => refusal('reader_busy', 'too many documents are being read at this moment. Try again in a minute', ErrorCodes.CONFLICT);
/** Nothing is wrong with the document: this server could not have it read. */
export const readerUnavailable = (): PlatformError => refusal('reader_unavailable', 'the server cannot read documents at this moment. Nothing is wrong with yours. Try again later, and tell the operator if it stays so', ErrorCodes.CONFLICT);

/** Takes nothing on trust that a reader gives. Of a refusal only its name counts, because its words could be the document's. Sizes are looked at before signs, and others get a turn in between. */
export async function checkRead(value: unknown, limits: ReadLimits, giveWay?: GiveWay): Promise<DocumentRead> {
  if (isRecord(value) && Object.keys(value).length === 1 && isReadReason(value['refused'])) throw refusedReading(value['refused']);
  if (!isRecord(value) || Object.keys(value).length !== (Object.hasOwn(value, 'scans') ? 6 : 5)) throw refusedReading('reading_failed');
  const { scans, passages, hiddenParts, unreadStyles, unseenCharacters, pictures } = value;
  if (!Array.isArray(passages) || (scans === undefined ? passages.length === 0 : !isScans(scans)) || passages.length > limits.maxSourcePassages || !isCount(hiddenParts) || !isCount(unreadStyles) || !isCount(unseenCharacters) || !isCount(pictures)) throw refusedReading('reading_failed');
  let characters = 0;
  for (const passage of passages as readonly unknown[]) characters += isRecord(passage) && typeof passage['text'] === 'string' ? passage['text'].length : 0;
  if (characters > limits.maxSourceCharacters) throw refusedReading('reading_failed');
  const [sound, pace]: [Passage[], Pace] = [[], new Pace(giveWay)];
  for (const given of passages) {
    const passage = passageIn(given);
    // Certainty is for what was read from pictures, and this reader reads none.
    if (!passage || passage.certainty !== undefined) throw refusedReading('reading_failed');
    sound.push(passage);
    if (pace.due(passage.heading.length + passage.text.length)) await pace.rest();
  }
  return { passages: sound, hiddenParts, unreadStyles, unseenCharacters, pictures, ...(scans === undefined ? {} : { scans: scans as readonly number[] }) };
}
