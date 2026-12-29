import type { HoldingKind, JobStatus, MigrateOptions, TenantId } from '@ameen/kernel';
import type { FieldFilter } from './front/fields.js';
import type { KeyRange } from './front/checks.js';

/**
 * What an adapter provides beneath the shared front (src/front). The front has already checked the
 * scope and every argument, encoded the texts and serialised the JSON; a backend stores rows and
 * applies `tenantId` to every one of them. Internal to this package.
 */
export interface Backend {
  readonly kv: KvBackend;
  readonly documents: DocumentBackend;
  readonly events: EventBackend;
  readonly jobs: JobBackend;
  readonly vectors: VectorBackend;
  readonly blobs: BlobBackend;
  readonly holdings: HoldingBackend;
  readonly platform: PlatformBackend;
}

export interface KvRow {
  readonly key: string;
  readonly value: string;
  readonly version: number;
  readonly expiresAt: number | null;
}

export interface KvBackend {
  get(tenantId: TenantId, namespace: string, key: string): Promise<KvRow | undefined>;
  /** Reads the live entry, computes the next one from it and stores that, as one atomic step. */
  write(tenantId: TenantId, namespace: string, key: string, ifVersion: number | undefined, compute: (current: KvRow | undefined, now: number) => Pick<KvRow, 'value' | 'expiresAt'>): Promise<KvRow>;
  delete(tenantId: TenantId, namespace: string, key: string, ifVersion: number | undefined): Promise<boolean>;
  list(tenantId: TenantId, namespace: string, range: KeyRange): Promise<readonly KvRow[]>;
}

