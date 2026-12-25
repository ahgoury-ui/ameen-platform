/**
 * A small in-memory `StoragePort` for trust's own tests: trust may not import the store package
 * (decision 0001). It keeps what the kernel port promises and nothing more, and gives the tests
 * direct access to what is stored, so they can damage it the way an attacker with the database would.
 */
import {
  ErrorCodes,
  PlatformError,
  assertPlatformScope,
  tenantIdOf,
  type Clock,
  type DocumentStore,
  type EventLog,
  type Job,
  type JobQueue,
  type JsonObject,
  type JsonValue,
  type KeyValueStore,
  type KvEntry,
  type LeasedJob,
  type NewEvent,
  type StoragePort,
  type StoredDocument,
  type StoredEvent,
  type StreamBounds,
  type TenantScope,
} from '@ameen/kernel';
import type { PlatformEventLog } from '../src/index.js';

const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, detail);
const copy = <T>(value: T): T => structuredClone(value);
/** Lets other pending calls run first, as a real database round trip would. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export interface StoredStream {
  events: StoredEvent[];
  last: number;
  firstRetained: number;
}

interface StoredJob extends Job {
  leaseToken?: string;
  leaseUntil?: number;
  runAtMs: number;
}

class Partition {
  readonly kv = new Map<string, { value: JsonValue; version: number }>();
  readonly documents = new Map<string, StoredDocument>();
  readonly streams = new Map<string, StoredStream>();
  readonly jobs = new Map<string, StoredJob>();
}

export class FakeStorage implements StoragePort {
  readonly #partitions = new Map<string, Partition>();
  readonly #clock: Clock;
  #counter = 0;
  /** Calls made, by `area.method`: lets a test see that nothing was stored. */
  readonly calls: string[] = [];
  /** When set, the named call rejects with it once. */
  failNext: { call: string; error: Error } | undefined;
  /** Called with the name of every call before it takes effect: lets a test run another writer at an exact point. */
  intercept: ((call: string) => Promise<void> | void) | undefined;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  readonly holdings = {
    list: async (): Promise<never> => {
      throw new Error('not used');
    },
  };

  /** Direct access for tests, with no scope: what an attacker with the database has. */
  partition(tenantId: string): Partition {
    let partition = this.#partitions.get(tenantId);
    if (!partition) this.#partitions.set(tenantId, (partition = new Partition()));
    return partition;
  }

  stream(tenantId: string, name: string): StoredStream {
    const streams = this.partition(tenantId).streams;
    let stream = streams.get(name);
    if (!stream) streams.set(name, (stream = { events: [], last: 0, firstRetained: 1 }));
    return stream;
  }

  async #enter(scope: TenantScope, call: string): Promise<Partition> {
    const tenantId = tenantIdOf(scope);
    this.calls.push(call);
    await turn();
    await this.intercept?.(call);
    if (this.failNext?.call === call) {
      const { error } = this.failNext;
      this.failNext = undefined;
      throw error;
    }
    return this.partition(tenantId);
  }

  #now(): string {
    return new Date(this.#clock.now()).toISOString();
  }

  appendTo(stream: StoredStream, name: string, events: readonly NewEvent[], expectedSequence: number | undefined, at: string): number {
    if (events.length === 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'empty append');
    if (expectedSequence !== undefined && expectedSequence !== stream.last) throw conflict('the stream moved on');
    for (const event of events) {
      stream.last += 1;
      stream.events.push({ stream: name, sequence: stream.last, recordedAt: at, type: event.type, data: copy(event.data) });
    }
    return stream.last;
  }

  readonly kv: KeyValueStore = {
    get: async <T extends JsonValue>(scope: TenantScope, namespace: string, key: string) => {
      const entry = (await this.#enter(scope, 'kv.get')).kv.get(`${namespace}\u0000${key}`);
      return entry && ({ key, value: copy(entry.value), version: entry.version } as KvEntry<T>);
    },
    set: async (scope, namespace, key, value, options = {}) => {
      const { kv } = await this.#enter(scope, 'kv.set');
      const current = kv.get(`${namespace}\u0000${key}`)?.version ?? 0;
      if (options.ifVersion !== undefined && options.ifVersion !== current) throw conflict('kv version');
      kv.set(`${namespace}\u0000${key}`, { value: copy(value), version: current + 1 });
      return current + 1;
    },
    delete: async (scope, namespace, key) => (await this.#enter(scope, 'kv.delete')).kv.delete(`${namespace}\u0000${key}`),
    list: async () => {
      throw new Error('not used by trust');
    },
    increment: async () => {
      throw new Error('not used by trust');
    },
  };

  readonly documents: DocumentStore = {
    get: async <T extends JsonObject>(scope: TenantScope, collection: string, id: string) => {
      const found = (await this.#enter(scope, 'documents.get')).documents.get(`${collection}\u0000${id}`);
      return found && (copy(found) as StoredDocument<T>);
    },
    put: async <T extends JsonObject>(scope: TenantScope, collection: string, id: string, value: T, options: { ifVersion?: number } = {}) => {
      const { documents } = await this.#enter(scope, 'documents.put');
      const current = documents.get(`${collection}\u0000${id}`);
      if (options.ifVersion !== undefined && options.ifVersion !== (current?.version ?? 0)) throw conflict('document version');
      const now = this.#now();
      const stored: StoredDocument<T> = { id, value: copy(value), version: (current?.version ?? 0) + 1, createdAt: current?.createdAt ?? now, updatedAt: now };
      documents.set(`${collection}\u0000${id}`, stored);
      return copy(stored);
    },
    delete: async (scope, collection, id) => (await this.#enter(scope, 'documents.delete')).documents.delete(`${collection}\u0000${id}`),
    query: async <T extends JsonObject>(scope: TenantScope, collection: string, query: Parameters<DocumentStore['query']>[2] = {}) => {
      const { documents } = await this.#enter(scope, 'documents.query');
      const { where = {}, orderBy, limit = 100, cursor } = query;
      let items = [...documents.entries()].filter(([key]) => key.startsWith(`${collection}\u0000`)).map(([, doc]) => doc);
      items = items.filter((doc) => Object.entries(where).every(([field, value]) => doc.value[field] === value));
      const field = orderBy?.field;
      const sign = orderBy?.direction === 'desc' ? -1 : 1;
      const rank = (doc: StoredDocument): string => `${field === undefined ? '' : String(doc.value[field])}\u0000${doc.id}`;
      items.sort((a, b) => (rank(a) < rank(b) ? -sign : rank(a) > rank(b) ? sign : 0));
      const start = cursor === undefined ? 0 : Number(cursor);
      const page = items.slice(start, start + limit).map((doc) => copy(doc) as StoredDocument<T>);
      return start + limit < items.length ? { items: page, cursor: String(start + limit) } : { items: page };
    },
  };

  readonly events: EventLog = {
    append: async (scope, stream, events, options = {}) => {
      const partition = await this.#enter(scope, 'events.append');
      void partition;
      return this.appendTo(this.stream(tenantIdOf(scope), stream), stream, events, options.expectedSequence, this.#now());
    },
    read: async (scope, stream, options = {}) => {
      await this.#enter(scope, 'events.read');
      if (options.limit === undefined) throw new Error('events.read must always be called with a limit');
      const { afterSequence = 0, limit } = options;
      return copy(this.stream(tenantIdOf(scope), stream).events.filter((event) => event.sequence > afterSequence).slice(0, limit));
    },
    bounds: async (scope, stream): Promise<StreamBounds> => {
      await this.#enter(scope, 'events.bounds');
      const { last, firstRetained } = this.stream(tenantIdOf(scope), stream);
      return { last, firstRetained };
    },
    trim: async (scope, stream, beforeSequence) => {
      await this.#enter(scope, 'events.trim');
      return trimStream(this.stream(tenantIdOf(scope), stream), beforeSequence);
    },
    subscribe: async () => {
      throw new Error('not used by trust');
    },
  };

  readonly jobs: JobQueue = {
    enqueue: async (scope, job) => {
      const { jobs } = await this.#enter(scope, 'jobs.enqueue');
      const unfinished = [...jobs.values()].find((other) => other.queue === job.queue && job.dedupeKey !== undefined && other.dedupeKey === job.dedupeKey && (other.status === 'queued' || other.status === 'leased'));
      if (unfinished) return unfinished.id;
      const id = `job_${(this.#counter += 1)}`;
      jobs.set(id, { ...copy(job), id, status: 'queued', attempts: 0, createdAt: this.#now(), runAtMs: job.runAt === undefined ? this.#clock.now() : Date.parse(job.runAt) });
      return id;
    },
    lease: async (scope, queue, options) => {
      const { jobs } = await this.#enter(scope, 'jobs.lease');
      const now = this.#clock.now();
      const due = [...jobs.values()].filter((job) => job.queue === queue && job.status === 'queued' && job.runAtMs <= now).slice(0, options.limit ?? 1);
      return due.map((job) => {
        Object.assign(job, { status: 'leased', attempts: job.attempts + 1, leaseToken: `token_${(this.#counter += 1)}`, leaseUntil: now + options.leaseMs });
        return leased(job);
      });
    },
    claimed: async () => {
      throw new Error('not used by trust');
    },
    extend: async () => {
      throw new Error('not used by trust');
    },
    complete: async (scope, job) => {
      Object.assign(held((await this.#enter(scope, 'jobs.complete')).jobs, job, this.#clock.now()), { status: 'done' });
    },
    fail: async (scope, job, failure) => {
      const stored = held((await this.#enter(scope, 'jobs.fail')).jobs, job, this.#clock.now());
      if (failure.retryAt === undefined) Object.assign(stored, { status: 'failed' });
      else Object.assign(stored, { status: 'queued', runAt: failure.retryAt, runAtMs: Date.parse(failure.retryAt) });
    },
    get: async (scope, jobId) => {
      const job = (await this.#enter(scope, 'jobs.get')).jobs.get(jobId);
      return job && publicJob(job);
    },
    purge: async (scope, options) => {
      const { jobs } = await this.#enter(scope, 'jobs.purge');
      const before = Date.parse(options.createdBefore);
      const old = [...jobs.values()].filter((job) => (job.status === 'done' || job.status === 'failed') && Date.parse(job.createdAt) < before && (options.queue === undefined || job.queue === options.queue));
      for (const job of old) jobs.delete(job.id);
      return old.length;
    },
  };

  get vectors(): never {
    throw new Error('not used by trust');
  }

  get blobs(): never {
    throw new Error('not used by trust');
  }
}

function trimStream(stream: StoredStream, beforeSequence: number): number {
  const kept = stream.events.filter((event) => event.sequence >= beforeSequence);
  const removed = stream.events.length - kept.length;
  stream.events = kept;
  stream.firstRetained = Math.max(stream.firstRetained, Math.min(beforeSequence, stream.last + 1));
  return removed;
}

function publicJob({ leaseToken: _token, leaseUntil: _until, runAtMs: _runAt, ...job }: StoredJob): Job {
  return copy(job);
}

function leased(job: StoredJob): LeasedJob {
  return { ...publicJob(job), leaseToken: job.leaseToken as string, leaseExpiresAt: new Date(job.leaseUntil as number).toISOString() };
}

function held(jobs: Map<string, StoredJob>, job: LeasedJob, now: number): StoredJob {
  const stored = jobs.get(job.id);
  if (!stored || stored.status !== 'leased' || stored.leaseToken !== job.leaseToken || (stored.leaseUntil ?? 0) <= now) throw conflict('the lease is no longer held');
  return stored;
}

/** The platform's event log, for the ledger that has no tenant. */
export class FakePlatformLog implements PlatformEventLog {
  readonly stream: StoredStream = { events: [], last: 0, firstRetained: 1 };
  readonly #storage: FakeStorage;

  constructor(storage: FakeStorage) {
    this.#storage = storage;
  }

  async append(scope: Parameters<PlatformEventLog['append']>[0], stream: string, events: readonly NewEvent[], options: { expectedSequence?: number } = {}): Promise<number> {
    assertPlatformScope(scope);
    await turn();
    return this.#storage.appendTo(this.stream, stream, events, options.expectedSequence, new Date(0).toISOString());
  }

  async read(scope: Parameters<PlatformEventLog['read']>[0], _stream: string, options: { afterSequence?: number; limit?: number } = {}): Promise<readonly StoredEvent[]> {
    assertPlatformScope(scope);
    await turn();
    return copy(this.stream.events.filter((event) => event.sequence > (options.afterSequence ?? 0)).slice(0, options.limit));
  }

  async bounds(scope: Parameters<PlatformEventLog['bounds']>[0]): Promise<StreamBounds> {
    assertPlatformScope(scope);
    return { last: this.stream.last, firstRetained: this.stream.firstRetained };
  }

  async trim(scope: Parameters<PlatformEventLog['trim']>[0], _stream: string, beforeSequence: number): Promise<number> {
    assertPlatformScope(scope);
    return trimStream(this.stream, beforeSequence);
  }
}
