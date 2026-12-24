import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { platformScope, systemClock, tenantScope, type ChangeNotice, type TenantId } from '@ameen/kernel';
import { eventually, settle } from '../src/conformance/harness.js';
import { PostgresDatabase } from '../src/postgres/database.js';
import { clear, connect, createDatabase, query, recordQueries, storeOpener, withPostgres, type TestDatabase } from './postgres-admin.js';

/* How the feed finds out what changed (docs/decisions/0008): exactly, and at the cost of what changed. */
const a = tenantScope('tenant-a');
const root = platformScope();
const event = { type: 'e', data: {} };
const stores = storeOpener();
afterEach(stores.closeAll);

const APPEND = `WITH head AS (INSERT INTO ameen.event_streams (tenant_id, stream, last_sequence, first_retained, position) VALUES ('tenant-a', $1, 1, 1, pg_current_xact_id()) RETURNING position)
  INSERT INTO ameen.events (tenant_id, stream, sequence, type, data, recorded_at) SELECT 'tenant-a', $1, 1, 'e', '{}', 1 FROM head`;

/** An append whose transaction has done everything but commit. */
async function heldAppend(database: TestDatabase, stream: string): Promise<{ commit(): Promise<void> }> {
  const client = await connect(database.admin);
  await client.query('BEGIN');
  await client.query(APPEND, [stream]);
  return {
    async commit() {
      await client.query('NOTIFY ameen_changes');
      await client.query('COMMIT');
      await client.end();
    },
  };
}

function registerOrder(database: TestDatabase): void {
  test('an append that commits after later ones were read is still delivered, once', async () => {
    const before = await heldAppend(database, 'held-before');
    const node = stores.open({ url: database.service, pollMs: 20 });
    const [notices, heard]: [ChangeNotice[], number[]] = [[], []];
    await node.platform.watch(root, 'held', (notice) => notices.push(notice));
    await node.storage.events.subscribe(a, 'held-after', (item) => heard.push(item.sequence));
    const during = await heldAppend(database, 'held-after');
    for (let n = 1; n <= 3; n += 1) {
      await node.storage.events.append(a, 'held-later', [event]);
      await eventually(() => notices.length === n, 'a later append is heard while the others are held');
    }
    await before.commit();
    await during.commit();
    await eventually(() => notices.length === 5 && heard.length === 1, 'the held appends arrive');
    await node.storage.events.append(a, 'held-later', [event]);
    await eventually(() => notices.length === 6, 'and the next one');
    await settle();
    assert.deepEqual(notices.map(({ stream }) => stream).sort(), ['held-after', 'held-before', ...Array.from({ length: 4 }, () => 'held-later')]);
    assert.deepEqual(heard, [1]);
    // What makes this hard: by position the held ones come first, so "everything after the last one read" would miss them.
    const order = await query<{ stream: string }>(database.admin, 'SELECT stream FROM ameen.event_streams ORDER BY position');
    assert.deepEqual(order.map(({ stream }) => stream), ['held-before', 'held-after', 'held-later']);
  });

  test('many appends on many connections at once: every stream is reported up to its last event, and never twice at the same one', async () => {
    const node = stores.open({ url: database.service });
    const writers = [1, 2, 3].map(() => stores.open({ url: database.service }));
    const seen = new Map<string, number[]>();
    await node.platform.watch(root, '', ({ stream, sequence }) => seen.set(stream, [...(seen.get(stream) ?? []), sequence]));
    await Promise.all(Array.from({ length: 900 }, (_, n) => writers[n % 3]?.storage.events.append(a, `m${n % 30}`, [event])));
    await eventually(() => seen.size === 30 && [...seen.values()].every((sequences) => sequences.at(-1) === 30), 'all are reported to the end');
    for (const [stream, sequences] of seen) assert.deepEqual(sequences, [...new Set(sequences)].sort((x, y) => x - y), stream);
  });
}

function openRaw(database: TestDatabase): PostgresDatabase {
  return new PostgresDatabase({ url: database.service, poolSize: 1, clock: systemClock, pollMs: 1000, statementTimeoutMs: 30_000, maxWaitingCalls: 10, vectorSearch: undefined }, () => {}, () => {});
}

