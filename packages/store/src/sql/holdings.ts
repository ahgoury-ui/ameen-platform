import type { HoldingKind } from '@ameen/kernel';
import type { HoldingBackend } from '../backend.js';
import type { SqlDatabase } from './database.js';

/** Where the name of a group is. `live` leaves out what has expired; its time is parameter 6. `text`: where the text of what the group holds is, and in which table if not in that of the names. */
const GROUPS: Readonly<Record<HoldingKind, { readonly table: string; readonly column: string; readonly live?: string; readonly text?: { readonly table?: string; readonly column: string } }>> = {
  kv: { table: 'kv', column: 'namespace', live: ' AND (expires_at IS NULL OR expires_at > $6)', text: { column: 'value' } },
  documents: { table: 'documents', column: 'collection', text: { column: 'value' } },
  events: { table: 'event_streams', column: 'stream', text: { table: 'events', column: 'data' } },
  jobs: { table: 'jobs', column: 'queue', text: { column: 'payload' } },
  vectors: { table: 'vector_collections', column: 'collection' },
};

/**
 * What is erased, in this order, and how many rows at most in one transaction: each must end well
 * within the time a statement may take, however much the tenant holds. A blob is one large row.
 */
const PARTS: readonly { readonly table: string; readonly key: string; readonly rows: number }[] = [
  { table: 'kv', key: 'tenant_id, namespace, key', rows: 1000 },
  { table: 'documents', key: 'tenant_id, collection, id', rows: 500 },
  { table: 'events', key: 'tenant_id, stream, sequence', rows: 1000 },
  { table: 'event_streams', key: 'tenant_id, stream', rows: 1000 },
  { table: 'jobs', key: 'tenant_id, id', rows: 1000 },
  { table: 'vectors', key: 'tenant_id, collection, id', rows: 500 },
  { table: 'vector_collections', key: 'tenant_id, collection', rows: 1000 },
  { table: 'blobs', key: 'tenant_id, key', rows: 20 },
];

/** The names of what a tenant holds, and its erasure. Filters as in records.ts. */
export function sqlHoldings(db: SqlDatabase): HoldingBackend {
  return {
    names: (tenantId, kind, { from, until, after, fetch }, beginning) =>
      db.tenant(tenantId, 'read', async (tx) => {
        const { table, column, live = '', text } = GROUPS[kind];
        if (beginning !== undefined && !text) return [];
        // The same statement, so the same filter, with one condition more: over the rows themselves, where their text is.
        const [rows, begins] = beginning === undefined || !text ? [table, ''] : [text.table ?? table, ` AND substr(${text.column}, 1, ${beginning.length}) = $${live === '' ? 6 : 7}`];
        const found = await tx.all<{ name: string }>(
          `SELECT ${column} AS "name" FROM ${rows} WHERE tenant_id = $1 AND ${column} >= $2 AND (CAST($3 AS text) IS NULL OR ${column} < $3) AND (CAST($4 AS text) IS NULL OR ${column} > $4)${live}${begins}
           GROUP BY tenant_id, ${column} ORDER BY ${column} LIMIT $5`,
          [tenantId, from, until ?? null, after ?? null, fetch, ...(live === '' ? [] : [tx.now]), ...(begins === '' ? [] : [beginning as string])],
        );
        return found.map(({ name }) => name);
      }),
    async erase(tenantId, mark, namespace) {
      // One namespace is a part of the key-value entries: the same statement, so the same filter, with one condition more.
      for (const { table, key, rows } of namespace === undefined ? PARTS : PARTS.slice(0, 1)) {
        const [only, values] = table === 'kv' ? [' AND (CAST($3 AS text) IS NULL OR namespace = $3)', [tenantId, rows, namespace ?? null]] : ['', [tenantId, rows]];
        let gone: number;
        do {
          gone = await db.erasing(tenantId, mark, (tx) => tx.run(`DELETE FROM ${table} WHERE (${key}) IN (SELECT ${key} FROM ${table} WHERE tenant_id = $1${only} LIMIT $2)`, values));
        } while (gone > 0);
      }
    },
  };
}
