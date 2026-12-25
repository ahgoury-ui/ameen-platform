import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { ErrorCodes, createManualClock, platformScope, tenantScope, type PlatformError } from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import { PostgresDatabase } from '../src/postgres/database.js';
import { loadMigrations, parseMigration, type Migration } from '../src/sql/migrations.js';
import { endsAfterClose } from './helpers.js';
import { clear, connect, createDatabase, letGo, query, storeOpener, withPostgres, type TestDatabase } from './postgres-admin.js';

const a = tenantScope('tenant-a');
const root = platformScope();
const stores = storeOpener();
afterEach(stores.closeAll);

function registerLifecycle(database: TestDatabase): void {
  test('a process that closes its store ends', () => endsAfterClose('postgres', database.service));

  test('closing with more calls waiting than there are connections stores them all, soon', async () => {
    await clear(database);
    const { storage, platform } = stores.open({ url: database.service, poolSize: 2 });
    const appends = Array.from({ length: 40 }, () => storage.events.append(a, 's', [{ type: 'e', data: {} }]));
    await platform.close(root);
    assert.deepEqual((await Promise.all(appends)).sort((x, y) => x - y), Array.from({ length: 40 }, (_, index) => index + 1));
  });

  test('closing gives up on calls that hang, after the time it was given, and leaves no connection', async () => {
    await clear(database);
    const name = "SELECT 1 FROM pg_stat_activity WHERE application_name LIKE 'ameen-%' AND datname = current_database()";
    const errors: unknown[] = [];
    const { storage, platform } = stores.open({ url: database.service, poolSize: 2, drainTimeoutMs: 200, onError: (error) => errors.push(error) });
    await storage.kv.set(a, 'n', 'k', 1);
    const blocker = await connect(database.admin);
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM ameen.kv FOR UPDATE');
      const stuck = [1, 2, 3, 4].map(() => refused(storage.kv.set(a, 'n', 'k', 2), ErrorCodes.UNAVAILABLE));
      const started = performance.now();
      await platform.close(root);
      await Promise.all(stuck);
      assert.ok(performance.now() - started < 8_000, 'sooner than any timeout of the driver or the database');
    } finally {
      await letGo(blocker);
    }
    for (let tries = 0; tries < 100 && (await query(database.admin, name)).length > 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual([await query(database.admin, name), errors], [[], []]);
    assert.deepEqual(await query(database.admin, 'SELECT value FROM ameen.kv'), [{ value: '1' }]);
  });

  test('a call that finds no free connection in time is refused as unavailable', async () => {
    await clear(database);
    await stores.open({ url: database.service }).storage.kv.set(a, 'n', 'k', 1);
    // Short enough to wait for, and longer than a busy disk holds up the last write, which must succeed.
    const { storage } = stores.open({ url: database.service, poolSize: 1, statementTimeoutMs: 5_000 });
    const blocker = await connect(database.admin);
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM ameen.kv FOR UPDATE');
      const calls = await Promise.allSettled([1, 2, 3].map(() => storage.kv.set(a, 'n', 'k', 2)));
      for (const call of calls) assert.ok(call.status === 'rejected' && [ErrorCodes.UNAVAILABLE, ErrorCodes.TIMEOUT].includes(call.reason.code));
    } finally {
      await letGo(blocker);
    }
    assert.equal(await storage.kv.set(a, 'n', 'k', 3), 2, 'and the place is free again');
  });

  test('expired entries leave the table, by a read of the key and by the sweep', async () => {
    await clear(database);
    const count = async (): Promise<number> => (await query(database.admin, 'SELECT 1 FROM ameen.kv')).length;
    const clock = createManualClock(1_000_000);
    const quiet = stores.open({ url: database.service, clock });
    await quiet.storage.kv.set(a, 'n', 'kept', 1);
    await quiet.storage.kv.set(a, 'n', 'read', 1, { ttlMs: 10 });
    clock.advance(10);
    assert.equal(await quiet.storage.kv.get(a, 'n', 'read'), undefined);
    assert.equal(await count(), 1);
    for (let n = 0; n < 30; n += 1) await quiet.storage.kv.set(tenantScope(`t${n % 7}`), 'n', `k${n}`, n, { ttlMs: 10 });
    const raw = new PostgresDatabase({ url: database.service, poolSize: 1, clock, pollMs: 1000, statementTimeoutMs: 5000, room: { calls: 100, perTenant: 100 }, vectorSearch: undefined }, () => {}, () => {});
    assert.equal(await raw.sweepExpired(100), 0, 'not before their time');
    clock.advance(10);
    assert.equal(await raw.sweepExpired(20), 20);
    assert.equal(await count(), 11);
    await raw.close(false);
    const sweeping = stores.open({ url: database.service, clock, sweepMs: 20 });
    await sweeping.platform.ready(root);
    for (let tries = 0; tries < 200 && (await count()) > 1; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(await query(database.admin, 'SELECT key FROM ameen.kv'), [{ key: 'kept' }]);
  });
}

