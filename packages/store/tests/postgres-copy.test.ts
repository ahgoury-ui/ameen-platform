/** Copies of a PostgreSQL database: with the role for backups, into a new database, behind the same row-level security. */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ErrorCodes } from '@ameen/kernel';
import { eventually, refused } from '../src/conformance/harness.js';
import { PostgresStore, openCopySource } from '../src/index.js';
import { BYTES, HELD_AT_MOST, a, b, carry, fill, fillWide, largestPortion, root } from './copy-kit.js';
import { TABLES, backupUrl, createDatabase, query, withPostgres, type TestDatabase } from './postgres-admin.js';

const ALL = [...TABLES, 'tenants', 'directory', 'erasures'];
/** Every row as text. The place of a change among the transactions is of one server only. */
const everything = async ({ admin }: TestDatabase): Promise<Record<string, unknown>> =>
  Object.fromEntries(await Promise.all(ALL.map(async (table) => [table, (await query<{ row: string }>(admin, `SELECT (to_jsonb(t) - 'position')::text AS row FROM ameen.${table} t ORDER BY 1`)).map(({ row }) => row)] as const)));
const schemas = async ({ admin }: TestDatabase): Promise<number> => (await query(admin, "SELECT 1 FROM pg_namespace WHERE nspname = 'ameen'")).length;

await withPostgres('copies', async () => {
  const from = await createDatabase('copy_from', { pgvector: true, rowLevelSecurity: true });
  const [into, bare] = [await createDatabase('copy_into', { pgvector: false, rowLevelSecurity: true, migrated: false }), await createDatabase('copy_bare', { pgvector: false, rowLevelSecurity: true, migrated: false })];
  const store = new PostgresStore({ url: from.service, poolSize: 4 });
  after(async () => {
    await store.platform.close(root);
    for (const database of [from, into, bare]) await database.drop();
  });
  await fill(store);
  const source = { kind: 'postgres', url: backupUrl(from) } as const;

  test('postgres: a role that is shown a part of the rows makes no copy, and the role for backups writes nothing', async () => {
    for (const url of [from.service, from.owner]) {
      await refused((async () => {
        const opened = await openCopySource({ kind: 'postgres', url });
        try {
          for (const table of opened.shape.tables) for await (const rows of opened.rows(table)) assert.ok(rows);
        } finally {
          await opened.close();
        }
      })(), ErrorCodes.FORBIDDEN);
    }
    await assert.rejects(query(source.url, 'DELETE FROM ameen.kv'), /permission denied/);
    await refused(openCopySource({ kind: 'postgres', url: backupUrl(bare) }), ErrorCodes.UNAVAILABLE);
  });

  test('postgres: while a copy is loaded nobody serves on it, and one that fails leaves the database as empty as it was', async () => {
    const mine = new PostgresStore({ url: into.service, poolSize: 1 });
    const target = await carry(source, { kind: 'postgres', url: into.owner });
    await refused(mine.platform.ready(root), ErrorCodes.UNAVAILABLE);
    const owner = new PostgresStore({ url: into.owner, poolSize: 1 });
    await refused(owner.platform.migrate(root), ErrorCodes.UNAVAILABLE);
    await owner.platform.close(root);
    await refused(carry(source, { kind: 'postgres', url: into.owner }), ErrorCodes.CONFLICT);
    assert.equal(await schemas(into), 1, 'the second did not take away what the first made');
    await target.discard();
    assert.equal(await schemas(into), 0);
    await mine.platform.close(root);
    // A row that the database refuses, after others were taken.
    await assert.rejects(carry(source, { kind: 'postgres', url: into.owner }, { rows: (table, rows) => (table === 'jobs' ? rows.map((row) => row.map((value) => (value === 'queued' ? 'no such state' : value))) : rows) }));
    assert.equal(await schemas(into), 0);
  });

  test('postgres: every row comes back as it was, behind the same walls, and changes after it are heard', async () => {
    const before = await everything(from);
    for (const [table, rows] of Object.entries(before)) if (table !== 'erasures') assert.ok((rows as unknown[]).length > 0, table);
    await (await carry(source, { kind: 'postgres', url: into.owner })).publish();
    assert.deepEqual(await everything(into), before);
    const restored = new PostgresStore({ url: into.service, poolSize: 4, pollMs: 20 });
    await restored.platform.ready(root);
    assert.deepEqual(Buffer.from((await restored.storage.blobs.get(a, 'file'))?.bytes ?? []), Buffer.from(BYTES));
    assert.equal((await restored.storage.vectors.query(b, 'near', { vector: [0.1, 0.2, 0.3], topK: 1 }))[0]?.id, 'v');
    // The application's role sees one tenant at a time here, too.
    assert.deepEqual(await query(into.service, 'SELECT 1 FROM ameen.kv'), []);
    const heard: number[] = [];
    const stop = await restored.platform.watch(root, 'led', ({ sequence }) => void heard.push(sequence));
    await restored.storage.events.append(a, 'ledger', [{ type: 'after', data: {} }]);
    await eventually(() => heard.includes(61), 'a change after the restore is heard');
    await stop();
    await restored.platform.close(root);
    await refused(carry(source, { kind: 'postgres', url: into.owner }), ErrorCodes.CONFLICT);
    assert.deepEqual((await query<{ n: string }>(into.admin, 'SELECT count(*) AS n FROM ameen.kv'))[0]?.n, String((before['kv'] as unknown[]).length));
  });

  // Last: it adds to what the others compare.
  test('postgres: a portion is bounded by its bytes and not only by its rows, in every table with large values', async () => {
    await fillWide(store);
    for (const table of ['blobs', 'documents', 'kv', 'events']) {
      const { most, rows } = await largestPortion(source, table);
      assert.ok(rows >= 24, table);
      assert.ok(most <= HELD_AT_MOST, `${table}: ${most} at once`);
    }
    assert.equal((await largestPortion(source, 'erasures')).rows, 0, 'an empty table is one, too');
  });
});
