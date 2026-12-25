import type { HoldingKind } from '@ameen/kernel';
import type { HoldingBackend } from '../backend.js';
import type { SqlDatabase } from './database.js';

/** Where the name of a group is. `live` leaves out what has expired; its time is parameter 6. */
const GROUPS: Readonly<Record<HoldingKind, { readonly table: string; readonly column: string; readonly live?: string }>> = {
  kv: { table: 'kv', column: 'namespace', live: ' AND (expires_at IS NULL OR expires_at > $6)' },
  documents: { table: 'documents', column: 'collection' },
  events: { table: 'event_streams', column: 'stream' },
  jobs: { table: 'jobs', column: 'queue' },
  vectors: { table: 'vector_collections', column: 'collection' },
};

/** The names of what a tenant holds, and its erasure in one transaction. Filters as in records.ts. */
export function sqlHoldings(db: SqlDatabase): HoldingBackend {
  return {
    names: (tenantId, kind, { from, until, after, fetch }) =>
      db.tenant(tenantId, 'read', async (tx) => {
        const { table, column, live = '' } = GROUPS[kind];
        const rows = await tx.all<{ name: string }>(
          `SELECT ${column} AS "name" FROM ${table} WHERE tenant_id = $1 AND ${column} >= $2 AND (CAST($3 AS text) IS NULL OR ${column} < $3) AND (CAST($4 AS text) IS NULL OR ${column} > $4)${live}
           GROUP BY tenant_id, ${column} ORDER BY ${column} LIMIT $5`,
          [tenantId, from, until ?? null, after ?? null, fetch, ...(live === '' ? [] : [tx.now])],
        );
        return rows.map(({ name }) => name);
      }),
    erase: (tenantId) =>
      db.tenant(tenantId, 'write', async (tx) => {
        await tx.run('DELETE FROM kv WHERE tenant_id = $1', [tenantId]);
        await tx.run('DELETE FROM documents WHERE tenant_id = $1', [tenantId]);
        await tx.run('DELETE FROM events WHERE tenant_id = $1', [tenantId]);
        await tx.run('DELETE FROM event_streams WHERE tenant_id = $1', [tenantId]);
        await tx.run('DELETE FROM jobs WHERE tenant_id = $1', [tenantId]);
        await tx.run('DELETE FROM vectors WHERE tenant_id = $1', [tenantId]);
        await tx.run('DELETE FROM vector_collections WHERE tenant_id = $1', [tenantId]);
        await tx.run('DELETE FROM blobs WHERE tenant_id = $1', [tenantId]);
      }),
  };
}
