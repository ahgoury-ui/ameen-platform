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
import { openBytes, openText, sealBytes, sealText } from './envelope.js';
import { KEYS_NAMESPACE, Keyrings, type SealingOptions, type SealingPlan } from './keyrings.js';
import type { Ring } from './ring.js';

type Rings = (tenantId: TenantId) => Promise<Ring>;

function notThere(namespace: string): void {
  if (namespace === KEYS_NAMESPACE) throw new PlatformError(ErrorCodes.FORBIDDEN, 'the keys of a tenant are not reached through the store');
}

function sealedKv(kv: KvBackend, rings: Rings): KvBackend {
  return {
    async get(tenantId, namespace, key) {
      notThere(namespace);
      const row = await kv.get(tenantId, namespace, key);
      return row && { ...row, value: openText(await rings(tenantId), 'kv', namespace, key, row.value) };
    },
    async write(tenantId, namespace, key, ifVersion, compute) {
      notThere(namespace);
      const ring = await rings(tenantId);
      let plain = '';
      const row = await kv.write(tenantId, namespace, key, ifVersion, (current, now) => {
        const next = compute(current && { ...current, value: openText(ring, 'kv', namespace, key, current.value) }, now);
        plain = next.value;
        return { value: sealText(ring, 'kv', namespace, key, next.value), expiresAt: next.expiresAt };
      });
      return { ...row, value: plain };
    },
    async delete(tenantId, namespace, key, ifVersion) {
      notThere(namespace);
      return kv.delete(tenantId, namespace, key, ifVersion);
    },
    async list(tenantId, namespace, range) {
      notThere(namespace);
      const rows = await kv.list(tenantId, namespace, range);
      const ring = rows.length === 0 ? undefined : await rings(tenantId);
      return rows.map((row) => ({ ...row, value: openText(ring as Ring, 'kv', namespace, row.key, row.value) }));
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
      return row && { ...row, value: openText(await rings(tenantId), 'documents', collection, id, row.value) };
    },
    async put(tenantId, collection, id, value, fields, ifVersion) {
      const ring = await rings(tenantId);
      const row = await documents.put(tenantId, collection, id, sealText(ring, 'documents', collection, id, value), indexOf(plan, collection, fields), ifVersion);
      return { ...row, value };
    },
    delete: (tenantId, collection, id, ifVersion) => documents.delete(tenantId, collection, id, ifVersion),
    async query(tenantId, collection, search) {
      checkSearch(plan, collection, search);
      const rows = await documents.query(tenantId, collection, search);
      const ring = rows.length === 0 ? undefined : await rings(tenantId);
      return rows.map((row) => ({ ...row, value: openText(ring as Ring, 'documents', collection, row.id, row.value) }));
    },
  };
}

function sealedEvents(events: EventBackend, rings: Rings): EventBackend {
  return {
    async append(tenantId, stream, items, expected) {
      const ring = await rings(tenantId);
      return events.append(tenantId, stream, items.map(({ type, data }) => ({ type, data: sealText(ring, 'events', stream, '', data) })), expected);
    },
    async read(tenantId, stream, after, limit) {
      const rows = await events.read(tenantId, stream, after, limit);
      const ring = rows.length === 0 ? undefined : await rings(tenantId);
      return rows.map((row) => ({ ...row, data: openText(ring as Ring, 'events', stream, '', row.data) }));
    },
    bounds: (tenantId, stream) => events.bounds(tenantId, stream),
    trim: (tenantId, stream, before) => events.trim(tenantId, stream, before),
  };
}

function sealedJobs(jobs: JobBackend, rings: Rings): JobBackend {
  const opened = async <R extends JobRow | undefined>(tenantId: TenantId, row: R): Promise<R> =>
    row && { ...row, payload: openText(await rings(tenantId), 'jobs', row.queue, '', row.payload) };
  return {
    async enqueue(tenantId, job) {
      return jobs.enqueue(tenantId, { ...job, payload: sealText(await rings(tenantId), 'jobs', job.queue, '', job.payload) });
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
      return blobs.put(tenantId, blob, sealBytes(await rings(tenantId), '', blob.key, bytes));
    },
    async get(tenantId, key) {
      const found = await blobs.get(tenantId, key);
      return found && { row: found.row, bytes: openBytes(await rings(tenantId), '', key, found.bytes) };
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
      // A tenant made again after an erasure begins with keys of its own.
      if (ifVersion === 0) keyrings.forget(tenantId as TenantId);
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
  const keyrings = new Keyrings(backend.kv, options, clock, onError, (tenantId, mark) => backend.holdings.erase(tenantId, mark, KEYS_NAMESPACE));
  const rings: Rings = async (tenantId) => (await keyrings.load(tenantId)).ring;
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
