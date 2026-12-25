import type { IsoTimestamp } from '../contracts/common.js';
import type { Digest } from '../crypto/values.js';
import type { JsonObject, JsonPrimitive, JsonValue } from '../json.js';
import type { TenantScope } from '../tenant/scope.js';

/**
 * Tenant data storage. Every method takes a `TenantScope` first, and no method reads, lists or
 * writes across tenants: the same key in two tenants names two unrelated things. Adapters obtain
 * the tenant with `tenantIdOf(scope)` and apply it to every statement. Anything that needs more
 * than one tenant is on `PlatformStoragePort`.
 *
 * Shared rules: a missing item is `undefined`, not an error; a failed precondition is `conflict`;
 * values are JSON and come back equal to what was stored; versions start at 1 and grow by 1.
 */
export interface StoragePort {
  readonly kv: KeyValueStore;
  readonly documents: DocumentStore;
  readonly events: EventLog;
  readonly jobs: JobQueue;
  readonly vectors: VectorStore;
  readonly blobs: BlobStore;
  readonly holdings: Holdings;
}

/** What a tenant's data is grouped in: namespaces, collections, streams, queues and vector collections. Blobs have no groups. */
export type HoldingKind = 'kv' | 'documents' | 'events' | 'jobs' | 'vectors';

/** What a tenant holds, by name. For export, erasure and inspection, not for serving requests. */
export interface Holdings {
  /** The names in use, in code point order. A stream stays listed when all its events were trimmed. */
  list(scope: TenantScope, kind: HoldingKind, options?: PageOptions & { readonly prefix?: string }): Promise<Page<string>>;
}

export interface Page<T> {
  readonly items: readonly T[];
  /** Pass to the next call to continue; absent on the last page. */
  readonly cursor?: string;
}

export interface PageOptions {
  readonly limit?: number;
  readonly cursor?: string;
}

/** `ifVersion: 0` means "only if it does not exist"; any other number means "only if this is the current version". */
export interface WriteCondition {
  readonly ifVersion?: number;
}

export interface KvEntry<T extends JsonValue = JsonValue> {
  readonly key: string;
  readonly value: T;
  readonly version: number;
  readonly expiresAt?: IsoTimestamp;
}

/** Small values by key, grouped in namespaces. Expired entries are never returned. */
export interface KeyValueStore {
  get<T extends JsonValue = JsonValue>(scope: TenantScope, namespace: string, key: string): Promise<KvEntry<T> | undefined>;
  /** Returns the new version. */
  set(scope: TenantScope, namespace: string, key: string, value: JsonValue, options?: WriteCondition & { readonly ttlMs?: number }): Promise<number>;
  /** Returns whether something was deleted. */
  delete(scope: TenantScope, namespace: string, key: string, options?: WriteCondition): Promise<boolean>;
  list(scope: TenantScope, namespace: string, options?: PageOptions & { readonly prefix?: string }): Promise<Page<KvEntry>>;
  /** Adds `by` atomically and returns the new total. A missing or expired counter starts at 0; `ttlMs` applies when it is created. */
  increment(scope: TenantScope, namespace: string, key: string, by: number, options?: { readonly ttlMs?: number }): Promise<number>;
}

export interface StoredDocument<T extends JsonObject = JsonObject> {
  readonly id: string;
  readonly value: T;
  readonly version: number;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
}

export interface DocumentQuery extends PageOptions {
  /** Top-level fields that must equal these values. */
  readonly where?: Readonly<Record<string, JsonPrimitive>>;
  readonly orderBy?: { readonly field: string; readonly direction: 'asc' | 'desc' };
}

/** JSON documents in named collections, with optimistic concurrency and equality queries. */
export interface DocumentStore {
  get<T extends JsonObject = JsonObject>(scope: TenantScope, collection: string, id: string): Promise<StoredDocument<T> | undefined>;
  put<T extends JsonObject>(scope: TenantScope, collection: string, id: string, value: T, options?: WriteCondition): Promise<StoredDocument<T>>;
  delete(scope: TenantScope, collection: string, id: string, options?: WriteCondition): Promise<boolean>;
  query<T extends JsonObject = JsonObject>(scope: TenantScope, collection: string, query?: DocumentQuery): Promise<Page<StoredDocument<T>>>;
}

export interface NewEvent {
  readonly type: string;
  readonly data: JsonObject;
}

export interface StoredEvent extends NewEvent {
  readonly stream: string;
  /** Position in the stream: 1 for the first event, then without gaps. */
  readonly sequence: number;
  readonly recordedAt: IsoTimestamp;
}

/** Where a stream starts and ends. */
export interface StreamBounds {
  /** The last sequence ever assigned; 0 only if nothing was ever appended. Trimming never lowers it. */
  readonly last: number;
  /**
   * The lowest sequence still stored; `last + 1` when everything was trimmed, 1 when nothing was.
   * Events below it were removed by `trim`: a reader that finds a gap anywhere else has found damage.
   */
  readonly firstRetained: number;
}

/**
 * Append-only streams. Appends to one stream are totally ordered. A sequence is assigned once and
 * never reused, also after trimming and also for a stream whose events were all removed.
 */
