import type { BlobBackend, BlobRow, DocumentBackend, DocumentRow, EventBackend, EventRow, KvBackend, KvRow } from '../backend.js';
import { checkVersion, conflict, type KeyRange } from '../front/checks.js';
import { chunks, first, untilSettled, valuesOf, type SqlDatabase, type SqlTx, type SqlValue } from './database.js';

/*
 * Every statement here that touches a tenant table names the tenant itself: as `$1`, compared
 * with `tenant_id` in each filter, and first in each inserted row. PostgreSQL's row-level security is a second,
 * separate barrier. tools/mutate-store-tenant-filters.mjs finds the filters by their text,
 * so write new ones the same way.
 */

const KV = 'key, value, version, expires_at AS "expiresAt"';

/** Condition and parameters for a key range, numbered from `$start`. */
function rangeSql(range: KeyRange, start: number): { sql: string; params: SqlValue[] } {
  const sql = `key >= $${start} AND (CAST($${start + 1} AS text) IS NULL OR key < $${start + 1}) AND (CAST($${start + 2} AS text) IS NULL OR key > $${start + 2})
    ORDER BY key LIMIT $${start + 3}`;
  return { sql, params: [range.from, range.until ?? null, range.after ?? null, range.fetch] };
}

export function sqlKv(db: SqlDatabase): KvBackend {
  const isLive = (row: KvRow | undefined, now: number): row is KvRow => row !== undefined && (row.expiresAt === null || row.expiresAt > now);
  const lockRow = (tx: SqlTx, key: SqlValue[]): Promise<KvRow | undefined> =>
    first<KvRow>(tx, `SELECT ${KV} FROM kv WHERE tenant_id = $1 AND namespace = $2 AND key = $3${tx.dialect.lock}`, key);
  const remove = (tx: SqlTx, key: SqlValue[]): Promise<number> => tx.run('DELETE FROM kv WHERE tenant_id = $1 AND namespace = $2 AND key = $3', key);
  const removeExpired = async (tx: SqlTx, key: SqlValue[]): Promise<void> => {
    // It may have been written again since it was read.
    if (!isLive(await lockRow(tx, key), tx.now)) await remove(tx, key);
  };
  return {
    async get(tenantId, namespace, key) {
      const { row, now } = await db.tenant(tenantId, 'read', async (tx) => ({
        row: await first<KvRow>(tx, `SELECT ${KV} FROM kv WHERE tenant_id = $1 AND namespace = $2 AND key = $3`, [tenantId, namespace, key]),
        now: tx.now,
      }));
      if (isLive(row, now)) return row;
      // The answer does not depend on this deletion, and the sweep repeats it if it fails.
      if (row) await db.tenant(tenantId, 'write', (tx) => removeExpired(tx, [tenantId, namespace, key])).catch(() => undefined);
      return undefined;
    },
    write: (tenantId, namespace, key, ifVersion, compute) =>
      db.tenant(tenantId, 'write', (tx) =>
        untilSettled(async () => {
          const row = await lockRow(tx, [tenantId, namespace, key]);
          const current = isLive(row, tx.now) ? row : undefined;
          checkVersion(current?.version ?? 0, ifVersion);
          const next = { key, version: (current?.version ?? 0) + 1, ...compute(current, tx.now) };
          const params = [tenantId, namespace, key, next.value, next.version, next.expiresAt];
          const written = row
            ? await tx.run('UPDATE kv SET value = $4, version = $5, expires_at = $6 WHERE tenant_id = $1 AND namespace = $2 AND key = $3', params)
            : await tx.run('INSERT INTO kv (tenant_id, namespace, key, value, version, expires_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING', params);
          return written > 0 ? next : undefined;
        })),
    delete: (tenantId, namespace, key, ifVersion) =>
      db.tenant(tenantId, 'write', async (tx) => {
        const row = await lockRow(tx, [tenantId, namespace, key]);
        const current = isLive(row, tx.now) ? row : undefined;
        checkVersion(current?.version ?? 0, ifVersion);
        await remove(tx, [tenantId, namespace, key]);
        return current !== undefined;
      }),
    list: (tenantId, namespace, range) =>
      db.tenant(tenantId, 'read', (tx) => {
        const { sql, params } = rangeSql(range, 4);
        return tx.all<KvRow>(`SELECT ${KV} FROM kv WHERE tenant_id = $1 AND namespace = $2 AND (expires_at IS NULL OR expires_at > $3) AND ${sql}`, [tenantId, namespace, tx.now, ...params]);
      }),
  };
}