const parse = (version: string, sql: string, header = ''): Migration => parseMigration(`${version}.sql`, `-- phase: expand\n${header}${sql};`, 'postgres');

function openMigrator(url: string, migrations: readonly Migration[]): PostgresDatabase {
  return new PostgresDatabase({ url, poolSize: 1, clock: undefined, pollMs: 1000, statementTimeoutMs: 5000, room: { calls: 100, perTenant: 100 }, vectorSearch: undefined, migrations }, () => {}, () => {});
}

function registerMigrations(): void {
  test('each migration is applied on its own, and an index is built online, also after the build failed half-way', async () => {
    const fresh = await createDatabase('steps', { pgvector: false, rowLevelSecurity: true, migrated: false });
    const indexes = (): Promise<unknown[]> => query(fresh.admin, "SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = to_regclass('ameen.\"By Value\"')");
    const versions = async (): Promise<string[]> => (await query<{ version: string }>(fresh.admin, 'SELECT version FROM ameen.schema_migrations ORDER BY 1')).map((row) => row.version);
    const known = [
      ...loadMigrations('postgres'),
      parse('0102_table', 'CREATE TABLE extra (value int)'),
      parse('0103_index', '-- accept: the test makes sure of the values itself\nCREATE UNIQUE INDEX CONCURRENTLY "By Value" ON extra (value)', '-- transaction: none\n'),
      parse('0104_last', 'CREATE TABLE last (value int)'),
    ];
    const migrator = openMigrator(fresh.owner, known);
    try {
      const broken = openMigrator(fresh.owner, [...known.slice(0, -2), parse('0103_broken', 'CREATE TABLE half (value int); CREATE TABLE extra (value int)')]);
      await assert.rejects(broken.migrate(), { code: ErrorCodes.INTERNAL, message: /^migration 0103_broken, statement 2: .*already exists/, details: { migration: '0103_broken', statement: 2 } });
      await broken.close(false);
      assert.deepEqual(await versions(), ['0001_initial', '0002_erasures', '0102_table']);
      assert.deepEqual(await query(fresh.admin, "SELECT to_regclass('ameen.half') AS half"), [{ half: null }]);

      await query(fresh.owner, 'INSERT INTO ameen.extra VALUES (1), (1)');
      await assert.rejects(migrator.migrate(), { message: /^migration 0103_index, statement 1: .*(?:duplicate|unique)/i });
      assert.deepEqual([await versions(), await indexes()], [['0001_initial', '0002_erasures', '0102_table'], [{ valid: false }]], 'the failed build left an invalid index and no record');
      await query(fresh.owner, 'DELETE FROM ameen.extra');
      assert.deepEqual(await migrator.migrate(), ['0103_index', '0104_last']);
      assert.deepEqual(await indexes(), [{ valid: true }]);

      // The process died after the build and before the record.
      await query(fresh.owner, "DELETE FROM ameen.schema_migrations WHERE version >= '0103'", 'DROP TABLE ameen.last');
      assert.deepEqual(await migrator.migrate(), ['0103_index', '0104_last']);
      assert.deepEqual(await migrator.migrate(), []);
    } finally {
      await migrator.close(false);
      await fresh.drop();
    }
  });

  test('an index of the same name counts as built only when it is the one the migration asks for', async () => {
    const fresh = await createDatabase('names', { pgvector: false, rowLevelSecurity: true, migrated: false });
    const index = (sql: string): Migration => parse('0102_index', sql, '-- transaction: none\n');
    const migrate = async (sql: string): Promise<string[]> => {
      const migrator = openMigrator(fresh.owner, [...loadMigrations('postgres'), index(sql)]);
      try {
        return await migrator.migrate();
      } finally {
        await migrator.close(false);
      }
    };
    try {
      await openMigrator(fresh.owner, loadMigrations('postgres')).migrate();
      const existing: [existing: string, same: string, others: string[]][] = [
        ['CREATE INDEX kv_by_value ON ameen.kv (tenant_id, version)', 'CREATE INDEX CONCURRENTLY kv_by_value ON ameen.kv USING btree (tenant_id ASC, "version")',
          ['CREATE INDEX CONCURRENTLY kv_by_value ON kv (tenant_id, value)', 'CREATE INDEX CONCURRENTLY kv_by_value ON kv (version, tenant_id)', 'CREATE INDEX CONCURRENTLY kv_by_value ON kv (tenant_id, version) WHERE version > 1',
            '-- accept: the test needs it to differ\nCREATE UNIQUE INDEX CONCURRENTLY kv_by_value ON kv (tenant_id, version)', 'CREATE INDEX CONCURRENTLY kv_by_value ON vectors (tenant_id, id)']],
        ['CREATE INDEX "Odd ""Name" ON ameen.kv (lower(value)) WHERE version > 1', 'CREATE INDEX CONCURRENTLY "Odd ""Name" ON kv (lower(value)) WHERE (version > 1)', ['CREATE INDEX CONCURRENTLY "Odd ""Name" ON kv (lower(key)) WHERE version > 1']],
      ];
      for (const [sql, same, others] of existing) {
        await query(fresh.owner, sql);
        for (const other of others) {
          const wrong = (error: PlatformError): boolean => error.code === ErrorCodes.CONFLICT && /^migration 0102_index, statement 1: .*it is "CREATE .*wants "CREATE /s.test(error.message);
          await assert.rejects(migrate(other), wrong, other);
        }
        assert.deepEqual(await query(fresh.admin, "SELECT version FROM ameen.schema_migrations WHERE version >= '0102'"), []);
        assert.deepEqual(await migrate(same), ['0102_index']);
        await query(fresh.owner, "DELETE FROM ameen.schema_migrations WHERE version >= '0102'");
      }
      assert.deepEqual(await query(fresh.admin, "SELECT to_regclass('ameen.ameen_index_probe') AS probe"), [{ probe: null }]);
    } finally {
      await fresh.drop();
    }
  });

  test('nodes that start together build an online index once', async () => {
    const fresh = await createDatabase('together', { pgvector: false, rowLevelSecurity: true, migrated: false });
    const known = [...loadMigrations('postgres'), parse('0102_index', 'CREATE INDEX CONCURRENTLY by_value ON kv (value)', '-- transaction: none\n')];
    const nodes = [1, 2, 3].map(() => openMigrator(fresh.owner, known));
    try {
      const applied = await Promise.all(nodes.map((node) => node.migrate()));
      assert.deepEqual(applied.flat().sort(), known.map(({ version }) => version), 'each once, whoever does it');
    } finally {
      for (const node of nodes) await node.close(false);
      await fresh.drop();
    }
  });
}

await withPostgres('closing, expiry and online migrations', async () => {
  const database = await createDatabase('upkeep', { pgvector: false, rowLevelSecurity: true });
  after(database.drop);
  registerLifecycle(database);
  registerMigrations();
});
