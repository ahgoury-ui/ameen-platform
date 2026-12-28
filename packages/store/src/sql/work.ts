import type { TenantId } from '@ameen/kernel';
import type { Backend, JobBackend, JobRow, LeaseRequest, LeaseRow, PlatformBackend, VectorBackend } from '../backend.js';
import { checkVersion, invalid } from '../front/checks.js';
import type { FieldFilter } from '../front/fields.js';
import { assertOpen, chunks, first, untilSettled, valuesOf, type SqlDatabase, type SqlTx, type SqlValue } from './database.js';
import { sqlHoldings } from './holdings.js';
import { sqlBlobs, sqlDocuments, sqlEvents, sqlKv } from './records.js';

type StoredJob = Omit<JobRow, 'readAt'>;
export type OwnedJob = StoredJob & { readonly tenantId: string };

const JOB = `id, queue, payload, status, attempts, run_at AS "runAt", dedupe_key AS "dedupeKey", max_attempts AS "maxAttempts",
  created_at AS "createdAt", available_at AS "availableAt", lease_token AS "leaseToken", tenant_id AS "tenantId"`;
const DUE = "status IN ('queued', 'leased') AND available_at <=";

const usedUp = (job: StoredJob): boolean => job.maxAttempts !== null && job.attempts >= job.maxAttempts;

function finish(tx: SqlTx, tenantId: string, id: string, status: 'done' | 'failed', error: string | null): Promise<number> {
  return tx.run('UPDATE jobs SET status = $3, lease_token = NULL, last_error = COALESCE($4, last_error) WHERE tenant_id = $1 AND id = $2', [tenantId, id, status, error]);
}

/**
 * Leases the jobs that `due` selects, oldest first, until the tokens run out. A job whose last
 * attempt ran out is closed instead. The rows are locked, so no other worker sees them meanwhile.
 */
export async function takeJobs(tx: SqlTx, request: LeaseRequest, due: (limit: number) => Promise<OwnedJob[]>): Promise<(OwnedJob & { leaseToken: string })[]> {
  const taken: (OwnedJob & { leaseToken: string })[] = [];
  const { tokens, workerId, leaseMs } = request;
  while (taken.length < tokens.length) {
    const jobs = await due(tokens.length - taken.length);
    if (jobs.length === 0) break;
    for (const job of jobs) {
      if (usedUp(job)) {
        await finish(tx, job.tenantId, job.id, 'failed', null);
        continue;
      }
      const leaseToken = tokens[taken.length] as string;
      const availableAt = tx.now + leaseMs;
      await tx.run(
        "UPDATE jobs SET status = 'leased', lease_token = $3, leased_by = $4, attempts = attempts + 1, available_at = $5 WHERE tenant_id = $1 AND id = $2",
        [job.tenantId, job.id, leaseToken, workerId, availableAt],
      );
      taken.push({ ...job, status: 'leased', leaseToken, availableAt, attempts: job.attempts + 1 });
    }
  }
  return taken;
}

/** Due jobs of any tenant. Only for a database without row-level security; PostgreSQL has a function for it. */
export async function takeAnyJobs(tx: SqlTx, queues: readonly string[], request: LeaseRequest): Promise<LeaseRow[]> {
  const names = queues.map((_, index) => `$${index + 3}`).join(', ');
  const taken = await takeJobs(tx, request, (limit) =>
    tx.all<OwnedJob>(`SELECT ${JOB} FROM jobs WHERE queue IN (${names}) AND ${DUE} $1 ORDER BY available_at, id LIMIT $2`, [tx.now, limit, ...queues]));
  return taken.map(({ tenantId, id, queue, leaseToken, availableAt }) => ({ tenantId, jobId: id, queue, leaseToken, leaseExpiresAt: availableAt }));
}