export interface EventLog {
  /**
   * Appends in order, all or nothing, and returns the sequence of the last event. With
   * `expectedSequence`, fails with `conflict` unless that is the stream's last assigned sequence (`bounds().last`; 0 for a stream never appended to).
   */
  append(scope: TenantScope, stream: string, events: readonly NewEvent[], options?: { readonly expectedSequence?: number }): Promise<number>;
  read(scope: TenantScope, stream: string, options?: { readonly afterSequence?: number; readonly limit?: number }): Promise<readonly StoredEvent[]>;
  bounds(scope: TenantScope, stream: string): Promise<StreamBounds>;
  /**
   * Removes events with a sequence below `beforeSequence` (retention) and records the new
   * `firstRetained`. Sequences of the rest do not change. Returns how many were removed.
   */
  trim(scope: TenantScope, stream: string, beforeSequence: number): Promise<number>;
  /** Calls `listener` for events appended after this call, on any node. Returns a function that stops it. */
  subscribe(scope: TenantScope, stream: string, listener: (event: StoredEvent) => void): Promise<() => Promise<void>>;
}

export interface NewJob {
  readonly queue: string;
  readonly payload: JsonObject;
  /** Not before this time. */
  readonly runAt?: IsoTimestamp;
  /** A second job with the same key in the same queue is not added while the first is unfinished. */
  readonly dedupeKey?: string;
  readonly maxAttempts?: number;
}

export type JobStatus = 'queued' | 'leased' | 'done' | 'failed';

export interface Job extends NewJob {
  readonly id: string;
  readonly status: JobStatus;
  /** How many times it has been leased. */
  readonly attempts: number;
  readonly createdAt: IsoTimestamp;
}

/** A job held by one worker until `leaseExpiresAt`. The token proves the lease is still this worker's. */
export interface LeasedJob extends Job {
  readonly leaseToken: string;
  readonly leaseExpiresAt: IsoTimestamp;
}

/** A lease without the job's content: what a cross-tenant worker receives. */
export interface JobLease {
  readonly jobId: string;
  readonly queue: string;
  readonly leaseToken: string;
  readonly leaseExpiresAt: IsoTimestamp;
}

export interface LeaseOptions {
  readonly workerId: string;
  readonly leaseMs: number;
  readonly limit?: number;
}

/** Durable jobs with leases. A job is delivered to one worker at a time; an expired lease returns it to the queue. */
export interface JobQueue {
  /** Returns the job id: the existing one when `dedupeKey` matched. */
  enqueue(scope: TenantScope, job: NewJob): Promise<string>;
  lease(scope: TenantScope, queue: string, options: LeaseOptions): Promise<readonly LeasedJob[]>;
  /** The job behind a lease taken through the platform port, with its payload. `conflict` when the lease is no longer held. */
  claimed(scope: TenantScope, lease: JobLease): Promise<LeasedJob>;
  /** `conflict` when the lease is no longer held. */
  extend(scope: TenantScope, job: LeasedJob, leaseMs: number): Promise<LeasedJob>;
  complete(scope: TenantScope, job: LeasedJob): Promise<void>;
  /** Requeues for `retryAt`, or marks the job failed when attempts are used up or no retry is asked. */
  fail(scope: TenantScope, job: LeasedJob, failure: { readonly error: string; readonly retryAt?: IsoTimestamp }): Promise<void>;
  get(scope: TenantScope, jobId: string): Promise<Job | undefined>;
  /**
   * Removes finished jobs (`done` or `failed`) that were created before `createdBefore`, in one
   * queue or in all, and returns how many. A job that is queued or leased is never removed,
   * however old it is.
   */
  purge(scope: TenantScope, options: { readonly createdBefore: IsoTimestamp; readonly queue?: string }): Promise<number>;
}

export interface VectorItem {
  readonly id: string;
  readonly vector: readonly number[];
  readonly metadata: Readonly<Record<string, JsonPrimitive>>;
}

export interface VectorMatch {
  readonly id: string;
  /** Cosine similarity; higher is closer. */
  readonly score: number;
  readonly metadata: Readonly<Record<string, JsonPrimitive>>;
}

export interface VectorQuery {
  readonly vector: readonly number[];
  readonly topK: number;
  /** Metadata fields that must equal these values. */
  readonly filter?: Readonly<Record<string, JsonPrimitive>>;
}

/** Nearest-neighbour search. All vectors in one collection have the same length. */
export interface VectorStore {
  upsert(scope: TenantScope, collection: string, items: readonly VectorItem[]): Promise<void>;
  query(scope: TenantScope, collection: string, query: VectorQuery): Promise<readonly VectorMatch[]>;
  delete(scope: TenantScope, collection: string, ids: readonly string[]): Promise<number>;
}

export interface BlobInfo {
  readonly key: string;
  readonly size: number;
  readonly digest: Digest;
  readonly contentType?: string;
  readonly createdAt: IsoTimestamp;
}

/** Binary objects by key. */
export interface BlobStore {
  put(scope: TenantScope, key: string, bytes: Uint8Array, options?: { readonly contentType?: string }): Promise<BlobInfo>;
  get(scope: TenantScope, key: string): Promise<{ readonly info: BlobInfo; readonly bytes: Uint8Array } | undefined>;
  delete(scope: TenantScope, key: string): Promise<boolean>;
  list(scope: TenantScope, options?: PageOptions & { readonly prefix?: string }): Promise<Page<BlobInfo>>;
}
