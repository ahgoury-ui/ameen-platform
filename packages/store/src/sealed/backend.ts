/**
 * Seals what a backend is given and opens what it returns. It sits between the front, which has
 * checked the scope and every argument, and the backend, which keeps rows: so every limit and
 * every comparison is that of the readable value, and no caller of the store takes part.
 * What stays readable and why: decision 0117.
 */
import { ErrorCodes, PlatformError, type Clock, type TenantId } from '@ameen/kernel';
import type { Backend, BlobBackend, DocumentBackend, DocumentSearch, EventBackend, JobBackend, JobRow, KvBackend, PlatformBackend } from '../backend.js';
import { invalid } from '../front/checks.js';
import { encodeField } from '../front/fields.js';
import { decodeText } from '../front/text.js';
import { BYTES_MARK, TEXT_MARK, openBytes, openText, sealBytes, sealText } from './envelope.js';
import { KEYS_NAMESPACE, Keyrings, type SealingOptions, type SealingPlan } from './keyrings.js';
import { UnknownKeyId, type Ring } from './ring.js';

/**
 * Does the work with the keys of the tenant. When something was sealed with a key this node has not
 * loaded, the list of keys is read once more and the work is done again: another node made a new key.
 */
type Rings = <T>(tenantId: TenantId, work: (ring: Ring) => T | Promise<T>) => Promise<T>;

function notThere(namespace: string): void {
  if (namespace === KEYS_NAMESPACE) throw new PlatformError(ErrorCodes.FORBIDDEN, 'the keys of a tenant are not reached through the store');
}

function sealedKv(kv: KvBackend, rings: Rings): KvBackend {
  return {
    async get(tenantId, namespace, key) {
      notThere(namespace);
      const row = await kv.get(tenantId, namespace, key);
      return row && rings(tenantId, (ring) => ({ ...row, value: openText(ring, 'kv', namespace, key, row.value) }));
    },
    async write(tenantId, namespace, key, ifVersion, compute) {
      notThere(namespace);
      // What is there is opened inside the write, where nothing can be waited for: the whole write is done again with the keys read anew.
      return rings(tenantId, async (ring) => {
        let plain = '';
        const row = await kv.write(tenantId, namespace, key, ifVersion, (current, now) => {
          const next = compute(current && { ...current, value: openText(ring, 'kv', namespace, key, current.value) }, now);
          plain = next.value;
          return { value: sealText(ring, 'kv', namespace, key, next.value), expiresAt: next.expiresAt };
        });
        return { ...row, value: plain };
      });
    },
    async delete(tenantId, namespace, key, ifVersion) {
      notThere(namespace);
      return kv.delete(tenantId, namespace, key, ifVersion);
    },
    async list(tenantId, namespace, range) {
      notThere(namespace);
      const rows = await kv.list(tenantId, namespace, range);
      return rows.length === 0 ? rows : rings(tenantId, (ring) => rows.map((row) => ({ ...row, value: openText(ring, 'kv', namespace, row.key, row.value) })));
    },
  };
}

/** The index of a document without the fields that are not to be readable. */
function indexOf(plan: SealingPlan | undefined, collection: string, fields: string): string {
  const kept = plan?.indexed(decodeText(collection)) ?? [];
  if (kept === 'all') return fields;
  const names = new Set(kept.map(encodeField));
  return JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(fields) as Record<string, string>).filter(([name]) => names.has(name))));
}

/** A question by a field that is sealed would find nothing and say so: it is refused instead. */
function checkSearch(plan: SealingPlan | undefined, collection: string, search: DocumentSearch): void {
  const kept = plan?.indexed(decodeText(collection)) ?? [];
  if (kept === 'all') return;
  const names = new Set(kept.map(encodeField));
  const asked = [...search.where.map(([field]) => field), ...(search.orderBy === undefined ? [] : [search.orderBy])];
  if (asked.some((field) => !names.has(field))) throw invalid(`documents of ${decodeText(collection)} are sealed and are found or ordered only by: ${kept.join(', ') || 'their id'}`);
}

function sealedDocuments(documents: DocumentBackend, rings: Rings, plan: SealingPlan | undefined): DocumentBackend {
  return {
    async get(tenantId, collection, id) {
      const row = await documents.get(tenantId, collection, id);
      return row && rings(tenantId, (ring) => ({ ...row, value: openText(ring, 'documents', collection, id, row.value) }));
    },
    async put(tenantId, collection, id, value, fields, ifVersion) {
      const sealed = await rings(tenantId, (ring) => sealText(ring, 'documents', collection, id, value));
      const row = await documents.put(tenantId, collection, id, sealed, indexOf(plan, collection, fields), ifVersion);
      return { ...row, value };
    },
    delete: (tenantId, collection, id, ifVersion) => documents.delete(tenantId, collection, id, ifVersion),
    async query(tenantId, collection, search) {
      checkSearch(plan, collection, search);
      const rows = await documents.query(tenantId, collection, search);
      return rows.length === 0 ? rows : rings(tenantId, (ring) => rows.map((row) => ({ ...row, value: openText(ring, 'documents', collection, row.id, row.value) })));
    },
  };
}

