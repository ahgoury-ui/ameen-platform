/** What the library holds about a source. The text of a version lies beside it, as one blob. */
import type { ActorRef, IsoTimestamp, JsonValue, Locale } from '@ameen/kernel';
import type { Format } from '../reading/kinds.js';

/** What a person decides about a source. It belongs to a version, so that text and terms change together. */
export interface Terms {
  readonly title: string;
  readonly locale: Locale;
  /** Who may find it: a caller with one of these labels. Empty: everybody. */
  readonly labels: readonly string[];
  /** From this time on it is not used any more. */
  readonly expiresAt: IsoTimestamp | null;
  readonly origin: Origin;
}

export type Origin =
  | { readonly kind: 'file'; readonly name: string }
  | {
    readonly kind: 'url'; readonly url: string;
    /** How often the address is asked again. `null`: only when somebody asks for it. */
    readonly refreshHours: number | null;
  };

/** What of a version was read from pictures. */
export interface Scanned {
  /** What the original and what was read of it are kept under. `null`: it came with a bundle, which has the text alone. */
  readonly file: string | null;
  /** What all of that takes in the store. */
  readonly bytes: number;
  readonly pages: readonly number[];
  /** Pages that are pictures and could not be read: whoever approves is told. */
  readonly notRead: readonly number[];
  readonly figures: number;
  /** Figures nobody has compared with the picture yet. While there are any, the version cannot be used. */
  readonly open: number;
  /** Those a person found to be right, and those found to be wrong, which are not told. */
  readonly confirmed: readonly string[];
  readonly struck: readonly string[];
}

/** A file whose pages are still to be read as pictures. */
export interface ScanFile {
  readonly name: string;
  /** What it takes in the store, with room for the pages that are still to come. */
  readonly bytes: number;
  readonly format: Format;
  readonly pages: readonly number[];
}

export interface Version {
  /** Of its text and what is indexed with it: the same content has the same name. */
  readonly id: string;
  readonly terms: Terms;
  readonly format: Format;
  readonly passages: number;
  readonly characters: number;
  /** Parts of the document no reader would have seen. They were left out. */
  readonly hiddenParts: number;
  /** Style sheets and rules that may hide more of it and could not be read. */
  readonly unreadStyles: number;
  readonly unseenCharacters: number;
  /** Pictures and pages without text, where there are any: what is written in them was not read. */
  readonly pictures?: number;
  /** Where any of it was read from pictures. */
  readonly scanned?: Scanned;
  /** When its text was last known to be what the origin says. */
  readonly checkedAt: IsoTimestamp;
  readonly addedAt: IsoTimestamp;
  readonly addedBy: ActorRef;
}

export interface Attempt {
  readonly at: IsoTimestamp;
  readonly outcome: 'changed' | 'unchanged' | 'failed';
  /** Why it failed, for the staff. Never what the address answered. */
  readonly reason?: string;
}

/** The vectors that belong to the version in use. Never mixed: each model has a collection of its own. */
export interface Embedded {
  readonly version: string;
  readonly collection: string;
  readonly model: string;
}

export interface SourceRecord {
  readonly id: string;
  readonly state: 'new' | 'active' | 'withdrawn';
  /** What answers are taken from. */
  readonly active: Version | null;
  /** What waits for a second person. */
  readonly waiting: Version | null;
  /** An address that was named, or a file with pictures (`file`), and has not been read yet. */
  readonly wanted: { readonly terms: Terms; readonly by: ActorRef; readonly file?: ScanFile } | null;
  readonly attempt: Attempt | null;
  readonly embedded: Embedded | null;
  /** Why the version in use has no vectors, where that did not work. */
  readonly embedding: { readonly at: IsoTimestamp; readonly reason: string } | null;
  readonly changedAt: IsoTimestamp;
}

export interface Stored {
  readonly record: SourceRecord;
  /** Of the stored document, for a change over exactly this state. */
  readonly revision: number;
}

export const SOURCES = 'knowledge.sources';
export const ANSWERS = 'knowledge.answers';
/** Versions whose vectors are being made: written before the first of them and removed when it is settled what becomes of them, so that what a stopped node left is found. */
export const INDEXING = 'knowledge.indexing';
export const KNOWLEDGE_QUEUE = 'knowledge';
export const VECTORS = 'knowledge.vectors.';
export const PUBLIC = 'public';

/** The name under which vectors of these labels are searched. Labels hold no `|`. */
export const audienceOf = (labels: readonly string[]): string => (labels.length === 0 ? PUBLIC : `of|${[...labels].sort().join('|')}`);
export const maySee = (labels: readonly string[], caller: ReadonlySet<string>): boolean => labels.length === 0 || labels.some((label) => caller.has(label));
export const isExpired = (expiresAt: IsoTimestamp | null, now: number): boolean => expiresAt !== null && Date.parse(expiresAt) <= now;
export const blobKey = (source: string, version: string): string => `knowledge/${source}/${version}`;
/** Of a file whose pages are pictures: the original, what was read of it, and the pages as they are shown. */
export const partKey = (source: string, file: string, part: string): string => `${blobKey(source, file)}/${part}`;
export const vectorId = (source: string, version: string, passage: number): string => `${source}/${version}/${passage}`;
export const asJson = (value: unknown): Record<string, JsonValue> => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
