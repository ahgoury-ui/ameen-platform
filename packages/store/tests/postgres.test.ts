import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { connect as connectSocket, createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { ErrorCodes, platformScope, systemClock, tenantScope, type ChangeNotice } from '@ameen/kernel';
import { eventually, refused, sampleTenant } from '../src/conformance/harness.js';
import { PostgresStore, type PostgresStoreOptions } from '../src/index.js';
import { PostgresDatabase } from '../src/postgres/database.js';
import { TABLES, clear, connect, connectionsGone, createDatabase, letGo, migrate, query, waitFor, withPostgres, type TestDatabase } from './postgres-admin.js';

const a = tenantScope('tenant-a');
const b = tenantScope('tenant-b');
const root = platformScope();
const event = { type: 'e', data: {} };
const open: { close(): Promise<void> }[] = [];

afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  if (process.env['TEST_POSTGRES_URL']) await connectionsGone();
});

function openStore(options: PostgresStoreOptions): PostgresStore {
  const store = new PostgresStore({ poolSize: 4, onError: () => {}, ...options });
  open.push({ close: () => store.platform.close(root) });
  return store;
}

/** The adapter's own connection path, for statements the adapter would never send. */
function openRaw(url: string): PostgresDatabase {
  const settings = { url, poolSize: 1, clock: systemClock, pollMs: 1000, statementTimeoutMs: 5000, room: { calls: 100, perTenant: 100 }, vectorSearch: undefined };
  const database = new PostgresDatabase(settings, () => {}, () => {});
  open.push({ close: () => database.close(false) });
  return database;
}

/** One row of tenant-a and one of tenant-b in every tenant table. */
async function fillBoth(database: TestDatabase): Promise<void> {
  const { storage } = openStore({ url: database.service });
  for (const scope of [a, b]) {
    await storage.kv.set(scope, 'n', 'k', 1);
    await storage.documents.put(scope, 'c', 'd', {});
    await storage.events.append(scope, 's', [event]);
    await storage.jobs.enqueue(scope, { queue: 'q', payload: {} });
    await storage.vectors.upsert(scope, 'c', [{ id: 'v', vector: [1], metadata: {} }]);
    await storage.blobs.put(scope, 'b', new Uint8Array(1));
  }
}