const DOCUMENT = 'id, value, version, created_at AS "createdAt", updated_at AS "updatedAt"';

export function sqlDocuments(db: SqlDatabase): DocumentBackend {
  const lockRow = (tx: SqlTx, key: SqlValue[]): Promise<DocumentRow | undefined> =>
    first<DocumentRow>(tx, `SELECT ${DOCUMENT} FROM documents WHERE tenant_id = $1 AND collection = $2 AND id = $3${tx.dialect.lock}`, key);
  return {
    get: (tenantId, collection, id) =>
      db.tenant(tenantId, 'read', (tx) => first<DocumentRow>(tx, `SELECT ${DOCUMENT} FROM documents WHERE tenant_id = $1 AND collection = $2 AND id = $3`, [tenantId, collection, id])),
    put: (tenantId, collection, id, value, fields, ifVersion) =>
      db.tenant(tenantId, 'write', (tx) =>
        untilSettled(async () => {
          const current = await lockRow(tx, [tenantId, collection, id]);
          checkVersion(current?.version ?? 0, ifVersion);
          const next = { id, value, version: (current?.version ?? 0) + 1, createdAt: current?.createdAt ?? tx.now, updatedAt: tx.now };
          const params = [tenantId, collection, id, value, fields, next.version, tx.now];
          const written = current
            ? await tx.run('UPDATE documents SET value = $4, fields = $5, version = $6, updated_at = $7 WHERE tenant_id = $1 AND collection = $2 AND id = $3', params)
            : await tx.run('INSERT INTO documents (tenant_id, collection, id, value, fields, version, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7) ON CONFLICT DO NOTHING', params);
          return written > 0 ? next : undefined;
        })),
    delete: (tenantId, collection, id, ifVersion) =>
      db.tenant(tenantId, 'write', async (tx) => {
        const current = await lockRow(tx, [tenantId, collection, id]);
        checkVersion(current?.version ?? 0, ifVersion);
        await tx.run('DELETE FROM documents WHERE tenant_id = $1 AND collection = $2 AND id = $3', [tenantId, collection, id]);
        return current !== undefined;
      }),
    query: (tenantId, collection, { where, orderBy, descending, after, fetch }) =>
      db.tenant(tenantId, 'read', (tx) => {
        const params: SqlValue[] = [tenantId, collection];
        const bind = (value: SqlValue): string => `$${params.push(value)}`;
        const field = (name: string): string => `fields ->> CAST(${bind(name)} AS text)`;
        const sort = (orderBy === undefined ? "''" : `COALESCE(${field(orderBy)}, '')`) + tx.dialect.byCodePoint;
        const filters = where.map(([name, value]) => ` AND ${field(name)} = ${bind(value)}`).join('');
        const [comparison, order] = descending ? ['<', 'DESC'] : ['>', 'ASC'];
        const from = after ? ` AND (${sort}, id) ${comparison} (${bind(after.sort)}, ${bind(after.id)})` : '';
        return tx.all<DocumentRow & { sort: string }>(
          `SELECT ${DOCUMENT}, ${sort} AS "sort" FROM documents WHERE tenant_id = $1 AND collection = $2${filters}${from}
           ORDER BY "sort" ${order}, id ${order} LIMIT ${bind(fetch)}`,
          params,
        );
      }),
  };
}