/** Deletes jobs that are finished as stored, or whose lease ran out on the last attempt, which nobody has written down yet. */
function purgeFinished(db: SqlDatabase, tenantId: TenantId, createdBefore: number, queue: string | null): Promise<number> {
  return db.tenant(tenantId, 'write', (tx) =>
    tx.run(
      `DELETE FROM jobs WHERE tenant_id = $1 AND created_at < $2${queue === null ? '' : ' AND queue = $4'}
       AND (status IN ('done', 'failed') OR (status = 'leased' AND available_at <= $3 AND max_attempts IS NOT NULL AND attempts >= max_attempts))`,
      queue === null ? [tenantId, createdBefore, tx.now] : [tenantId, createdBefore, tx.now, queue],
    ));
}

export function sqlJobs(db: SqlDatabase): JobBackend {
  const read = (tx: SqlTx, row: StoredJob | undefined): JobRow | undefined => row && { ...row, readAt: tx.now };
  const HELD = "WHERE tenant_id = $1 AND id = $2 AND lease_token = $3 AND status = 'leased' AND available_at > $4";
  return {
    enqueue: (tenantId, job) =>
      db.tenant(tenantId, 'write', (tx) =>
        untilSettled(async () => {
          if (job.dedupeKey !== null) {
            const existing = await first<StoredJob>(
              tx,
              `SELECT ${JOB} FROM jobs WHERE tenant_id = $1 AND queue = $2 AND dedupe_key = $3 AND status IN ('queued', 'leased')${tx.dialect.lock}`,
              [tenantId, job.queue, job.dedupeKey],
            );
            if (existing && !(existing.status === 'leased' && existing.availableAt <= tx.now && usedUp(existing))) return existing.id;
            if (existing) await finish(tx, tenantId, existing.id, 'failed', null);
          }
          const written = await tx.run(
            `INSERT INTO jobs (tenant_id, id, queue, payload, status, attempts, run_at, dedupe_key, max_attempts, created_at, available_at)
             VALUES ($1, $2, $3, $4, 'queued', 0, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
            [tenantId, job.id, job.queue, job.payload, job.runAt, job.dedupeKey, job.maxAttempts, tx.now, Math.max(job.runAt ?? tx.now, tx.now)],
          );
          return written > 0 ? job.id : undefined;
        })),
    lease: (tenantId, queue, request) =>
      db.tenant(tenantId, 'write', async (tx) => {
        const taken = await takeJobs(tx, request, (limit) =>
          tx.all<OwnedJob>(`SELECT ${JOB} FROM jobs WHERE tenant_id = $1 AND queue = $2 AND ${DUE} $3 ORDER BY available_at, id LIMIT $4${tx.dialect.skipLocked}`, [tenantId, queue, tx.now, limit]));
        return taken.map((job) => ({ ...job, readAt: tx.now }));
      }),
    held: (tenantId, jobId, token, extendMs) =>
      db.tenant(tenantId, 'write', async (tx) => {
        const key = [tenantId, jobId, token, tx.now];
        const row = extendMs === undefined
          ? await first<StoredJob>(tx, `SELECT ${JOB} FROM jobs ${HELD}`, key)
          : await first<StoredJob>(tx, `UPDATE jobs SET available_at = $5 ${HELD} RETURNING ${JOB}`, [...key, tx.now + extendMs]);
        return read(tx, row);
      }),
    settle: (tenantId, jobId, token, { error, retryAt }) =>
      db.tenant(tenantId, 'write', async (tx) => {
        const job = await first<StoredJob>(tx, `SELECT ${JOB} FROM jobs ${HELD}${tx.dialect.lock}`, [tenantId, jobId, token, tx.now]);
        if (!job) return false;
        if (error === undefined || retryAt === undefined || usedUp(job)) {
          await finish(tx, tenantId, jobId, error === undefined ? 'done' : 'failed', error ?? null);
          return true;
        }
        await tx.run(
          "UPDATE jobs SET status = 'queued', lease_token = NULL, last_error = $3, run_at = $4, available_at = $5 WHERE tenant_id = $1 AND id = $2",
          [tenantId, jobId, error, retryAt, Math.max(retryAt, tx.now)],
        );
        return true;
      }),
    get: (tenantId, jobId) =>
      db.tenant(tenantId, 'read', async (tx) => read(tx, await first<StoredJob>(tx, `SELECT ${JOB} FROM jobs WHERE tenant_id = $1 AND id = $2`, [tenantId, jobId]))),
    purge: (tenantId, createdBefore, queue) => purgeFinished(db, tenantId, createdBefore, queue),
  };
}

export function sqlVectors(db: SqlDatabase): VectorBackend {
  const holdsVectors = async (tx: SqlTx, key: readonly SqlValue[]): Promise<boolean> =>
    (await first(tx, 'SELECT id FROM vectors WHERE tenant_id = $1 AND collection = $2 LIMIT 1', key)) !== undefined;
  const mismatch = (is: number, given: number): Error => invalid(`the vectors of this collection have ${is} numbers, not ${given}`);
  return {
    upsert: (tenantId, collection, items) =>
      db.tenant(tenantId, 'write', async (tx) => {
        const length = items[0]?.vector.length ?? 0;
        const key = [tenantId, collection];
        // Locks the collection's row, so its length cannot change while vectors of that length are added.
        const stored = await first<{ dimension: number }>(
          tx,
          `INSERT INTO vector_collections (tenant_id, collection, dimension) VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id, collection) DO UPDATE SET dimension = vector_collections.dimension RETURNING dimension`,
          [...key, length],
        );
        if (stored && stored.dimension !== length) {
          if (await holdsVectors(tx, key)) throw mismatch(stored.dimension, length);
          await tx.run('UPDATE vector_collections SET dimension = $3 WHERE tenant_id = $1 AND collection = $2', [...key, length]);
        }
        for (const chunk of chunks(items)) {
          const { sql, params } = valuesOf(chunk.map((item) => [tenantId, collection, item.id, tx.dialect.vector(item.vector), item.metadata, item.fields]));
          await tx.run(
            `INSERT INTO vectors (tenant_id, collection, id, embedding, metadata, fields) VALUES ${sql}
             ON CONFLICT (tenant_id, collection, id) DO UPDATE SET embedding = excluded.embedding, metadata = excluded.metadata, fields = excluded.fields`,
            params,
          );
        }
      }),
    query: (tenantId, collection, vector, topK, filter: FieldFilter) =>
      db.tenant(tenantId, 'read', async (tx) => {
        const key = [tenantId, collection];
        const stored = await first<{ dimension: number }>(tx, 'SELECT dimension FROM vector_collections WHERE tenant_id = $1 AND collection = $2', key);
        if (!stored) return [];
        if (stored.dimension !== vector.length) {
          if (await holdsVectors(tx, key)) throw mismatch(stored.dimension, vector.length);
          return [];
        }
        const params: SqlValue[] = [...key, tx.dialect.vector(vector)];
        const bind = (value: SqlValue): string => `$${params.push(value)}`;
        const filters = filter.map(([name, value]) => ` AND fields ->> CAST(${bind(name)} AS text) = ${bind(value)}`).join('');
        const limit = bind(topK);
        return tx.all<{ id: string; score: number; metadata: string }>(
          // The fast score selects everything that could belong to the best; the exact one decides
          // among those. So all databases return the same order, however close the scores are.
          `WITH near AS MATERIALIZED (SELECT id, ${tx.dialect.nearness('$3')} AS s FROM vectors WHERE tenant_id = $1 AND collection = $2${filters}),
             cut AS (SELECT min(s) AS s FROM (SELECT s FROM near ORDER BY s DESC LIMIT ${limit}) AS best)
           SELECT v.id, v.metadata, ${tx.dialect.similarity('$3')} AS "score"
           FROM near JOIN cut ON near.s >= cut.s - ${bind(tx.dialect.margin(vector.length))} JOIN vectors v ON v.tenant_id = $1 AND v.collection = $2 AND v.id = near.id
           ORDER BY "score" DESC, v.id LIMIT ${limit}`,
          params,
        );
      }),
    delete: (tenantId, collection, ids) =>
      db.tenant(tenantId, 'write', (tx) =>
        tx.run(`DELETE FROM vectors WHERE tenant_id = $1 AND collection = $2 AND id IN (${ids.map((_, index) => `$${index + 3}`).join(', ')})`, [tenantId, collection, ...ids])),
  };
}

/** The registry and the directory. These tables hold no tenant data and are reached only through the platform port. */
export function sqlPlatform(db: SqlDatabase): PlatformBackend {
  const lockTenant = (tx: SqlTx, tenantId: string): Promise<{ version: number } | undefined> => first(tx, `SELECT version FROM tenants WHERE id = $1${tx.dialect.lock}`, [tenantId]);
  return {
    getTenant: (tenantId) => db.platform('read', (tx) => first(tx, 'SELECT value, version FROM tenants WHERE id = $1', [tenantId])),
    putTenant: (tenantId, value, ifVersion) =>
      db.platform('write', (tx) =>
        untilSettled(async () => {
          const current = await lockTenant(tx, tenantId);
          checkVersion(current?.version ?? 0, ifVersion);
          const version = (current?.version ?? 0) + 1;
          const written = await tx.run(
            current ? 'UPDATE tenants SET value = $2, version = $3 WHERE id = $1' : 'INSERT INTO tenants (id, value, version) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [tenantId, value, version],
          );
          // One made again may write again.
          if (written > 0 && !current) await tx.run('DELETE FROM erasures WHERE id = $1', [tenantId]);
          return written > 0 ? version : undefined;
        })),
    listTenants: (after, fetch) =>
      db.platform('read', (tx) => tx.all('SELECT id AS "tenantId", value FROM tenants WHERE id > $1 ORDER BY id LIMIT $2', [after ?? '', fetch])),
    markErasure: (tenantId, mark, ifVersion) =>
      db.platform('write', async (tx) => {
        checkVersion((await lockTenant(tx, tenantId))?.version ?? 0, ifVersion);
        await tx.run('INSERT INTO erasures (id, mark) VALUES ($1, $2) ON CONFLICT DO NOTHING', [tenantId, mark]);
        return (await first<{ mark: string }>(tx, 'SELECT mark FROM erasures WHERE id = $1', [tenantId]))?.mark ?? mark;
      }),
    forgetTenant: (tenantId, mark) =>
      db.platform('write', async (tx) => {
        // Also waits for a key that is being bound to it, so that the deletion sees that one too.
        await lockTenant(tx, tenantId);
        assertOpen((await first(tx, `SELECT mark FROM erasures WHERE id = $1 AND mark = $2${tx.dialect.lock}`, [tenantId, mark])) !== undefined, mark);
        await tx.run('DELETE FROM directory WHERE owner = $1', [tenantId]);
        await tx.run('DELETE FROM tenants WHERE id = $1', [tenantId]);
      }),
    resolve: (kind, key) =>
      db.platform('read', async (tx) => (await first<{ owner: string }>(tx, 'SELECT owner FROM directory WHERE kind = $1 AND key = $2', [kind, key]))?.owner),
    bind: (kind, key, tenantId) =>
      db.platform('write', (tx) =>
        untilSettled(async () => {
          await lockTenant(tx, tenantId);
          assertOpen((await first(tx, 'SELECT mark FROM erasures WHERE id = $1', [tenantId])) === undefined, undefined);
          await tx.run('INSERT INTO directory (kind, key, owner) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [kind, key, tenantId]);
          return (await first<{ owner: string }>(tx, 'SELECT owner FROM directory WHERE kind = $1 AND key = $2', [kind, key]))?.owner;
        })),
    unbind: (kind, key) => db.platform('write', async (tx) => (await tx.run('DELETE FROM directory WHERE kind = $1 AND key = $2', [kind, key])) > 0),
    leaseJobs: (queues, request) => db.leaseJobs(queues, request),
    migrate: (options) => db.migrate(options),
    ready: () => db.ready(),
    sweepExpired: (limit) => db.sweepExpired(limit),
    close: (force) => db.close(force),
  };
}

export function sqlBackend(db: SqlDatabase): Backend {
  return { kv: sqlKv(db), documents: sqlDocuments(db), events: sqlEvents(db), jobs: sqlJobs(db), vectors: sqlVectors(db), blobs: sqlBlobs(db), holdings: sqlHoldings(db), platform: sqlPlatform(db) };
}
