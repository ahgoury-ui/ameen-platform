/**
 * The stored sources of a tenant, their texts and vectors. The record of a source names the version
 * in use, and it is written last and over the state it was read in: whoever reads the record sees
 * a whole version or the one before it, on every node.
 */
import { ErrorCodes, PlatformError, canonicalJson, type CryptoRegistry, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { Passage } from '../chunk.js';
import { refusal } from '../common.js';
import { withoutChoice } from './terms.js';
import { INDEXING, SOURCES, VECTORS, blobKey, partKey, vectorId, type SourceRecord, type Stored, type Terms } from './types.js';

export interface Content {
  readonly title: string;
  readonly passages: readonly Passage[];
}

/** A version whose vectors are made. */
interface Indexed {
  readonly source: string;
  readonly version: string;
}

const TRIES = 6;
const VECTORS_AT_ONCE = 500;

/** A record as it is stored, without what sources do not say any more. */
function recordIn(value: unknown): SourceRecord {
  const record = value as SourceRecord;
  const read = <T extends { readonly terms: Terms } | null>(one: T): T => one && { ...one, terms: { ...one.terms, origin: withoutChoice(one.terms.origin) } };
  return { ...record, active: read(record.active), waiting: read(record.waiting), wanted: read(record.wanted) };
}

export class Shelf {
  constructor(private readonly storage: StoragePort, private readonly crypto: CryptoRegistry) {}

  /** The name of a content: letters and digits of its digest. */
  nameOf(value: unknown): string {
    return this.crypto.hash('sha-256', canonicalJson(value)).value.replace(/[-_]/g, '0').slice(0, 24);
  }

  nameOfBytes(bytes: Uint8Array): string {
    return this.crypto.hash('sha-256', bytes).value;
  }

  async get(scope: TenantScope, id: string): Promise<Stored | undefined> {
    const found = await this.storage.documents.get(scope, SOURCES, id);
    return found && { record: recordIn(found.value), revision: found.version };
  }

  async need(scope: TenantScope, id: string): Promise<Stored> {
    const found = await this.get(scope, id);
    if (!found) throw refusal('unknown_source', 'there is no such source', ErrorCodes.NOT_FOUND);
    return found;
  }

  async all(scope: TenantScope): Promise<readonly SourceRecord[]> {
    const records: SourceRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.storage.documents.query(scope, SOURCES, { limit: 500, ...(cursor === undefined ? {} : { cursor }) });
      records.push(...page.items.map(({ value }) => recordIn(value)));
      cursor = page.cursor;
    } while (cursor !== undefined);
    return records;
  }

  async put(scope: TenantScope, record: SourceRecord, revision: number): Promise<void> {
    await this.storage.documents.put(scope, SOURCES, record.id, JSON.parse(JSON.stringify(record)) as never, { ifVersion: revision });
  }

  /** Changes a source over its present state, again when somebody else was faster. `undefined`: nothing to change. */
  async change(scope: TenantScope, id: string, next: (record: SourceRecord) => SourceRecord | undefined): Promise<SourceRecord> {
    for (let tries = 1; ; tries += 1) {
      const { record, revision } = await this.need(scope, id);
      const changed = next(record);
      if (!changed) return record;
      try {
        await this.put(scope, changed, revision);
        return changed;
      } catch (error) {
        if (!(error instanceof PlatformError) || error.code !== ErrorCodes.CONFLICT || tries === TRIES) throw error;
      }
    }
  }

  async forgetRecord(scope: TenantScope, id: string, revision: number): Promise<void> {
    await this.storage.documents.delete(scope, SOURCES, id, { ifVersion: revision });
  }

  async write(scope: TenantScope, source: string, version: string, content: Content): Promise<void> {
    await this.storage.blobs.put(scope, blobKey(source, version), new TextEncoder().encode(JSON.stringify(content)), { contentType: 'application/json' });
  }

  async read(scope: TenantScope, source: string, version: string): Promise<Content | undefined> {
    const found = await this.storage.blobs.get(scope, blobKey(source, version));
    return found && (JSON.parse(new TextDecoder().decode(found.bytes)) as Content);
  }

  async writePart(scope: TenantScope, source: string, file: string, part: string, value: Uint8Array | object): Promise<void> {
    const isBytes = value instanceof Uint8Array;
    await this.storage.blobs.put(scope, partKey(source, file, part), isBytes ? value : new TextEncoder().encode(JSON.stringify(value)), { contentType: isBytes ? 'application/octet-stream' : 'application/json' });
  }

  async readPart(scope: TenantScope, source: string, file: string, part: string): Promise<Uint8Array | undefined> {
    return (await this.storage.blobs.get(scope, partKey(source, file, part)))?.bytes;
  }

  /** The bytes of all parts of a file. */
  async bytesOf(scope: TenantScope, source: string, file: string): Promise<number> {
    let [bytes, cursor]: [number, string | undefined] = [0, undefined];
    do {
      const page: Awaited<ReturnType<StoragePort['blobs']['list']>> = await this.storage.blobs.list(scope, { prefix: `${blobKey(source, file)}/`, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
      bytes += page.items.reduce((sum, { size }) => sum + size, 0);
      cursor = page.cursor;
    } while (cursor !== undefined);
    return bytes;
  }

  /** The keys of one source that its record names: its versions, and the files they were read from. */
  static namesOf({ active, waiting, wanted }: SourceRecord): readonly string[] {
    return [active?.id, active?.scanned?.file, waiting?.id, waiting?.scanned?.file, wanted?.file?.name].filter((name) => typeof name === 'string');
  }

  async #dropParts(scope: TenantScope, source: string, name: string): Promise<void> {
    for (;;) {
      const { items } = await this.storage.blobs.list(scope, { prefix: `${blobKey(source, name)}/`, limit: 200 });
      if (items.length === 0) return;
      for (const { key } of items) await this.storage.blobs.delete(scope, key);
    }
  }

  /** Every collection of vectors this tenant has here: one for each model that was in use. */
  async collections(scope: TenantScope): Promise<readonly string[]> {
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const page: Awaited<ReturnType<StoragePort['holdings']['list']>> = await this.storage.holdings.list(scope, 'vectors', { prefix: VECTORS, limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      names.push(...page.items);
      cursor = page.cursor;
    } while (cursor !== undefined);
    return names;
  }

  /** Removes the vectors of a version, everywhere but in `except`. */
  async dropVectors(scope: TenantScope, source: string, version: string, passages: number, except?: string): Promise<void> {
    for (const collection of await this.collections(scope)) {
      if (collection === except) continue;
      for (let from = 0; from < passages; from += VECTORS_AT_ONCE) {
        await this.storage.vectors.delete(scope, collection, Array.from({ length: Math.min(VECTORS_AT_ONCE, passages - from) }, (_, index) => vectorId(source, version, from + index)));
      }
    }
  }

  /** Removes the text and the vectors of versions the record of the source does not name any more. */
  async discard(scope: TenantScope, source: string, versions: readonly { readonly id: string; readonly passages: number; readonly scanned?: { readonly file: string | null } }[]): Promise<void> {
    const record = (await this.get(scope, source))?.record;
    const named = record ? Shelf.namesOf(record) : [];
    for (const { id, passages, scanned } of versions) {
      if (scanned?.file && !named.includes(scanned.file)) await this.#dropParts(scope, source, scanned.file);
      if (named.includes(id)) continue;
      // The vectors go first: the text is what says how many there are.
      await this.dropVectors(scope, source, id, passages);
      await this.#dropParts(scope, source, id);
      await this.storage.blobs.delete(scope, blobKey(source, id));
    }
  }

  /** Says that vectors of a version are about to be made. */
  async markIndexing(scope: TenantScope, { source, version }: Indexed, passages: number, at: string): Promise<void> {
    await this.storage.documents.put(scope, INDEXING, `${source}.${version}`, { source, version, passages, at });
  }

  /** Removes every vector of a version but those its record names, and with them the note that they were being made. */
  async settleIndexing(scope: TenantScope, { source, version }: Indexed, passages: number): Promise<void> {
    const record = (await this.get(scope, source))?.record;
    const embedded = record?.active?.id === version && record.embedded?.version === version ? record.embedded.collection : undefined;
    await this.dropVectors(scope, source, version, passages, embedded);
    await this.storage.documents.delete(scope, INDEXING, `${source}.${version}`);
  }

  /** The same for what a node left that stopped while it made vectors. */
  async sweepIndexing(scope: TenantScope, now: number, graceMs: number): Promise<void> {
    let cursor: string | undefined;
    do {
      const page: Awaited<ReturnType<StoragePort['documents']['query']>> = await this.storage.documents.query(scope, INDEXING, { limit: 200, ...(cursor === undefined ? {} : { cursor }) });
      cursor = page.cursor;
      for (const { value } of page.items) {
        const { source, version, passages, at } = value as unknown as Indexed & { readonly passages: number; readonly at: string };
        if (Date.parse(at) + graceMs <= now) await this.settleIndexing(scope, { source, version }, passages);
      }
    } while (cursor !== undefined);
  }

  /**
   * Removes the texts and vectors no record names any more. A text that is younger than `graceMs`
   * may belong to a version whose record is being written.
   */
  async sweep(scope: TenantScope, now: number, graceMs: number): Promise<number> {
    let [removed, cursor]: [number, string | undefined] = [0, undefined];
    do {
      const page: Awaited<ReturnType<StoragePort['blobs']['list']>> = await this.storage.blobs.list(scope, { prefix: 'knowledge/', limit: 200, ...(cursor === undefined ? {} : { cursor }) });
      cursor = page.cursor;
      const stale = page.items.filter(({ createdAt }) => Date.parse(createdAt) + graceMs <= now);
      if (stale.length === 0) continue;
      const kept = new Set((await this.all(scope)).flatMap((record) => Shelf.namesOf(record).map((name) => blobKey(record.id, name))));
      for (const { key } of stale) {
        const [, source = '', version = ''] = key.split('/');
        if (kept.has(blobKey(source, version))) continue;
        // Of a file with pages there are several, and with the first of them all are gone.
        const content = key === blobKey(source, version) ? await this.read(scope, source, version) : undefined;
        await this.discard(scope, source, [{ id: version, passages: content?.passages.length ?? 0 }]);
        removed += 1;
      }
    } while (cursor !== undefined);
    return removed;
  }
}
