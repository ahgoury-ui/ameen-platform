import {
  cryptoRegistry, tenantIdOf,
  type BlobInfo, type BlobStore, type IdGenerator, type Job, type JobLease, type JobQueue, type JobStatus, type LeaseOptions, type LeasedJob, type TenantScope, type VectorStore,
} from '@ameen/kernel';
import type { BlobRow, JobRow, LeaseRequest, VectorRow } from '../backend.js';
import { MAX_DURATION_MS, checkInteger, checkKey, checkName, checkObject, checkOptionalInteger, checkPrimitives, checkTime, conflict, encodeCursor, invalid, iso, keyRange, pageLimit, toPage } from './checks.js';
import { encodeFilter, indexFields } from './fields.js';
import type { FrontParts } from './records.js';
import { decodeText, encodeText } from './text.js';
import { toUnitVector } from './vector-math.js';

const MAX_LEASES = 100;
const MAX_VECTORS = 1000;
const LEASE_LOST = 'the lease is no longer held';

/** A lease that ran out has returned the job to the queue, or used up its last attempt, without anyone writing that down. */
export function effectiveStatus(row: Pick<JobRow, 'status' | 'availableAt' | 'attempts' | 'maxAttempts' | 'readAt'>): JobStatus {
  if (row.status !== 'leased' || row.availableAt > row.readAt) return row.status;
  return row.maxAttempts !== null && row.attempts >= row.maxAttempts ? 'failed' : 'queued';
}

function jobOf(row: JobRow): Job {
  return {
    id: row.id,
    queue: decodeText(row.queue),
    payload: JSON.parse(row.payload),
    status: effectiveStatus(row),
    attempts: row.attempts,
    createdAt: iso(row.createdAt),
    ...(row.runAt === null ? {} : { runAt: iso(row.runAt) }),
    ...(row.dedupeKey === null ? {} : { dedupeKey: decodeText(row.dedupeKey) }),
    ...(row.maxAttempts === null ? {} : { maxAttempts: row.maxAttempts }),
  };
}

function leasedJobOf(row: JobRow | undefined): LeasedJob {
  if (!row || row.leaseToken === null) throw conflict(LEASE_LOST);
  return { ...jobOf(row), leaseToken: row.leaseToken, leaseExpiresAt: iso(row.availableAt) };
}

export function leaseRequest(options: LeaseOptions): LeaseRequest {
  const limit = checkInteger(options.limit ?? 1, 'limit', 1, MAX_LEASES);
  return {
    workerId: checkName(options.workerId, 'workerId'),
    leaseMs: checkInteger(options.leaseMs, 'leaseMs', 1, MAX_DURATION_MS),
    // The token is what proves a lease, so it is a secret, not an id.
    tokens: Array.from({ length: limit }, () => cryptoRegistry.randomToken()),
  };
}

/** The id and token of a lease. Anything that could not be one is simply not held. */
function leaseKey(lease: Pick<JobLease, 'leaseToken'>, jobId: string): [string, string] {
  return [checkKey(jobId, 'job id'), checkKey(lease.leaseToken, 'lease token')];
}

export function jobFront({ backend, limits }: FrontParts, ids: IdGenerator): JobQueue {
  const { jobs } = backend;
  return {
    async enqueue(scope, job) {
      const tenantId = tenantIdOf(scope);
      return jobs.enqueue(tenantId, {
        id: ids.next('job'),
        queue: checkName(job.queue, 'queue'),
        payload: checkObject(job.payload, 'job payload', limits),
        runAt: job.runAt === undefined ? null : checkTime(job.runAt, 'runAt'),
        dedupeKey: job.dedupeKey === undefined ? null : checkKey(job.dedupeKey, 'dedupeKey'),
        maxAttempts: checkOptionalInteger(job.maxAttempts, 'maxAttempts', 1, 1_000_000) ?? null,
      });
    },
    async lease(scope, queue, options) {
      const rows = await jobs.lease(tenantIdOf(scope), checkName(queue, 'queue'), leaseRequest(options));
      return rows.map(leasedJobOf);
    },
    async claimed(scope, lease) {
      return leasedJobOf(await jobs.held(tenantIdOf(scope), ...leaseKey(lease, lease.jobId), undefined));
    },
    async extend(scope, job, leaseMs) {
      return leasedJobOf(await jobs.held(tenantIdOf(scope), ...leaseKey(job, job.id), checkInteger(leaseMs, 'leaseMs', 1, MAX_DURATION_MS)));
    },
    async complete(scope, job) {
      if (!(await jobs.settle(tenantIdOf(scope), ...leaseKey(job, job.id), {}))) throw conflict(LEASE_LOST);
    },
    async fail(scope, job, failure) {
      const tenantId = tenantIdOf(scope);
      if (typeof failure.error !== 'string') throw invalid('error must be a text');
      const outcome = {
        error: encodeText(failure.error.toWellFormed().slice(0, 2000).toWellFormed()),
        ...(failure.retryAt === undefined ? {} : { retryAt: checkTime(failure.retryAt, 'retryAt') }),
      };
      if (!(await jobs.settle(tenantId, ...leaseKey(job, job.id), outcome))) throw conflict(LEASE_LOST);
    },
    async get(scope, jobId) {
      const row = await jobs.get(tenantIdOf(scope), checkKey(jobId, 'job id'));
      return row && jobOf(row);
    },
    async purge(scope, options) {
      const tenantId = tenantIdOf(scope);
      const queue = options.queue === undefined ? null : checkName(options.queue, 'queue');
      return jobs.purge(tenantId, checkTime(options.createdBefore, 'createdBefore'), queue);
    },
  };
}

