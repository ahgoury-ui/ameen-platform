/**
 * Finding passages for a question. What the caller may see is decided first, from the stored
 * records as they are now: only sources in use that have not run out and whose labels the caller
 * has. Nothing else is opened, counted or asked for, by words and by meaning alike, so a caller
 * without a label gets the same answer as if the source did not exist.
 */
import { type Citation, type Clock, type ModelPort, type RetrievalQuery, type RetrievedPassage, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { Passage } from '../chunk.js';
import type { Shelf } from '../library/shelf.js';
import { VECTORS, audienceOf, isExpired, maySee, type SourceRecord, type Version } from '../library/types.js';
import { askedIn } from '../text/asked.js';
import { Guesses } from '../text/near.js';
import { foldedWords } from '../text/words.js';
import { sameWith } from '../text/same.js';
import { Pace, type GiveWay, type MayCallModel, type WordsOf } from '../common.js';
import { byWords, together, type Nearness, type Seen } from './rank.js';
import type { Segments } from './segment.js';
import { Work } from './work.js';

export interface SearchParts {
  readonly storage: StoragePort;
  readonly shelf: Shelf;
  readonly segments: Segments;
  readonly model: Pick<ModelPort, 'embed'>;
  readonly crypto: { readonly nameOf: (value: unknown) => string };
  readonly clock: Clock;
  /** What nearness is worth, by the name of the embedding model. */
  readonly nearness: Readonly<Record<string, Nearness>>;
  readonly embedTimeoutMs: number;
  /** Whether a model may be called for this tenant at this moment. */
  readonly mayCallModel: MayCallModel;
  readonly wordsOf: WordsOf;
  readonly giveWay?: GiveWay;
  /** A source in use whose vectors are of another model than questions get now. */
  readonly onOtherModel: (scope: TenantScope, sources: readonly string[]) => Promise<void>;
}

interface InUse {
  readonly record: SourceRecord;
  readonly version: Version;
}

const MAX_QUESTION = 2000;
const MAX_TOP = 20;
/** Vectors of versions that were just replaced may still be among the nearest. */
const SPARE = 4;

export const keyOf = (source: string, version: string): string => `${source}/${version}`;
/** One collection for each model and length of vector. */
export const collectionOf = (nameOf: (value: unknown) => string, model: string, length: number): string => `${VECTORS}${nameOf([model, length])}`;

export function inUse(records: readonly SourceRecord[], now: number): InUse[] {
  return records.flatMap((record) => (record.state === 'active' && record.active && !isExpired(record.active.terms.expiresAt, now) ? [{ record, version: record.active }] : []));
}

export class Search {
  constructor(private readonly parts: SearchParts) {}

  async retrieve(scope: TenantScope, query: RetrievalQuery): Promise<readonly RetrievedPassage[]> {
    const { segments, nearness, shelf } = this.parts;
    const text = query.text.slice(0, MAX_QUESTION);
    const most = Math.min(MAX_TOP, Math.max(1, Math.trunc(query.topK)));
    const { using, visible } = await this.#visible(scope, query.accessLabels);
    segments.keepOnly(scope.tenantId, new Set(using.map(({ record, version }) => keyOf(record.id, version.id))));
    if (visible.length === 0 || foldedWords(text).length === 0) return [];
    const same = sameWith(await this.parts.wordsOf(scope));
    const seen: Seen[] = [];
    for (const { record, version } of visible) {
      const segment = await segments.get(scope, record.id, version.id, same, () => shelf.read(scope, record.id, version.id));
      // A version whose text was removed this moment is one that was replaced or withdrawn.
      if (segment) seen.push({ key: keyOf(record.id, version.id), segment });
    }
    // Only what this caller may see is a word a mistake can be meant for.
    const known = (term: string): boolean => same.terms.has(term) || seen.some(({ segment }) => segment.terms.has(term));
    const guesses = new Guesses([...seen.map(({ segment }) => segment.vocabulary), same.vocabulary]);
    const parts = askedIn(text, same, (term, word) => (known(term) ? undefined : guesses.of(term, word)));
    const words = await byWords(parts, seen, new Work(new Pace(this.parts.giveWay)));
    const { near, model } = await this.#byMeaning(scope, { ...query, text }, visible, most);
    const byKey = new Map(visible.map((one) => [keyOf(one.record.id, one.version.id), one]));
    const contents = new Map(seen.map(({ key, segment }) => [key, segment.content]));
    return together(words, near, model === undefined ? undefined : nearness[model], most).flatMap(({ key, passage, score }) => {
      const [one, content] = [byKey.get(key), contents.get(key)];
      const found = content?.passages[passage];
      return one && found ? [{ text: found.text, ...(found.heading === '' ? {} : { heading: found.heading }), ...(found.more ? { more: true as const } : {}), score: Math.min(1, score), citation: citationOf(one, passage, found) }] : [];
    });
  }

  /** Whether there is anything at all this caller may be answered from. */
  async covers(scope: TenantScope, labels: readonly string[]): Promise<boolean> {
    return (await this.#visible(scope, labels)).visible.length > 0;
  }

  async #visible(scope: TenantScope, labels: readonly string[]): Promise<{ readonly using: readonly InUse[]; readonly visible: readonly InUse[] }> {
    const using = inUse(await this.parts.shelf.all(scope), this.parts.clock.now());
    const caller = new Set(labels);
    return { using, visible: using.filter(({ version }) => maySee(version.terms.labels, caller)) };
  }

  /** Nearness by passage. The question goes to a model only when there is something to compare it with; when that is refused or fails, words alone decide. */
  async #byMeaning(scope: TenantScope, { text, wordsOnly = false, personalValues = [] }: RetrievalQuery, visible: readonly InUse[], most: number): Promise<{ readonly near: ReadonlyMap<string, number>; readonly model?: string }> {
    const near = new Map<string, number>();
    const embedded = visible.filter(({ record, version }) => record.embedded?.version === version.id);
    if (embedded.length === 0 || wordsOnly) return { near };
    try {
      if (!(await this.parts.mayCallModel(scope))) return { near };
      const { vectors: [vector], route } = await this.parts.model.embed(scope, { texts: [text], personalValues, timeoutMs: this.parts.embedTimeoutMs });
      if (!vector) return { near };
      const collection = collectionOf(this.parts.crypto.nameOf, route.modelRef, vector.length);
      const other = embedded.filter(({ record }) => record.embedded?.collection !== collection);
      if (other.length > 0) await this.parts.onOtherModel(scope, other.map(({ record }) => record.id));
      const same = new Map(embedded.filter((one) => !other.includes(one)).map(({ record, version }) => [keyOf(record.id, version.id), version]));
      const audiences = [...new Set([...same.values()].map(({ terms }) => audienceOf(terms.labels)))];
      for (const audience of audiences) {
        const matches = await this.parts.storage.vectors.query(scope, collection, { vector, topK: most * SPARE, filter: { audience } });
        for (const { id, score } of matches) {
          const at = id.lastIndexOf('/');
          if (same.has(id.slice(0, at))) near.set(`${id.slice(0, at)}#${id.slice(at + 1)}`, score);
        }
      }
      return { near, model: route.modelRef };
    } catch {
      return { near: new Map() };
    }
  }
}

function citationOf({ record, version }: InUse, passage: number, { text, place, certainty }: Passage): Citation {
  const { terms, checkedAt } = version;
  return {
    id: `knowledge:${record.id}:${version.id}:${passage}`, kind: 'knowledge', sourceId: record.id, title: terms.title, snippet: text.length > 200 ? `${text.slice(0, 199)}…` : text, retrievedAt: checkedAt,
    ...(place ? { place } : {}), ...(certainty === undefined ? {} : { pictureCertainty: certainty }),
    ...(terms.origin.kind === 'url' ? { uri: terms.origin.url } : {}),
  };
}

