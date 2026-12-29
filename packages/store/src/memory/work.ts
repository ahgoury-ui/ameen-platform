import type { Clock, HoldingKind, TenantId } from '@ameen/kernel';
import type { HoldingBackend, JobBackend, JobRow, LeaseRequest, LeaseRow, PlatformBackend, VectorBackend, VectorRow } from '../backend.js';
import { checkVersion, invalid } from '../front/checks.js';
import { compareText } from '../front/text.js';
import { assertOpen } from '../sql/database.js';
import { dot } from '../front/vector-math.js';
import { Partitions, Table, selectRange, type Held } from './partitions.js';

type StoredJob = { -readonly [K in keyof Omit<JobRow, 'readAt'>]: JobRow[K] };

const usedUp = (job: StoredJob): boolean => job.maxAttempts !== null && job.attempts >= job.maxAttempts;
const byAge = (a: StoredJob, b: StoredJob): number => a.availableAt - b.availableAt || compareText(a.id, b.id);

export interface MemoryJobs extends JobBackend, Held {
  leaseAny(queues: readonly string[], request: LeaseRequest): LeaseRow[];
}

/** Takes due jobs, oldest first. A job whose last attempt ran out is closed instead of delivered. */
function take(jobs: StoredJob[], request: LeaseRequest, now: number): StoredJob[] {
  const due = jobs.filter((job) => (job.status === 'queued' || job.status === 'leased') && job.availableAt <= now).sort(byAge);
  const taken: StoredJob[] = [];
  for (const job of due) {
    const leaseToken = request.tokens[taken.length];
    if (leaseToken === undefined) break;
    if (usedUp(job)) Object.assign(job, { status: 'failed', leaseToken: null });
    else taken.push(Object.assign(job, { status: 'leased', leaseToken, attempts: job.attempts + 1, availableAt: now + request.leaseMs }));
  }
  return taken;
}

export function memoryJobs(clock: Clock): MemoryJobs {
  const data = new Partitions(() => new Map<string, StoredJob>());
  const read = (job: StoredJob): JobRow => ({ ...job, readAt: clock.now() });
  const heldBy = (tenantId: TenantId, jobId: string, token: string): StoredJob | undefined => {
    const job = data.of(tenantId).get(jobId);
    return job?.status === 'leased' && job.leaseToken === token && job.availableAt > clock.now() ? job : undefined;
  };
  return {
    async enqueue(tenantId, job) {
      const jobs = data.of(tenantId);
      const now = clock.now();
      const unfinished = (other: StoredJob): boolean => other.status === 'queued' || (other.status === 'leased' && !(other.availableAt <= now && usedUp(other)));
      const existing = job.dedupeKey === null ? undefined : [...jobs.values()].find((other) => other.queue === job.queue && other.dedupeKey === job.dedupeKey && unfinished(other));
      if (existing) return existing.id;
      jobs.set(job.id, { ...job, status: 'queued', attempts: 0, createdAt: now, availableAt: Math.max(job.runAt ?? now, now), leaseToken: null });
      return job.id;
    },
    async lease(tenantId, queue, request) {
      const jobs = [...data.of(tenantId).values()].filter((job) => job.queue === queue);
      return take(jobs, request, clock.now()).map(read);
    },
    async held(tenantId, jobId, token, extendMs) {
      const job = heldBy(tenantId, jobId, token);
      if (job && extendMs !== undefined) job.availableAt = clock.now() + extendMs;
      return job && read(job);
    },
    async settle(tenantId, jobId, token, { error, retryAt }) {
      const job = heldBy(tenantId, jobId, token);
      if (!job) return false;
      if (error === undefined) Object.assign(job, { status: 'done', leaseToken: null });
      else if (retryAt === undefined || usedUp(job)) Object.assign(job, { status: 'failed', leaseToken: null });
      else Object.assign(job, { status: 'queued', leaseToken: null, runAt: retryAt, availableAt: Math.max(retryAt, clock.now()) });
      return true;
    },
    async get(tenantId, jobId) {
      const job = data.of(tenantId).get(jobId);
      return job && read(job);
    },
    async purge(tenantId, createdBefore, queue) {
      const jobs = data.of(tenantId);
      const now = clock.now();
      const finished = (job: StoredJob): boolean => job.status === 'done' || job.status === 'failed' || (job.status === 'leased' && job.availableAt <= now && usedUp(job));
      const old = [...jobs.values()].filter((job) => finished(job) && job.createdAt < createdBefore && (queue === null || job.queue === queue));
      for (const job of old) jobs.delete(job.id);
      return old.length;
    },
    groups: (tenantId, beginning = '') => [...data.of(tenantId).values()].flatMap(({ queue, payload }) => (payload.startsWith(beginning) ? [queue] : [])),
    clear: (tenantId) => data.of(tenantId).clear(),
    leaseAny(queues, request) {
      const owners = new Map<StoredJob, string>();
      for (const [tenantId, jobs] of data.entries()) for (const job of jobs.values()) if (queues.includes(job.queue)) owners.set(job, tenantId);
      return take([...owners.keys()], request, clock.now()).map((job) => ({
        tenantId: owners.get(job) as string, jobId: job.id, queue: job.queue, leaseToken: job.leaseToken as string, leaseExpiresAt: job.availableAt,
      }));
    },
  };
}