export function vectorFront({ backend, limits }: FrontParts): VectorStore {
  const { vectors } = backend;
  return {
    async upsert(scope, collection, items) {
      const tenantId = tenantIdOf(scope);
      const name = checkName(collection, 'collection');
      if (!Array.isArray(items) || items.length > MAX_VECTORS) throw invalid(`upsert takes up to ${MAX_VECTORS} vectors`);
      const rows = new Map<string, VectorRow>();
      for (const item of items) {
        checkPrimitives(item.metadata, 'metadata');
        const id = checkKey(item.id, 'vector id');
        rows.set(id, { id, vector: toUnitVector(item.vector), metadata: checkObject(item.metadata, 'metadata', limits), fields: indexFields(item.metadata) });
      }
      if (new Set([...rows.values()].map((row) => row.vector.length)).size > 1) throw invalid('vectors of one collection must have one length');
      if (rows.size > 0) await vectors.upsert(tenantId, name, [...rows.values()]);
    },
    async query(scope, collection, query) {
      const tenantId = tenantIdOf(scope);
      checkPrimitives(query.filter ?? {}, 'filter');
      const topK = checkInteger(query.topK, 'topK', 1, 1000);
      const rows = await vectors.query(tenantId, checkName(collection, 'collection'), toUnitVector(query.vector), topK, encodeFilter(query.filter));
      return rows.map(({ id, score, metadata }) => ({ id: decodeText(id), score: Math.min(1, Math.max(-1, score)), metadata: JSON.parse(metadata) }));
    },
    async delete(scope, collection, ids) {
      const tenantId = tenantIdOf(scope);
      const name = checkName(collection, 'collection');
      if (!Array.isArray(ids) || ids.length > MAX_VECTORS) throw invalid(`delete takes up to ${MAX_VECTORS} ids`);
      const unique = [...new Set(ids.map((id: string) => checkKey(id, 'vector id')))];
      return unique.length === 0 ? 0 : vectors.delete(tenantId, name, unique);
    },
  };
}

function blobInfo(row: BlobRow): BlobInfo {
  const info = { key: decodeText(row.key), size: row.size, digest: cryptoRegistry.parseDigest(row.digest), createdAt: iso(row.createdAt) };
  return row.contentType === null ? info : { ...info, contentType: decodeText(row.contentType) };
}

export function blobFront({ backend, limits }: FrontParts): BlobStore {
  const { blobs } = backend;
  return {
    async put(scope: TenantScope, key, bytes, options) {
      const tenantId = tenantIdOf(scope);
      const name = checkKey(key, 'blob key');
      if (!(bytes instanceof Uint8Array)) throw invalid('a blob must be a Uint8Array');
      if (bytes.byteLength > limits.maxBlobBytes) throw invalid(`a blob may have up to ${limits.maxBlobBytes} bytes`);
      // A copy, so that what is stored is what was digested even if the caller reuses the buffer.
      const copy = Uint8Array.from(bytes);
      const contentType = options?.contentType === undefined ? null : checkName(options.contentType, 'contentType');
      const digest = cryptoRegistry.formatDigest(cryptoRegistry.hash('sha-256', copy));
      return blobInfo(await blobs.put(tenantId, { key: name, size: copy.byteLength, digest, contentType }, copy));
    },
    async get(scope, key) {
      const found = await blobs.get(tenantIdOf(scope), checkKey(key, 'blob key'));
      if (!found) return undefined;
      const info = blobInfo(found.row);
      cryptoRegistry.verifyDigest(info.digest, found.bytes);
      return { info, bytes: Uint8Array.from(found.bytes) };
    },
    async delete(scope, key) {
      return blobs.delete(tenantIdOf(scope), checkKey(key, 'blob key'));
    },
    async list(scope, options = {}) {
      const rows = await blobs.list(tenantIdOf(scope), keyRange('blob', options));
      return toPage(rows, pageLimit(options), (row) => encodeCursor('blob', [row.key]), blobInfo);
    },
  };
}