function sealedEvents(events: EventBackend, rings: Rings): EventBackend {
  return {
    async append(tenantId, stream, items, expected) {
      const sealed = await rings(tenantId, (ring) => items.map(({ type, data }) => ({ type, data: sealText(ring, 'events', stream, '', data) })));
      return events.append(tenantId, stream, sealed, expected);
    },
    async read(tenantId, stream, after, limit) {
      const rows = await events.read(tenantId, stream, after, limit);
      return rows.length === 0 ? rows : rings(tenantId, (ring) => rows.map((row) => ({ ...row, data: openText(ring, 'events', stream, '', row.data) })));
    },
    bounds: (tenantId, stream) => events.bounds(tenantId, stream),
    trim: (tenantId, stream, before) => events.trim(tenantId, stream, before),
  };
}

function sealedJobs(jobs: JobBackend, rings: Rings): JobBackend {
  const opened = async <R extends JobRow | undefined>(tenantId: TenantId, row: R): Promise<R> =>
    row && rings(tenantId, (ring) => ({ ...row, payload: openText(ring, 'jobs', row.queue, '', row.payload) }));
  return {
    async enqueue(tenantId, job) {
      return jobs.enqueue(tenantId, { ...job, payload: await rings(tenantId, (ring) => sealText(ring, 'jobs', job.queue, '', job.payload)) });
    },
    async lease(tenantId, queue, request) {
      return Promise.all((await jobs.lease(tenantId, queue, request)).map((row) => opened(tenantId, row)));
    },
    held: async (tenantId, jobId, token, extendMs) => opened(tenantId, await jobs.held(tenantId, jobId, token, extendMs)),
    settle: (tenantId, jobId, token, outcome) => jobs.settle(tenantId, jobId, token, outcome),
    get: async (tenantId, jobId) => opened(tenantId, await jobs.get(tenantId, jobId)),
    purge: (tenantId, createdBefore, queue) => jobs.purge(tenantId, createdBefore, queue),
  };
}

function sealedBlobs(blobs: BlobBackend, rings: Rings): BlobBackend {
  return {
    async put(tenantId, blob, bytes) {
      return blobs.put(tenantId, blob, await rings(tenantId, (ring) => sealBytes(ring, '', blob.key, bytes)));
    },
    async get(tenantId, key) {
      const found = await blobs.get(tenantId, key);
      return found && rings(tenantId, (ring) => ({ row: found.row, bytes: openBytes(ring, '', key, found.bytes) }));
    },
    delete: (tenantId, key) => blobs.delete(tenantId, key),
    list: (tenantId, range) => blobs.list(tenantId, range),
  };
}

function sealedPlatform(platform: PlatformBackend, keyrings: Keyrings): PlatformBackend {
  return {
    ...platform,
    async putTenant(tenantId, value, ifVersion) {
      const version = await platform.putTenant(tenantId, value, ifVersion);
      // A tenant made again after an erasure begins with keys of its own: this node may still hold those of the one before, which another node destroyed.
      if (version === 1) keyrings.forget(tenantId as TenantId);
      return version;
    },
    /** The key goes before any row: what is left if the rows are not all removed, and every copy made before, cannot be opened. */
    async markErasure(tenantId, mark, ifVersion) {
      const kept = await platform.markErasure(tenantId, mark, ifVersion);
      await keyrings.destroy(tenantId as TenantId, kept);
      return kept;
    },
  };
}

export function sealedBackend(backend: Backend, options: SealingOptions, clock: Clock | undefined, onError: (error: unknown) => void): { readonly backend: Backend; readonly keyrings: Keyrings } {
  const keyrings = new Keyrings(backend.kv, options, clock, onError, {
    eraseKeys: (tenantId, mark) => backend.holdings.erase(tenantId, mark, KEYS_NAMESPACE),
    // Vectors are never sealed, so they say nothing about it.
    async holds(tenantId) {
      const some = { from: '', until: undefined, after: undefined, fetch: 2 };
      for (const kind of ['kv', 'documents', 'events', 'jobs'] as const) if ((await backend.holdings.names(tenantId, kind, some)).some((name) => name !== KEYS_NAMESPACE)) return true;
      return (await backend.blobs.list(tenantId, some)).length > 0;
    },
    async sealed(tenantId) {
      const one = { from: '', until: undefined, after: undefined, fetch: 1 };
      for (const kind of ['kv', 'documents', 'events', 'jobs'] as const) if ((await backend.holdings.names(tenantId, kind, one, TEXT_MARK)).length > 0) return true;
      return (await backend.blobs.list(tenantId, one, BYTES_MARK)).length > 0;
    },
  });
  const rings: Rings = async (tenantId, work) => {
    try {
      return await work((await keyrings.load(tenantId)).ring);
    } catch (error) {
      const again = error instanceof UnknownKeyId ? await keyrings.reloaded(tenantId, error) : undefined;
      if (!again) throw error;
      return work(again.ring);
    }
  };
  const sealed: Backend = {
    kv: sealedKv(backend.kv, rings),
    documents: sealedDocuments(backend.documents, rings, options.plan),
    events: sealedEvents(backend.events, rings),
    jobs: sealedJobs(backend.jobs, rings),
    vectors: backend.vectors,
    blobs: sealedBlobs(backend.blobs, rings),
    holdings: {
      ...backend.holdings,
      /** The namespace of the keys is no holding of the tenant: it is not listed, exported or archived. It goes with an erasure like every row. */
      async names(tenantId, kind, range) {
        const names = await backend.holdings.names(tenantId, kind, { ...range, fetch: range.fetch + 1 });
        return names.filter((name) => kind !== 'kv' || name !== KEYS_NAMESPACE).slice(0, range.fetch);
      },
    },
    platform: sealedPlatform(backend.platform, keyrings),
  };
  return { backend: sealed, keyrings };
}
