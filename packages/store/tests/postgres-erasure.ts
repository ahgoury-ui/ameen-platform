import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes } from '@ameen/kernel';
import { refused, sampleTenant } from '../src/conformance/harness.js';
import type { PostgresStore } from '../src/index.js';
import { TABLES, clear, connect, letGo, query, waitFor, type TestDatabase } from './postgres-admin.js';
import { a, b, fillBoth, openRaw, openStore, root } from './postgres-opened.js';

const rowsOf = async (database: TestDatabase, tenant: string): Promise<number> => {
  const counts = await query<{ n: string }>(database.admin, TABLES.map((table) => `SELECT count(*) AS n FROM ameen.${table} WHERE tenant_id = '${tenant}'`).join(' UNION ALL '));
  return counts.reduce((sum, { n }) => sum + Number(n), 0);
};

export function registerErasure(database: TestDatabase): void {
  const alone = (name: string, body: () => Promise<void>): void => void test(name, async () => {
    await clear(database);
    try {
      await body();
    } finally {
      await clear(database);
    }
  });
  alone('a write that began before an erasure is waited for and erased; one that begins after is refused', async () => {
    await fillBoth(database);
    const { platform } = openStore({ url: database.service });
    const raw = openRaw(database.service);
    const [begun, goOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const insert = "INSERT INTO kv VALUES ('tenant-a', 'late', 'k', '1', 1)";
    const slow = raw.tenant(a.tenantId, 'write', async (tx) => {
      begun.resolve();
      await goOn.promise;
      return tx.run(insert, []);
    });
    await begun.promise;
    const erased = platform.tenants.erase(root, a.tenantId);
    // It has marked the tenant and waits for the write.
    await waitFor(async () => (await query(database.admin, 'SELECT 1 FROM ameen.erasures')).length === 1, 'the erasure has begun');
    // One that begins now waits in line behind the erasure.
    const later = refused(openRaw(database.service).tenant(a.tenantId, 'write', (tx) => tx.run(insert.replace("'k'", "'other'"), [])), ErrorCodes.NOT_FOUND);
    goOn.resolve();
    assert.equal(await slow, 1);
    await later;
    await erased;
    assert.deepEqual([await rowsOf(database, 'tenant-a'), await rowsOf(database, 'tenant-b')], [0, TABLES.length]);
  });

  alone('a write waits for its place beside an erasure no longer than a statement may take, and then waits no more', async () => {
    const limit = 2000;
    const { storage } = openStore({ url: database.service, statementTimeoutMs: limit });
    // It has its connection before anything is measured, however long this machine takes to open the first.
    await waitFor(() => storage.kv.set(a, 'n', 'k', 1).then(() => true, () => false), 'the store has its connection');
    const holder = await connect(database.admin);
    await holder.query('BEGIN');
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('ameen.tenant:tenant-a', 0))");
    try {
      const began = Date.now();
      await refused(storage.kv.set(a, 'n', 'k', 2), ErrorCodes.UNAVAILABLE);
      // The client itself gives up only two seconds after that, and leaves the server waiting.
      assert.ok(Date.now() - began < limit + 2000, String(Date.now() - began));
      // Of this database only: other test files wait for locks in theirs.
      assert.deepEqual(await query(database.admin, "SELECT 1 FROM pg_locks WHERE NOT granted AND locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"), []);
      await storage.kv.set(b, 'n', 'k', 2);
    } finally {
      await letGo(holder);
    }
    await storage.kv.set(a, 'n', 'k', 3);
  });

  alone('many writers on two nodes while the tenant is erased leave no row and no host name behind', async () => {
    const nodes = [openStore({ url: database.service }), openStore({ url: database.service })];
    const at = nodes[0] as PostgresStore;
    await at.platform.tenants.put(root, sampleTenant('tenant-a'));
    let done = false;
    const outcomes = new Set<string>();
    const writer = async (node: PostgresStore, number: number): Promise<void> => {
      for (let turn = 0; !done; turn += 1) {
        await Promise.all([
          node.storage.kv.set(a, 'race', `${number}.${turn}`, 1), node.storage.events.append(a, `race-${number}`, [{ type: 'e', data: {} }]),
          node.platform.directory.bind(root, 'host', `h${number}-${turn}.example`, a.tenantId),
        ].map((write) => (write as Promise<unknown>).then(() => outcomes.add('written'), (error: { code: string }) => outcomes.add(error.code))));
      }
    };
    const writers = nodes.flatMap((node, index) => [writer(node, index), writer(node, index + 2)]);
    await waitFor(async () => outcomes.has('written'), 'the writers have begun');
    await at.platform.tenants.erase(root, a.tenantId);
    assert.equal(await rowsOf(database, 'tenant-a'), 0);
    await waitFor(async () => outcomes.has(ErrorCodes.NOT_FOUND), 'a late writer was refused');
    done = true;
    await Promise.all(writers);
    assert.deepEqual([...outcomes].sort(), [ErrorCodes.NOT_FOUND, 'written']);
    assert.equal(await rowsOf(database, 'tenant-a'), 0);
    assert.deepEqual(await query(database.admin, "SELECT key FROM ameen.directory WHERE owner = 'tenant-a'"), []);
  });

  alone('an erasure that is cut off is asked for again and goes on; nobody writes for the tenant in between', async () => {
    await fillBoth(database);
    const { platform, storage } = openStore({ url: database.service, statementTimeoutMs: 700 });
    const holder = await connect(database.admin);
    await holder.query('BEGIN');
    await holder.query("SELECT 1 FROM ameen.blobs WHERE tenant_id = 'tenant-a' FOR UPDATE");
    try {
      await refused(platform.tenants.erase(root, a.tenantId), ErrorCodes.TIMEOUT);
    } finally {
      await letGo(holder);
    }
    assert.ok((await rowsOf(database, 'tenant-a')) > 0);
    await refused(storage.kv.set(a, 'n', 'k', 1), ErrorCodes.NOT_FOUND);
    await platform.tenants.erase(root, a.tenantId);
    assert.equal(await rowsOf(database, 'tenant-a'), 0);
  });
}