export function sqlEvents(db: SqlDatabase): EventBackend {
  return {
    append: (tenantId, stream, events, expected) =>
      db.tenant(tenantId, 'write', async (tx) => {
        await db.announce(tx);
        // Taking the numbers locks the stream's row, so appends to one stream run one after another.
        const taken = await first<{ last: number }>(
          tx,
          `INSERT INTO event_streams (tenant_id, stream, last_sequence, first_retained, position) VALUES ($1, $2, $3, 1, ${tx.dialect.position})
           ON CONFLICT (tenant_id, stream) DO UPDATE SET last_sequence = event_streams.last_sequence + excluded.last_sequence, position = excluded.position
           RETURNING last_sequence AS "last"`,
          [tenantId, stream, events.length],
        );
        const last = (taken as { last: number }).last;
        const before = last - events.length;
        if (expected !== undefined && expected !== before) throw conflict('the stream does not end at the expected sequence');
        const rows = events.map(({ type, data }, index) => [tenantId, stream, before + index + 1, type, data, tx.now]);
        for (const chunk of chunks(rows)) {
          const { sql, params } = valuesOf(chunk);
          await tx.run(`INSERT INTO events (tenant_id, stream, sequence, type, data, recorded_at) VALUES ${sql}`, params);
        }
        return last;
      }),
    read: (tenantId, stream, after, limit) =>
      db.tenant(tenantId, 'read', (tx) =>
        tx.all<EventRow>(
          `SELECT sequence, type, data, recorded_at AS "recordedAt" FROM events WHERE tenant_id = $1 AND stream = $2 AND sequence > $3 ORDER BY sequence${limit === undefined ? '' : ' LIMIT $4'}`,
          [tenantId, stream, after, ...(limit === undefined ? [] : [limit])],
        )),
    bounds: (tenantId, stream) =>
      db.tenant(tenantId, 'read', async (tx) => {
        const row = await first<{ last: number; firstRetained: number }>(
          tx,
          'SELECT last_sequence AS "last", first_retained AS "firstRetained" FROM event_streams WHERE tenant_id = $1 AND stream = $2',
          [tenantId, stream],
        );
        return { last: row?.last ?? 0, firstRetained: row?.firstRetained ?? 1 };
      }),
    trim: (tenantId, stream, before) =>
      db.tenant(tenantId, 'write', async (tx) => {
        const params = [tenantId, stream, before];
        await tx.run(
          `UPDATE event_streams SET first_retained = CASE WHEN $3 > last_sequence THEN last_sequence + 1 WHEN $3 > first_retained THEN $3 ELSE first_retained END
           WHERE tenant_id = $1 AND stream = $2`,
          params,
        );
        return tx.run('DELETE FROM events WHERE tenant_id = $1 AND stream = $2 AND sequence < $3', params);
      }),
  };
}

const BLOB = 'key, size, digest, content_type AS "contentType", created_at AS "createdAt"';

export function sqlBlobs(db: SqlDatabase): BlobBackend {
  return {
    put: (tenantId, blob, bytes) =>
      db.tenant(tenantId, 'write', async (tx) => {
        await tx.run(
          `INSERT INTO blobs (tenant_id, key, size, digest, content_type, created_at, bytes) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (tenant_id, key) DO UPDATE SET size = excluded.size, digest = excluded.digest, content_type = excluded.content_type, created_at = excluded.created_at, bytes = excluded.bytes`,
          [tenantId, blob.key, blob.size, blob.digest, blob.contentType, tx.now, bytes],
        );
        return { ...blob, createdAt: tx.now };
      }),
    get: (tenantId, key) =>
      db.tenant(tenantId, 'read', async (tx) => {
        const found = await first<BlobRow & { bytes: Uint8Array | null }>(tx, `SELECT ${BLOB}, bytes FROM blobs WHERE tenant_id = $1 AND key = $2`, [tenantId, key]);
        return found && { row: found, bytes: found.bytes ?? new Uint8Array() };
      }),
    delete: (tenantId, key) => db.tenant(tenantId, 'write', async (tx) => (await tx.run('DELETE FROM blobs WHERE tenant_id = $1 AND key = $2', [tenantId, key])) > 0),
    list: (tenantId, range, beginning) =>
      db.tenant(tenantId, 'read', (tx) => {
        const { sql, params } = rangeSql(range, 2);
        const begins = beginning === undefined ? '' : ` AND substr(bytes, 1, ${beginning.byteLength}) = $6`;
        return tx.all<BlobRow>(`SELECT ${BLOB} FROM blobs WHERE tenant_id = $1${begins} AND ${sql}`, [tenantId, ...params, ...(beginning === undefined ? [] : [beginning])]);
      }),
  };
}