function registerSecurity(database: TestDatabase): void {
  test('a database whose line goes dead is given up on: a statement does not wait for ever', async () => {
    const target = new URL(database.service);
    // A line that carries everything until it is cut without a word, as when a machine or a network in between disappears.
    let dead = false;
    const sockets: Socket[] = [];
    const line = createServer((near) => {
      const far = connectSocket(Number(target.port || 5432), target.hostname);
      sockets.push(near, far);
      for (const socket of [near, far]) socket.on('error', () => undefined);
      near.on('data', (part) => void (dead || far.write(part)));
      far.on('data', (part) => void (dead || near.write(part)));
    });
    await new Promise<void>((resolve) => void line.listen(0, '127.0.0.1', resolve));
    const through = new URL(database.service);
    through.hostname = '127.0.0.1';
    through.port = String((line.address() as AddressInfo).port);
    const { storage } = openStore({ url: through.href, statementTimeoutMs: 500 });
    try {
      await storage.kv.set(a, 'line', 'k', 1);
      dead = true;
      const asked = Date.now();
      const late = new Promise<string>((resolve) => void setTimeout(() => resolve('still waiting'), 8000).unref());
      const outcome = await Promise.race([storage.kv.get(a, 'line', 'k').then(() => 'answered', (error: { code: string }) => error.code), late]);
      assert.equal(outcome, 'unavailable');
      assert.ok(Date.now() - asked < 6000);
      dead = false;
      assert.equal((await storage.kv.get<number>(a, 'line', 'k'))?.value, 1, 'the dead connection is not used again');
    } finally {
      for (const socket of sockets) socket.destroy();
      line.close();
    }
  });

  test('row-level security alone: a query without a tenant filter returns the rows of the tenant that is set', async () => {
    await fillBoth(database);
    const raw = openRaw(database.service);
    for (const table of TABLES) {
      // One pooled connection serves both tenants in turn.
      for (const scope of [a, b]) {
        const rows = await raw.tenant(scope.tenantId, 'read', (tx) => tx.all(`SELECT DISTINCT tenant_id FROM ${table}`, []));
        assert.deepEqual(rows, [{ tenant_id: scope.tenantId }], table);
      }
      const written = await raw.tenant(a.tenantId, 'write', (tx) => tx.run(`DELETE FROM ${table}`, []));
      assert.ok(written > 0);
      assert.equal((await query(database.admin, `SELECT * FROM ameen.${table} WHERE tenant_id = 'tenant-b'`)).length, 1, `${table}: the rows of the other tenant are still there`);
    }
    await refused(raw.tenant(a.tenantId, 'write', (tx) => tx.run("INSERT INTO kv VALUES ('tenant-b', 'n', 'x', '1', 1)", [])), ErrorCodes.FORBIDDEN);
    await refused(raw.tenant(b.tenantId, 'write', (tx) => tx.run("UPDATE kv SET tenant_id = 'tenant-a'", [])), ErrorCodes.FORBIDDEN);
  });

  test('without a tenant setting nothing is visible and nothing can be written', async () => {
    await fillBoth(database);
    const raw = openRaw(database.service);
    // Used once for a tenant, the setting is empty afterwards, not absent. Both must mean "no tenant".
    await raw.tenant(a.tenantId, 'read', (tx) => tx.all('SELECT 1', []));
    for (const table of TABLES) {
      assert.deepEqual(await raw.platform('read', (tx) => tx.all(`SELECT * FROM ${table}`, [])), [], table);
      assert.deepEqual(await query(database.service, `SELECT * FROM ameen.${table}`), [], `${table}, on a fresh connection`);
      assert.deepEqual(await query(database.owner, `SELECT * FROM ameen.${table}`), [], `${table}, as the owner`);
    }
    for (const tenant of ['tenant-a', '']) {
      const insert = `INSERT INTO ameen.kv VALUES ('${tenant}', 'n', 'x', '1', 1)`;
      await refused(raw.platform('write', (tx) => tx.run(insert, [])), ErrorCodes.FORBIDDEN);
      await assert.rejects(query(database.service, insert), /row-level security/);
    }
  });

  test('the application role cannot reach the platform tables, or the functions that cross tenants, from a tenant transaction', async () => {
    const { platform } = openStore({ url: database.service });
    await platform.directory.bind(root, 'host', 'h', a.tenantId);
    const raw = openRaw(database.service);
    assert.deepEqual(await raw.tenant(a.tenantId, 'read', (tx) => tx.all('SELECT * FROM directory', [])), []);
    await refused(raw.tenant(a.tenantId, 'write', (tx) => tx.run("INSERT INTO tenants VALUES ('x', '{}', 1)", [])), ErrorCodes.FORBIDDEN);
    await refused(raw.tenant(a.tenantId, 'write', (tx) => tx.all("SELECT * FROM lease_jobs(ARRAY['q'], ARRAY['t'], 'w', 1000, 9999999999999)", [])), ErrorCodes.FORBIDDEN);
    await refused(raw.tenant(a.tenantId, 'read', (tx) => tx.all("SELECT * FROM changed_streams(pg_current_snapshot(), pg_current_snapshot(), ARRAY[''], ARRAY['z'], 10, '0', '', '')", [])), ErrorCodes.FORBIDDEN);
    await refused(raw.tenant(a.tenantId, 'read', (tx) => tx.all("SELECT * FROM stream_heads(NULL, ARRAY['tenant-b'], ARRAY['s'])", [])), ErrorCodes.FORBIDDEN);
    await refused(raw.tenant(a.tenantId, 'write', (tx) => tx.all('SELECT sweep_expired(9999999999999, 10)', [])), ErrorCodes.FORBIDDEN);
    // The settings that open the owner's policies open nothing for the application role.
    const found = await query(database.service, 'BEGIN', "SELECT set_config('app.job_dispatch', 'on', true), set_config('app.change_poll', 'on', true), set_config('app.kv_sweep', 'on', true)",
      'SELECT tenant_id FROM ameen.jobs UNION ALL SELECT tenant_id FROM ameen.event_streams UNION ALL SELECT tenant_id FROM ameen.kv');
    assert.deepEqual(found, []);
    for (const statement of ['TRUNCATE ameen.kv', 'ALTER TABLE ameen.kv DISABLE ROW LEVEL SECURITY', 'DROP POLICY tenant_isolation ON ameen.kv', "UPDATE ameen.events SET data = ''", 'SET ROLE ameen_test_owner']) {
      await assert.rejects(query(database.service, statement), { code: '42501' }, statement);
    }
  });

  test('every table with a tenant has forced row-level security, a policy, and the tenant in its key and every index', async () => {
    const tables = await query<{ name: string; enabled: boolean; forced: boolean; tenant: boolean; policies: string[] }>(database.admin, `
      SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
        EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid = c.oid AND x.attname = 'tenant_id') AS tenant,
        ARRAY(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid = c.oid ORDER BY 1) AS policies
      FROM pg_class c WHERE c.relnamespace = 'ameen'::regnamespace AND c.relkind IN ('r', 'p') ORDER BY 1`);
    assert.deepEqual(tables.filter((table) => table.tenant).map((table) => table.name), [...TABLES].sort());
    assert.deepEqual(tables.filter((table) => !table.tenant).map((table) => table.name), ['directory', 'erasures', 'schema_migrations', 'tenants']);
    for (const { name, enabled, forced, policies } of tables.filter((table) => table.name !== 'schema_migrations')) {
      assert.deepEqual([enabled, forced], [true, true], name);
      assert.ok(policies.includes(TABLES.includes(name) ? 'tenant_isolation' : 'platform_only'), name);
    }
    const indexes = await query<{ definition: string; primary: boolean }>(database.admin, `
      SELECT pg_get_indexdef(i.indexrelid) AS definition, i.indisprimary AS primary FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
      WHERE c.relnamespace = 'ameen'::regnamespace AND c.relname = ANY ($1)`.replace('$1', `'{${TABLES.join(',')}}'`));
    assert.ok(indexes.length > TABLES.length);
    for (const { definition, primary } of indexes) assert.match(definition, primary ? /\(tenant_id,/ : /\([^)]*\btenant_id\b/);
  });

  test('no function of the schema, present or future, can be executed by everyone', async () => {
    const open = `SELECT p.proname AS name FROM pg_proc p WHERE p.pronamespace = 'ameen'::regnamespace
      AND EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS x WHERE x.grantee = 0 AND x.privilege_type = 'EXECUTE')`;
    const all = await query<{ name: string }>(database.admin, "SELECT proname AS name FROM pg_proc WHERE pronamespace = 'ameen'::regnamespace ORDER BY 1");
    assert.deepEqual(all.map((row) => row.name), ['changed_streams', 'enter_tenant', 'lease_jobs', 'server_timeline', 'stream_heads', 'sweep_expired']);
    assert.deepEqual(await query(database.admin, open), []);
    assert.deepEqual(await query(database.owner, 'BEGIN', 'CREATE FUNCTION ameen.later() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', open), [], 'a function that a later migration creates');
  });

  test('a role that could get around row-level security is refused', async () => {
    for (const url of [database.admin, database.owner]) {
      await refused(openStore({ url }).storage.kv.get(a, 'n', 'k'), ErrorCodes.FORBIDDEN);
      await refused(openStore({ url }).platform.ready(root), ErrorCodes.FORBIDDEN);
    }
    await openStore({ url: database.service }).platform.ready(root);
  });
}

const rowsOf = async (database: TestDatabase, tenant: string): Promise<number> => {
  const counts = await query<{ n: string }>(database.admin, TABLES.map((table) => `SELECT count(*) AS n FROM ameen.${table} WHERE tenant_id = '${tenant}'`).join(' UNION ALL '));
  return counts.reduce((sum, { n }) => sum + Number(n), 0);
};

function registerErasure(database: TestDatabase): void {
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

function registerWork(database: TestDatabase): void {
  test('many workers on several connections, leasing across tenants by the database clock: no job is held twice', async () => {
    await query(database.admin, 'TRUNCATE ameen.jobs');
    const stores = [1, 2, 3].map(() => openStore({ url: database.service }));
    const first = stores[0] as PostgresStore;
    const jobs = Array.from({ length: 150 }, (_, n) => n);
    await Promise.all(jobs.map((n) => first.storage.jobs.enqueue(n % 2 ? a : b, { queue: 'q', payload: { n } })));
    const held = new Map<string, number>();
    let delivered = 0;
    const work = async (store: PostgresStore, worker: number): Promise<void> => {
      for (let empty = 0; empty < 3; ) {
        const leases = await store.platform.leaseJobs(root, ['q'], { workerId: `w${worker}`, leaseMs: 60_000, limit: 4 });
        empty = leases.length === 0 ? empty + 1 : 0;
        for (const { tenantId, lease } of leases) {
          assert.equal(held.has(lease.jobId), false, 'held by one worker at a time');
          held.set(lease.jobId, worker);
          delivered += 1;
          const scope = tenantScope(tenantId);
          const job = await store.storage.jobs.claimed(scope, lease);
          await store.storage.jobs.complete(scope, job);
        }
      }
    };
    await Promise.all(Array.from({ length: 12 }, (_, n) => work(stores[n % 3] as PostgresStore, n)));
    assert.equal(delivered, jobs.length);
  });

  test('without a clock of its own the store uses the database clock, whatever this machine believes, and a lease runs out by it', async (t) => {
    const { storage } = openStore({ url: database.service });
    const databaseNow = async (): Promise<number> => Number((await query<{ now: string }>(database.admin, 'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS now'))[0]?.now);
    t.mock.method(Date, 'now', () => 1_000);
    await storage.jobs.enqueue(a, { queue: 'clock', payload: {} });
    const before = await databaseNow();
    const [lease] = await storage.jobs.lease(a, 'clock', { workerId: 'w', leaseMs: 3_600_000 });
    const after = await databaseNow();
    assert.ok(lease);
    const leasedAt = Date.parse(lease.leaseExpiresAt) - 3_600_000;
    assert.ok(before <= leasedAt && leasedAt <= after, `${before} <= ${leasedAt} <= ${after}`);
    assert.deepEqual(await storage.jobs.lease(a, 'clock', { workerId: 'w', leaseMs: 1 }), []);
    const short = Date.parse((await storage.jobs.extend(a, lease, 1)).leaseExpiresAt);
    await waitFor(async () => (await databaseNow()) > short, 'the database clock passes the end of the lease');
    assert.equal((await storage.jobs.lease(a, 'clock', { workerId: 'w', leaseMs: 3_600_000 })).length, 1);
    await refused(storage.jobs.complete(a, lease), ErrorCodes.CONFLICT);
  });

  test('a job another transaction is taking is skipped, not waited for', async () => {
    await query(database.admin, 'TRUNCATE ameen.jobs');
    const { storage, platform } = openStore({ url: database.service });
    const first = await storage.jobs.enqueue(a, { queue: 'q', payload: {} });
    const second = await storage.jobs.enqueue(a, { queue: 'q', payload: {} });
    const client = await connect(database.admin);
    try {
      await client.query('BEGIN');
      await client.query('SELECT 1 FROM ameen.jobs WHERE id = $1 FOR UPDATE', [first]);
      const [leased] = await storage.jobs.lease(a, 'q', { workerId: 'w', leaseMs: 1, limit: 5 });
      assert.equal(leased?.id, second);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual((await platform.leaseJobs(root, ['q'], { workerId: 'w', leaseMs: 60_000, limit: 5 })).map((item) => item.lease.jobId), [second]);
    } finally {
      await client.end();
    }
  });

  test('when the listening connection is killed, appends are still heard by polling, and listening resumes', async () => {
    const listeners = async (): Promise<number> => (await query(database.admin, "SELECT 1 FROM pg_stat_activity WHERE application_name = 'ameen-listener' AND datname = current_database() AND query LIKE 'LISTEN%'")).length;
    const kill = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'ameen-listener' AND datname = current_database()`;
    // Listening and polling are told apart by speed: this poll interval is far shorter than the safety poll of 15 seconds.
    const node = openStore({ url: database.service, pollMs: 50 });
    const other = openStore({ url: database.service });
    const heard: number[] = [];
    const notices: ChangeNotice[] = [];
    await node.storage.events.subscribe(a, 'kill', (item) => heard.push(item.sequence));
    await node.platform.watch(root, 'kill', (notice) => notices.push(notice));
    await waitFor(async () => (await listeners()) === 1, 'the store listens');
    await other.storage.events.append(a, 'kill', [event]);
    await eventually(() => heard.length === 1, 'the notification arrives');

    // No new connections: the listener cannot come back, and only the poll, on the pool's open connection, is left.
    const limit = async (count: number): Promise<unknown> => {
      const name = new URL(database.admin).pathname.slice(1);
      return query(database.admin, `ALTER DATABASE ${name} CONNECTION LIMIT ${count}`);
    };
    await limit(0);
    try {
      await query(database.admin, kill);
      await waitFor(async () => (await listeners()) === 0, 'the listening connection is gone');
      for (let n = 0; n < 3; n += 1) await other.storage.events.append(a, 'kill', [event]);
      await eventually(() => heard.length === 4, 'the poll finds the events');
      assert.equal(await listeners(), 0, 'they were found without a listener');
    } finally {
      await limit(-1);
    }
    await waitFor(async () => (await listeners()) === 1, 'the store listens again');
    await other.storage.events.append(a, 'kill', [event]);
    await eventually(() => heard.length === 5, 'notifications arrive again');
    assert.deepEqual(heard, [1, 2, 3, 4, 5]);
    await eventually(() => notices.at(-1)?.sequence === 5, 'the watcher heard the last append');
  });
}

function registerVectors(database: TestDatabase): void {
  test('pgvector and brute force give exactly the same matches and scores', async () => {
    const auto = openStore({ url: database.service });
    const brute = openStore({ url: database.service, vectorSearch: 'brute-force' });
    const vector = (seed: number): number[] => Array.from({ length: 64 }, (_, index) => Math.sin(seed * 12.9898 + index * 78.233));
    await auto.storage.vectors.upsert(a, 'same', Array.from({ length: 200 }, (_, n) => ({ id: `v${n}`, vector: vector(n), metadata: { odd: n % 2 } })));
    for (const seed of [500, 501, 502]) {
      const search = { vector: vector(seed), topK: 20, filter: { odd: 1 } };
      const [first, second] = [await auto.storage.vectors.query(a, 'same', search), await brute.storage.vectors.query(a, 'same', search)];
      assert.equal(first.length, 20);
      assert.deepEqual(first, second);
    }
  });

  test('the search method follows the installed extension', async () => {
    const plain = await createDatabase('plain', { pgvector: false, rowLevelSecurity: true });
    try {
      const similarity = (url: string): Promise<string> => openRaw(url).platform('read', async (tx) => tx.dialect.nearness('$1'));
      assert.match(await similarity(database.service), /<#>/);
      assert.match(await similarity(plain.service), /unnest/);
      const { storage, platform } = new PostgresStore({ url: plain.service });
      await storage.vectors.upsert(a, 'c', [{ id: 'v', vector: [3, 4], metadata: {} }]);
      assert.ok(Math.abs(((await storage.vectors.query(a, 'c', { vector: [6, 8], topK: 1 }))[0]?.score ?? 0) - 1) < 1e-6);
      await platform.close(root);
    } finally {
      for (const item of open.splice(0)) await item.close();
      await plain.drop();
    }
  });
}

function registerOperations(database: TestDatabase): void {
  test('nodes that start together migrate once, and serving waits for the migration', async () => {
    const fresh = await createDatabase('fresh', { pgvector: false, rowLevelSecurity: true, migrated: false });
    try {
      const store = new PostgresStore({ url: fresh.service });
      await refused(store.platform.ready(root), ErrorCodes.UNAVAILABLE);
      await refused(store.storage.kv.get(a, 'n', 'k'), ErrorCodes.UNAVAILABLE);
      await refused(store.platform.migrate(root), ErrorCodes.FORBIDDEN, 'the application role cannot change the schema');
      const applied = await Promise.all([1, 2, 3].map(() => migrate(fresh.owner)));
      assert.deepEqual(applied.flat().sort(), ['0001_initial', '0002_erasures'], 'each once, whoever does it');
      await store.platform.ready(root);
      await query(fresh.admin, "UPDATE ameen.schema_migrations SET checksum = 'sha-256:other'");
      await refused(migrate(fresh.owner), ErrorCodes.VALIDATION_FAILED);
      await refused(store.platform.ready(root), ErrorCodes.VALIDATION_FAILED);
      await store.platform.close(root);
    } finally {
      await fresh.drop();
    }
  });

  test('npm run migrate applies the migrations with the owner role from the configuration', async () => {
    const fresh = await createDatabase('script', { pgvector: false, rowLevelSecurity: true, migrated: false });
    try {
      const run = (): string => {
        const env = { ...process.env, STORE: 'postgres', STORE_URL_REF: 'env:MIGRATION_URL', MIGRATION_URL: fresh.owner };
        const script = join(import.meta.dirname, '../../../tools/migrate.mjs');
        const { stdout, stderr } = spawnSync(process.execPath, ['--conditions=ameen-source', '--import', import.meta.resolve('tsx'), script], { env, encoding: 'utf8' });
        return (stdout + stderr).trim();
      };
      assert.equal(run(), 'migrate: applied 0001_initial, 0002_erasures');
      assert.equal(run(), 'migrate: nothing to do');
      await openStore({ url: fresh.service }).platform.ready(root);
    } finally {
      for (const item of open.splice(0)) await item.close();
      await fresh.drop();
    }
  });

  test('a failed transaction leaves nothing behind on its pooled connection', async () => {
    const { storage } = openStore({ url: database.service, poolSize: 1 });
    await storage.kv.set(a, 'n', 'text', 'x');
    for (let n = 0; n < 3; n += 1) await refused(storage.kv.increment(a, 'n', 'text', 1), ErrorCodes.CONFLICT);
    assert.equal(await storage.kv.get(b, 'n', 'text'), undefined);
    assert.equal(await storage.kv.set(b, 'n', 'text', 'y'), 1);
  });

  test('a broken pool connection costs one call at most, and an unreachable database is unavailable', async () => {
    const { storage } = openStore({ url: database.service, poolSize: 1 });
    await storage.kv.set(a, 'n', 'k', 1);
    await query(database.admin, "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'ameen-store' AND datname = current_database()");
    // The function above only asks the backend to end.
    await waitFor(async () => (await query(database.admin, "SELECT 1 FROM pg_stat_activity WHERE application_name = 'ameen-store' AND datname = current_database()")).length === 0, 'the connection is gone');
    await storage.kv.get(a, 'n', 'k').catch((error: { code: string }) => assert.equal(error.code, ErrorCodes.UNAVAILABLE));
    assert.equal((await storage.kv.get(a, 'n', 'k'))?.value, 1);
    const nowhere = openStore({ url: 'postgres://user:secret-word@127.0.0.1:1/none' });
    await assert.rejects(nowhere.storage.kv.get(a, 'n', 'k'), (error: Error & { code: string }) => error.code === ErrorCodes.UNAVAILABLE && !error.message.includes('secret-word'));
  });
}

await withPostgres('security, concurrency, notifications, vectors and migrations', async () => {
  const database = await createDatabase('special', { pgvector: true, rowLevelSecurity: true });
  after(database.drop);
  registerSecurity(database);
  registerErasure(database);
  registerWork(database);
  registerVectors(database);
  registerOperations(database);
});