export function memoryVectors(): VectorBackend & Held {
  const data = new Partitions(() => new Map<string, Map<string, VectorRow & { readonly index: Readonly<Record<string, string>> }>>());
  const sameLength = (rows: Map<string, VectorRow> | undefined, length: number): void => {
    const [first] = rows?.values() ?? [];
    if (first && first.vector.length !== length) throw invalid(`the vectors of this collection have ${first.vector.length} numbers, not ${length}`);
  };
  return {
    async upsert(tenantId, collection, items) {
      const collections = data.of(tenantId);
      const rows = collections.get(collection) ?? new Map();
      sameLength(rows, items[0]?.vector.length ?? 0);
      for (const item of items) rows.set(item.id, { ...item, index: JSON.parse(item.fields) });
      collections.set(collection, rows);
    },
    async query(tenantId, collection, vector, topK, filter) {
      const rows = data.of(tenantId).get(collection);
      sameLength(rows, vector.length);
      return [...(rows?.values() ?? [])]
        .filter((row) => filter.every(([field, value]) => row.index[field] === value))
        .map((row) => ({ id: row.id, score: dot(row.vector, vector), metadata: row.metadata }))
        .sort((a, b) => b.score - a.score || compareText(a.id, b.id))
        .slice(0, topK);
    },
    async delete(tenantId, collection, ids) {
      const rows = data.of(tenantId).get(collection);
      return ids.filter((id) => rows?.delete(id)).length;
    },
    // What is kept here is no text that could begin like anything.
    groups: (tenantId, beginning) => (beginning === undefined ? data.of(tenantId).keys() : []),
    clear: (tenantId) => data.of(tenantId).clear(),
  };
}

/** The tenants that are being erased, or were, until one is made again under the same id: as the table of that name in the databases. */
export class Erasures {
  readonly #marks = new Map<string, string>();

  mark(tenantId: string, mark: string): string {
    const marked = this.#marks.get(tenantId) ?? mark;
    this.#marks.set(tenantId, marked);
    return marked;
  }
  lift(tenantId: string): void {
    this.#marks.delete(tenantId);
  }
  refuse(tenantId: string): void {
    assertOpen(!this.#marks.has(tenantId), undefined);
  }
  require(tenantId: string, mark: string): void {
    assertOpen(this.#marks.get(tenantId) === mark, mark);
  }
  /** The same methods, of which the named ones are refused for a tenant that takes no more rows. */
  guard<B extends object>(backend: B, writes: readonly (keyof B & string)[]): B {
    const guarded = writes.map((name) => {
      const method = backend[name] as (tenantId: string, ...rest: unknown[]) => Promise<unknown>;
      return [name, async (tenantId: string, ...rest: unknown[]) => {
        this.refuse(tenantId);
        return method(tenantId, ...rest);
      }] as const;
    });
    return { ...backend, ...Object.fromEntries(guarded) };
  }
}

/** The names and the erasure of what the other parts hold. */
export function memoryHoldings(parts: Readonly<Record<HoldingKind | 'blobs', Held>>, erasures: Erasures): HoldingBackend {
  return {
    async names(tenantId, kind, range, beginning) {
      return selectRange([...new Set(parts[kind].groups(tenantId, beginning))], (name) => name, range);
    },
    async erase(tenantId, mark, namespace) {
      erasures.require(tenantId, mark);
      if (namespace !== undefined) return parts.kv.clear(tenantId, namespace);
      for (const part of Object.values(parts)) part.clear(tenantId);
    },
  };
}

export function memoryPlatform(jobs: MemoryJobs, erasures: Erasures): Omit<PlatformBackend, 'ready' | 'close' | 'sweepExpired'> {
  const tenants = new Map<string, { value: string; version: number }>();
  const directory = new Table<string>();
  return {
    async getTenant(tenantId) {
      return tenants.get(tenantId);
    },
    async putTenant(tenantId, value, ifVersion) {
      const current = tenants.get(tenantId)?.version ?? 0;
      checkVersion(current, ifVersion);
      tenants.set(tenantId, { value, version: current + 1 });
      if (current === 0) erasures.lift(tenantId);
      return current + 1;
    },
    async listTenants(after, fetch) {
      const ids = [...tenants.keys()].filter((id) => after === undefined || compareText(id, after) > 0).sort(compareText);
      return ids.slice(0, fetch).map((tenantId) => ({ tenantId, value: tenants.get(tenantId)?.value as string }));
    },
    async markErasure(tenantId, mark, ifVersion) {
      checkVersion(tenants.get(tenantId)?.version ?? 0, ifVersion);
      return erasures.mark(tenantId, mark);
    },
    async forgetTenant(tenantId, mark) {
      erasures.require(tenantId, mark);
      directory.prune((owner) => owner === tenantId, Number.POSITIVE_INFINITY);
      tenants.delete(tenantId);
    },
    async resolve(kind, key) {
      return directory.get(kind, key);
    },
    async bind(kind, key, tenantId) {
      erasures.refuse(tenantId);
      const owner = directory.get(kind, key) ?? tenantId;
      directory.set([kind, key], owner);
      return owner;
    },
    async unbind(kind, key) {
      return directory.delete(kind, key);
    },
    async leaseJobs(queues, request) {
      return jobs.leaseAny(queues, request);
    },
    async migrate() {
      return [];
    },
  };
}