export interface DocumentRow {
  readonly id: string;
  readonly value: string;
  readonly version: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DocumentSearch {
  readonly where: FieldFilter;
  /** Encoded field name; by id when absent. */
  readonly orderBy: string | undefined;
  readonly descending: boolean;
  readonly after: { readonly sort: string; readonly id: string } | undefined;
  readonly fetch: number;
}

export interface DocumentBackend {
  get(tenantId: TenantId, collection: string, id: string): Promise<DocumentRow | undefined>;
  put(tenantId: TenantId, collection: string, id: string, value: string, fields: string, ifVersion: number | undefined): Promise<DocumentRow>;
  delete(tenantId: TenantId, collection: string, id: string, ifVersion: number | undefined): Promise<boolean>;
  /** Rows in order of (sort, id), both in the asked direction. A missing sort field is the empty text. */
  query(tenantId: TenantId, collection: string, search: DocumentSearch): Promise<readonly (DocumentRow & { readonly sort: string })[]>;
}

export interface EventRow {
  readonly sequence: number;
  readonly type: string;
  readonly data: string;
  readonly recordedAt: number;
}

export interface EventBackend {
  append(tenantId: TenantId, stream: string, events: readonly Pick<EventRow, 'type' | 'data'>[], expected: number | undefined): Promise<number>;
  read(tenantId: TenantId, stream: string, after: number, limit: number | undefined): Promise<readonly EventRow[]>;
  bounds(tenantId: TenantId, stream: string): Promise<{ readonly last: number; readonly firstRetained: number }>;
  trim(tenantId: TenantId, stream: string, before: number): Promise<number>;
}

export interface NewJobRow {
  readonly id: string;
  readonly queue: string;
  readonly payload: string;
  readonly runAt: number | null;
  readonly dedupeKey: string | null;
  readonly maxAttempts: number | null;
}

export interface JobRow extends NewJobRow {
  /** As stored: see `effectiveStatus` in front/jobs.ts for a lease that ran out. */
  readonly status: JobStatus;
  readonly attempts: number;
  readonly createdAt: number;
  /** When the job can next be taken: its start time while queued, the end of the lease while leased. */
  readonly availableAt: number;
  readonly leaseToken: string | null;
  /** The backend's time when the row was read. */
  readonly readAt: number;
}

export interface LeaseRequest {
  readonly workerId: string;
  readonly leaseMs: number;
  /** One token per job that may be leased; their number is the limit. */
  readonly tokens: readonly string[];
}

export interface JobBackend {
  enqueue(tenantId: TenantId, job: NewJobRow): Promise<string>;
  lease(tenantId: TenantId, queue: string, request: LeaseRequest): Promise<readonly JobRow[]>;
  /** The job when this token holds a lease that has not run out; optionally with a new end of lease. */
  held(tenantId: TenantId, jobId: string, token: string, extendMs: number | undefined): Promise<JobRow | undefined>;
  /** Ends a held lease. `retryAt` requeues when attempts are left. Returns false when the lease is not held. */
  settle(tenantId: TenantId, jobId: string, token: string, outcome: { readonly error?: string; readonly retryAt?: number }): Promise<boolean>;
  get(tenantId: TenantId, jobId: string): Promise<JobRow | undefined>;
  /** Deletes finished jobs created before `createdBefore`, of one queue or of all. A lease that ran out on the last attempt counts as finished. */
  purge(tenantId: TenantId, createdBefore: number, queue: string | null): Promise<number>;
}

export interface VectorRow {
  readonly id: string;
  /** Unit length. */
  readonly vector: Float32Array;
  readonly metadata: string;
  readonly fields: string;
}

export interface VectorBackend {
  upsert(tenantId: TenantId, collection: string, items: readonly VectorRow[]): Promise<void>;
  query(tenantId: TenantId, collection: string, vector: Float32Array, topK: number, filter: FieldFilter): Promise<readonly { id: string; score: number; metadata: string }[]>;
  delete(tenantId: TenantId, collection: string, ids: readonly string[]): Promise<number>;
}

export interface BlobRow {
  readonly key: string;
  readonly size: number;
  readonly digest: string;
  readonly contentType: string | null;
  readonly createdAt: number;
}

export interface BlobBackend {
  put(tenantId: TenantId, blob: Omit<BlobRow, 'createdAt'>, bytes: Uint8Array): Promise<BlobRow>;
  get(tenantId: TenantId, key: string): Promise<{ readonly row: BlobRow; readonly bytes: Uint8Array } | undefined>;
  delete(tenantId: TenantId, key: string): Promise<boolean>;
  /** With `beginning`: only those whose bytes begin like that. */
  list(tenantId: TenantId, range: KeyRange, beginning?: Uint8Array): Promise<readonly BlobRow[]>;
}

export interface HoldingBackend {
  /**
   * The groups in use, in order. An entry that expired puts no namespace in use.
   * With `beginning`: only the groups in which the text of something begins like that; of vectors, which hold no such text, none.
   */
  names(tenantId: TenantId, kind: HoldingKind, range: KeyRange, beginning?: string): Promise<readonly string[]>;
  /** Deletes every row of the tenant, whatever it is in, for the erasure with this mark. With `namespace`: the key-value entries of that namespace only, which is how the keys of a tenant go before its rows. */
  erase(tenantId: TenantId, mark: string, namespace?: string): Promise<void>;
}

export interface LeaseRow {
  readonly tenantId: string;
  readonly jobId: string;
  readonly queue: string;
  readonly leaseToken: string;
  readonly leaseExpiresAt: number;
}

export interface PlatformBackend {
  getTenant(tenantId: string): Promise<{ readonly value: string; readonly version: number } | undefined>;
  putTenant(tenantId: string, value: string, ifVersion: number | undefined): Promise<number>;
  listTenants(after: string | undefined, fetch: number): Promise<readonly { readonly tenantId: string; readonly value: string }[]>;
  /**
   * From here on nothing more is written for the tenant, by anybody, until `putTenant` makes one
   * again. Returns the mark of the erasure: `mark`, or the one of an erasure that is not finished.
   */
  markErasure(tenantId: string, mark: string, ifVersion: number | undefined): Promise<string>;
  /** Deletes the directory keys that lead to a tenant, then its entry, for the erasure with this mark. */
  forgetTenant(tenantId: string, mark: string): Promise<void>;
  resolve(kind: string, key: string): Promise<string | undefined>;
  /** Returns the tenant the key belongs to afterwards. */
  bind(kind: string, key: string, tenantId: string): Promise<string>;
  unbind(kind: string, key: string): Promise<boolean>;
  leaseJobs(queues: readonly string[], request: LeaseRequest): Promise<readonly LeaseRow[]>;
  migrate(options?: MigrateOptions): Promise<readonly string[]>;
  ready(): Promise<void>;
  /** Deletes up to `limit` expired key-value entries of any tenant and returns how many. */
  sweepExpired(limit: number): Promise<number>;
  /** `force`: do not wait for work that is still running. */
  close(force: boolean): Promise<void>;
}
