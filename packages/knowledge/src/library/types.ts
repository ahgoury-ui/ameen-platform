/** What the library holds about a source. The text of a version lies beside it, as one blob. */
import type { ActorRef, IsoTimestamp, JsonValue, Locale } from '@ameen/kernel';
import type { Format } from '../extract/index.js';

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
    /** What happens to text that changed: a person looks at it first, or it is used at once. */
    readonly onChange: 'review' | 'use';
  };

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
  /** An address that was named and has not been read yet. */
  readonly wanted: { readonly terms: Terms; readonly by: ActorRef } | null;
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
export const vectorId = (source: string, version: string, passage: number): string => `${source}/${version}/${passage}`;
export const asJson = (value: unknown): Record<string, JsonValue> => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
