import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { platformScope, tenantScope, type ChangeNotice } from '@ameen/kernel';
import { eventually } from '../src/conformance/harness.js';
import { clear, connect, createDatabase, storeOpener, waitFor, withPostgres, type TestDatabase } from './postgres-admin.js';

/*
 * PostgreSQL has no permissions on notification channels: whoever can connect can send on ours and
 * listen to it. These tests play a role that can connect and nothing else.
 */
const a = tenantScope('tenant-a');
const root = platformScope();
const event = { type: 'e', data: {} };
const CHANNEL = 'ameen_changes';
const stores = storeOpener();
afterEach(stores.closeAll);

async function outsider(database: TestDatabase): Promise<Awaited<ReturnType<typeof connect>>> {
  const name = `ameen_test_outsider_${process.pid}`;
  const admin = await connect(database.admin);
  await admin.query(`DROP ROLE IF EXISTS ${name}`);
  await admin.query(`CREATE ROLE ${name} LOGIN PASSWORD 'local-test-only'`);
  await admin.end();
  const url = new URL(database.admin);
  url.username = name;
  url.password = 'local-test-only';
  return connect(url.href);
}

/** A node that subscribes and watches, and hears by notification only: it looks by itself every 15 seconds. */
async function listeningNode(database: TestDatabase, stream: string): Promise<{ heard: number[]; notices: ChangeNotice[]; errors: unknown[]; append(): Promise<number> }> {
  const [heard, notices, errors]: [number[], ChangeNotice[], unknown[]] = [[], [], []];
  const node = stores.open({ url: database.service, pollMs: 60_000, onError: (error) => errors.push(error) });
  await node.storage.events.subscribe(a, stream, (item) => heard.push(item.sequence));
  await node.platform.watch(root, stream, (notice) => notices.push(notice));
  const admin = await connect(database.admin);
  try {
    await waitFor(async () => (await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name = 'ameen-listener' AND datname = current_database() AND state = 'idle' AND query LIKE 'LISTEN%'")).rows.length === 1, 'the node listens');
  } finally {
    await admin.end();
  }
  const other = stores.open({ url: database.service });
  return { heard, notices, errors, append: () => other.storage.events.append(a, stream, [event]) };
}

await withPostgres('notifications from and to strangers', async () => {
  const database = await createDatabase('notices', { pgvector: false, rowLevelSecurity: true });
  const stranger = await outsider(database);
  after(async () => {
    const name = (await stranger.query<{ name: string }>('SELECT current_user::text AS name')).rows[0]?.name;
    await stranger.end();
    await database.drop();
    const admin = await connect(process.env['TEST_POSTGRES_URL'] as string);
    await admin.query(`DROP ROLE ${name}`);
    await admin.end();
  });
  const send = (payload: string): Promise<unknown> => stranger.query('SELECT pg_notify($1, $2)', [CHANNEL, payload]);

  test('forged notifications neither stop the process nor hide or invent an event', async () => {
    const { heard, notices, errors, append } = await listeningNode(database, 's');
    for (const payload of ['["NOT A TENANT ID !!","x",1]', '["tenant-a","s",9007199254740991]', '["tenant-a","s",-1]', '{', '[]', 'null', '["tenant-a",7,1]', '', '\u0001'.repeat(100)]) await send(payload);
    for (let n = 1; n <= 3; n += 1) {
      await append();
      await eventually(() => heard.length === n && notices.length === n, `event ${n} arrives`);
      await send('["tenant-a","s",9007199254740991]');
    }
    assert.deepEqual(heard, [1, 2, 3]);
    assert.deepEqual(notices, [1, 2, 3].map((sequence) => ({ tenantId: 'tenant-a', stream: 's', sequence })));
    assert.deepEqual(errors, []);
  });

  test('a flood of notifications costs few queries, and events still arrive', async () => {
    const { heard, errors, append } = await listeningNode(database, 'flood');
    const looks = await countQueries(async () => {
      const flood = stranger.query(`DO $$ BEGIN FOR n IN 1..20000 LOOP PERFORM pg_notify('${CHANNEL}', 'garbage ' || n); END LOOP; END $$`);
      await Promise.all([flood, append()]);
      for (let n = 0; n < 200; n += 1) await send(`more ${n}`);
      await append();
      await eventually(() => heard.length === 2, 'both events arrive');
    });
    assert.ok(looks.filter((text) => /stream_heads|changed_streams/.test(text)).length < 400, `${looks.length} queries for 20200 notifications`);
    assert.deepEqual([heard, errors], [[1, 2], []]);
  });

  test('a stranger who listens learns that something happened, and not where or what', async () => {
    const payloads: string[] = [];
    stranger.on('notification', ({ payload }) => payloads.push(payload ?? ''));
    await stranger.query(`LISTEN ${CHANNEL}`);
    const { storage } = stores.open({ url: database.service });
    for (const scope of [a, tenantScope('tenant-b')]) await storage.events.append(scope, 'secret-stream', [event, event]);
    await eventually(() => payloads.length === 2, 'the stranger hears two commits');
    assert.deepEqual(payloads, ['', '']);
    await stranger.query(`UNLISTEN ${CHANNEL}`);
    await assert.rejects(stranger.query('SELECT * FROM ameen.event_streams'), { code: '42501' });
    await assert.rejects(stranger.query("SELECT * FROM ameen.changed_streams(0, ARRAY[''])"), { code: '42501' });
  });

  test('a subscription costs the same whatever other tenants do, and a watch is one look for the whole node', async () => {
    const cost = async (): Promise<string[]> => {
      const node = stores.open({ url: database.service, pollMs: 60_000 });
      await node.platform.ready(root);
      const queries = await countQueries(() => Promise.all(Array.from({ length: 50 }, (_, n) => node.storage.events.subscribe(a, `own${n}`, () => {}))));
      return queries.filter((text) => /event/.test(text));
    };
    await clear(database);
    const alone = await cost();
    const admin = await connect(database.admin);
    await admin.query(`INSERT INTO ameen.event_streams SELECT 'tenant-' || n % 50, 'busy' || n, 1, 1, (extract(epoch FROM now()) * 1000)::bigint FROM generate_series(1, 20000) AS n`);
    const crowded = await cost();
    for (const queries of [alone, crowded]) {
      assert.equal(queries.filter((text) => text.includes('changed_streams')).length, 0, 'nobody asks for the streams of others');
      assert.ok(queries.filter((text) => !text.includes('stream_heads')).length <= 100, 'bounds and one read each');
    }
    // One key lookup per stream asked for, and none of the 20000 others.
    await admin.query('ANALYZE ameen.event_streams');
    await admin.query('BEGIN');
    await admin.query("SELECT set_config('app.platform', 'on', true), pg_stat_force_next_flush()");
    const reads = async (): Promise<number> => Number((await admin.query<{ n: string }>("SELECT pg_stat_get_xact_tuples_returned('ameen.event_streams'::regclass) + pg_stat_get_xact_tuples_fetched('ameen.event_streams'::regclass) + pg_stat_get_xact_tuples_fetched('ameen.event_streams_pkey'::regclass) AS n")).rows[0]?.n);
    const found = await admin.query("SELECT * FROM ameen.stream_heads(ARRAY['tenant-1', 'tenant-2', 'tenant-3'], ARRAY['busy1', 'busy2', 'none'])");
    assert.equal(found.rows.length, 2);
    assert.ok((await reads()) <= 10, `${await reads()} rows read for 3 streams`);
    await admin.query('ROLLBACK');
    await admin.end();

    const node = stores.open({ url: database.service, pollMs: 60_000 });
    await node.platform.ready(root);
    const watches = await countQueries(() => Promise.all(Array.from({ length: 50 }, () => node.platform.watch(root, 'busy', () => {}))));
    assert.ok(watches.filter((text) => text.includes('changed_streams')).length <= 3, 'watches share their looks');
  });
});

/** The SQL that the stores of this process send meanwhile. */
async function countQueries(work: () => Promise<unknown>): Promise<string[]> {
  const { default: driver } = await import('pg');
  const prototype = driver.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const { query } = prototype;
  const sent: string[] = [];
  prototype.query = function (this: unknown, ...args: unknown[]): unknown {
    sent.push(String(args[0]));
    return query.apply(this, args);
  };
  try {
    await work();
  } finally {
    prototype.query = query;
  }
  return sent;
}