function registerCost(database: TestDatabase): void {
  test('under steady appends a look reads about what it reports, and nothing for a watcher whose streams are idle', async () => {
    const writer = stores.open({ url: database.service });
    let sent = 0;
    const append = async (n: number): Promise<void> => void (await writer.storage.events.append(a, `busy${n % 100}`, [event]), (sent += 1));
    const during = async (prefix: string, deliver: (notice: ChangeNotice) => void): Promise<{ looks: number; rows: number }> => {
      const node = stores.open({ url: database.service });
      await node.platform.watch(root, prefix, deliver);
      const queries = await recordQueries(async () => {
        const end = performance.now() + 2_000;
        await Promise.all([1, 2, 3, 4].map(async (worker) => {
          for (let n = worker; performance.now() < end; n += 4) await append(n);
        }));
        await settle();
      });
      await node.platform.close(root);
      const looks = queries.filter(({ sql }) => sql.includes('changed_streams'));
      return { looks: looks.length, rows: looks.reduce((sum, { rows }) => sum + rows, 0) };
    };
    let notices = 0;
    const busy = await during('busy', () => (notices += 1));
    assert.ok(sent > 100 && notices > 20, `${sent} appends, ${notices} notices`);
    assert.ok(busy.rows < 3 * notices, `${busy.rows} rows read for ${notices} notices`);
    assert.ok(busy.looks <= 130, `${busy.looks} looks in about 2 seconds`);
    const idle = await during('idle', () => assert.fail('nothing happens there'));
    assert.deepEqual([idle.looks > 0, idle.rows], [true, 0]);
  });

  test('a look costs what changed since the last one, not what is stored', async () => {
    const admin = await connect(database.admin);
    const raw = openRaw(database);
    try {
      await admin.query("INSERT INTO ameen.event_streams SELECT 'tenant-' || n % 50, 'old' || n, 1, 1, pg_current_xact_id() FROM generate_series(1, 20000) AS n");
      await admin.query('ANALYZE ameen.event_streams');
      const snapshot = (await admin.query<{ snapshot: string }>('SELECT pg_current_snapshot()::text AS snapshot')).rows[0]?.snapshot;
      await raw.tenant(a.tenantId as TenantId, 'write', async (tx) => void (await tx.run("INSERT INTO event_streams VALUES ('tenant-a', 'new', 1, 1, pg_current_xact_id())", [])));
      const parts = ["pg_stat_get_xact_tuples_returned('ameen.event_streams'::regclass)", "pg_stat_get_xact_tuples_fetched('ameen.event_streams'::regclass)", ...['event_streams_changed', 'event_streams_pkey'].map((name) => `pg_stat_get_xact_tuples_returned('ameen.${name}'::regclass)`)];
      const costs: [prefix: string, found: number][] = [['new', 1], ['idle', 0]];
      for (const [prefix, found] of costs) {
        await admin.query('BEGIN');
        await admin.query("SELECT set_config('app.platform', 'on', true), pg_stat_force_next_flush()");
        const { rows } = await admin.query('SELECT * FROM ameen.changed_streams($1, $2, $3)', [snapshot, [prefix], [`${prefix}~`]]);
        assert.equal(rows.length, found);
        const read = Number((await admin.query<{ n: string }>(`SELECT ${parts.join(' + ')} AS n`)).rows[0]?.n);
        assert.ok(read <= 10, `${read} rows and index entries read for "${prefix}"`);
        await admin.query('ROLLBACK');
      }
    } finally {
      await admin.end();
      await raw.close(false);
    }
  });

  test('a cursor from before a failover is worth nothing, and restored rows with positions ahead of this server are no news for ever', async () => {
    const raw = openRaw(database);
    const { storage } = stores.open({ url: database.service });
    try {
      await storage.events.append(a, 'one', [event]);
      const { cursor } = await raw.look(undefined, [], []);
      const grown = async (from: string): Promise<string[]> => (await raw.look(from, [], [''])).grown.map(({ stream }) => stream).sort();
      assert.deepEqual(await grown(cursor), []);
      assert.match(cursor, /^[0-9A-F]{8}\/\d+:\d+:/);
      assert.deepEqual(await grown(`0000FFFF/${cursor.split('/')[1]}`), ['one'], 'numbers of another timeline say nothing about this one');
      await query(database.admin, "INSERT INTO ameen.event_streams VALUES ('tenant-a', 'restored', 1, 1, '9000000000000000000')");
      assert.deepEqual(await grown(cursor), []);
      await storage.events.append(a, 'restored', [event]);
      assert.deepEqual(await grown(cursor), ['restored'], 'the first append here gives it a position of this server');
    } finally {
      await raw.close(false);
    }
  });
}

await withPostgres('change detection', async () => {
  const database = await createDatabase('changes', { pgvector: false, rowLevelSecurity: true });
  after(database.drop);
  beforeEach(() => clear(database));
  registerOrder(database);
  registerCost(database);
});
