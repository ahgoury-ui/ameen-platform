import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { ErrorCodes, platformScope, systemClock, tenantScope, type ChangeNotice } from '@ameen/kernel';
import type pg from 'pg';
import { eventually, settle } from '../src/conformance/harness.js';
import { PostgresDatabase } from '../src/postgres/database.js';
import { clear, connect, createDatabase, letGo, query, recordQueries, storeOpener, waitFor, withPostgres, type TestDatabase } from './postgres-admin.js';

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

function openRaw(database: TestDatabase, extra: { resyncMs?: number } = {}): PostgresDatabase {
  return new PostgresDatabase({ url: database.service, poolSize: 1, clock: systemClock, pollMs: 1000, statementTimeoutMs: 30_000, room: { calls: 10, perTenant: 10 }, vectorSearch: undefined, ...extra }, () => {}, () => {});
}

interface Page {
  readonly rows: { stream: string; wanted: boolean; place: string; after: [position: string, stream: string, tenantId: string] }[];
  /** Rows and index entries the database read for it. */
  readonly read: number;
}

const snapshotOf = async (client: pg.Client): Promise<string> => (await client.query<{ snapshot: string }>('SELECT pg_current_snapshot()::text AS snapshot')).rows[0]?.snapshot as string;
const insertStreams = (name: string, count: number): string =>
  `INSERT INTO ameen.event_streams SELECT 'tenant-' || n % 50, '${name}' || n, 1, 1, pg_current_xact_id() FROM generate_series(1, ${count}) AS n`;

async function readPage(admin: pg.Client, since: string, prefix: string, limit: number, after = ['0', '', '']): Promise<Page> {
  const parts = ["pg_stat_get_xact_tuples_returned('ameen.event_streams'::regclass)", "pg_stat_get_xact_tuples_fetched('ameen.event_streams'::regclass)", ...['event_streams_changed', 'event_streams_pkey'].map((name) => `pg_stat_get_xact_tuples_returned('ameen.${name}'::regclass)`)];
  await admin.query('BEGIN');
  await admin.query("SELECT set_config('app.platform', 'on', true), pg_stat_force_next_flush()");
  const { rows } = await admin.query<Page['rows'][number]>(
    `SELECT changed_stream AS stream, changed_wanted AS wanted, changed_place AS place, ARRAY[changed_position::text, changed_stream, changed_tenant] AS after
     FROM ameen.changed_streams($1, pg_current_snapshot(), $2, $3, $4, $5, $6, $7)`, [since, [prefix], [`${prefix}~`], limit, ...after]);
  const read = Number((await admin.query<{ n: string }>(`SELECT ${parts.join(' + ')} AS n`)).rows[0]?.n);
  await admin.query('ROLLBACK');
  return { rows, read };
}

function registerCost(database: TestDatabase): void {
  test('under steady appends a look reads about what it reports, and nothing for a watcher whose streams are idle', async () => {
    const writer = stores.open({ url: database.service });
    let sent = 0;
    const append = async (n: number): Promise<void> => void (await writer.storage.events.append(a, `busy${n % 100}`, [event]), (sent += 1));
    const during = async (prefix: string, deliver: (notice: ChangeNotice) => void, enough: () => boolean): Promise<{ looks: number; rows: number; ms: number }> => {
      const node = stores.open({ url: database.service });
      await node.platform.watch(root, prefix, deliver);
      const started = performance.now();
      const queries = await recordQueries(async () => {
        const end = performance.now() + 2_000;
        // A slow machine gets more time, not a lower mark.
        const goesOn = (): boolean => performance.now() < end || (!enough() && performance.now() < end + 60_000);
        await Promise.all([1, 2, 3, 4].map(async (worker) => {
          for (let n = worker; goesOn(); n += 4) await append(n);
        }));
        await settle();
      });
      await node.platform.close(root);
      const looks = queries.filter(({ sql }) => sql.includes('changed_streams'));
      return { ms: performance.now() - started, looks: looks.length, rows: looks.reduce((sum, { rows }) => sum + rows, 0) };
    };
    let notices = 0;
    const busy = await during('busy', () => (notices += 1), () => sent > 100 && notices > 20);
    assert.ok(sent > 100 && notices > 20, `${sent} appends, ${notices} notices`);
    assert.ok(busy.rows < 3 * notices, `${busy.rows} rows read for ${notices} notices`);
    assert.ok(busy.looks <= busy.ms / 20 + 5, `${busy.looks} looks in ${busy.ms} ms`);
    const idle = await during('idle', () => assert.fail('nothing happens there'), () => true);
    assert.deepEqual([idle.looks > 0, idle.rows], [true, 0]);
  });

  test('a look costs what changed since the last one, not what is stored', async () => {
    const admin = await connect(database.admin);
    try {
      await admin.query(insertStreams('old', 20_000));
      await admin.query('ANALYZE ameen.event_streams');
      const snapshot = await snapshotOf(admin);
      await admin.query(APPEND, ['new']);
      for (const [prefix, found] of [['new', 1], ['idle', 0]] as const) {
        const { rows, read } = await readPage(admin, snapshot, prefix, 1_000);
        assert.equal(rows.length, found);
        assert.ok(read <= 10, `${read} rows and index entries read for "${prefix}"`);
      }
      // Much happened, and none of it concerns the watcher: still one page at a time.
      await admin.query(insertStreams('other', 20_000));
      const { rows, read } = await readPage(admin, snapshot, 'idle', 100);
      assert.deepEqual(rows.map(({ wanted }) => wanted), [false], 'only the row to go on from');
      assert.ok(read <= 1_000, `${read} rows and index entries read for a page of 100`);
    } finally {
      await admin.end();
    }
  });

  test('a page is read as a page, wherever the report has got to, also when everything stored has changed', async () => {
    const [admin, held] = [await connect(database.admin), await connect(database.admin)];
    try {
      await held.query('BEGIN');
      await held.query(insertStreams('held', 20_000));
      const since = await snapshotOf(admin);
      await admin.query(insertStreams('new', 20_000));
      await held.query('COMMIT');
      // The planner decides differently with and without statistics.
      for (const prepare of ['SELECT 1', 'ANALYZE ameen.event_streams']) {
        await admin.query(prepare);
        let [pages, worst] = [0, 0];
        for (let after: string[] | undefined = ['0', '', '']; after; pages += 1) {
          const { rows, read } = await readPage(admin, since, 'idle', 1_000, after);
          worst = Math.max(worst, read);
          after = rows.at(-1)?.place === '1000' ? rows.at(-1)?.after : undefined;
        }
        assert.equal(pages, 41, 'forty full pages and an empty one');
        assert.ok(worst <= 8_000, `${worst} rows and index entries read for a page of 1000, after ${prepare}`);
      }
    } finally {
      await held.end();
      await admin.end();
    }
  });

  test('a delivery waits for the database, and not for how long the last look had to wait', async () => {
    const node = stores.open({ url: database.service, poolSize: 1 });
    const other = stores.open({ url: database.service });
    const heard: string[] = [];
    await node.platform.watch(root, 'w', ({ stream }) => heard.push(stream));
    await node.storage.kv.set(a, 'n', 'k', 1);
    const blocker = await connect(database.admin);
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM ameen.kv FOR UPDATE');
    // Takes the only connection, and waits for the lock.
    const blocked = node.storage.kv.set(a, 'n', 'k', 2);
    await waitFor(async () => (await query(database.admin, "SELECT 1 FROM pg_stat_activity WHERE application_name = 'ameen-store' AND wait_event_type = 'Lock' AND datname = current_database()")).length === 1, 'the write waits');
    await other.storage.events.append(a, 'w1', [event]);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.deepEqual(heard, []);
    await letGo(blocker);
    await blocked;
    await eventually(() => heard.length === 1, 'the look gets its connection');
    await other.storage.events.append(a, 'w2', [event]);
    const appended = performance.now();
    await eventually(() => heard.length === 2, 'the next append is heard');
    assert.ok(performance.now() - appended < 1_000, `heard after ${performance.now() - appended} ms`);
  });
}

/** Lets the server look like another one, as after a failover. */
const setTimeline = (database: TestDatabase, timeline: string): Promise<unknown> =>
  query(database.owner, `CREATE OR REPLACE FUNCTION ameen.server_timeline() RETURNS text LANGUAGE sql AS $$ SELECT ${timeline} $$`);

function registerBounds(database: TestDatabase): void {
  test('after a failover nothing is replayed: subscribers read on from where they are, and watchers are told to check for themselves', async () => {
    await query(database.admin, insertStreams('old', 20_000));
    const definition = (await query<{ sql: string }>(database.admin, "SELECT pg_get_functiondef('ameen.server_timeline()'::regprocedure) AS sql"))[0]?.sql as string;
    const errors: { code: string; message: string }[] = [];
    const node = stores.open({ url: database.service, onError: (error) => errors.push(error) });
    const other = stores.open({ url: database.service });
    const [heard, notices, late]: [number[], ChangeNotice[], string[]] = [[], [], []];
    let resyncs = 0;
    const append = (stream: string, count: number): Promise<number> => other.storage.events.append(a, stream, Array.from({ length: count }, () => event));
    await node.storage.events.subscribe(a, 'mine', (item) => heard.push(item.sequence));
    await node.platform.watch(root, '', (notice) => notices.push(notice), { onResync: () => (resyncs += 1) });
    await node.platform.watch(root, 'mine', ({ stream }) => late.push(stream));
    await append('mine', 1);
    await eventually(() => heard.length === 1 && notices.length === 1 && late.length === 1, 'all is well');
    try {
      const queries = await recordQueries(async () => {
        // The first look after the change of servers finds these events already there.
        await setTimeline(database, "'0000FFFF'");
        await append('mine', 450);
        await eventually(() => heard.length === 451 && resyncs === 1, 'the subscriber catches up and the watcher is told');
        await append('mine', 1);
        await eventually(() => heard.length === 452 && notices.at(-1)?.sequence === 452, 'and then it goes on as before');
      });
      assert.deepEqual(heard, Array.from({ length: 452 }, (_, index) => index + 1));
      assert.ok(notices.every(({ stream }) => stream === 'mine'), 'no stream of the past is news');
      assert.equal(resyncs, 1);
      assert.deepEqual(errors.map(({ code }) => code), [ErrorCodes.UNAVAILABLE], 'a watcher without onResync does not miss it either');
      assert.ok(Math.max(...queries.map(({ rows }) => rows)) <= 1_000, 'every answer is short');
    } finally {
      await query(database.owner, definition);
    }
  });

  test('where the server does not say which one it is, everything works, and consumers are told to check from time to time', async () => {
    const provider = 'FUNCTION pg_catalog.pg_walfile_name(pg_lsn)';
    await query(database.admin, `REVOKE EXECUTE ON ${provider} FROM PUBLIC`);
    const [rare, often] = [openRaw(database), openRaw(database, { resyncMs: 0 })];
    try {
      const node = stores.open({ url: database.service });
      const notices: ChangeNotice[] = [];
      await node.platform.watch(root, '', (notice) => notices.push(notice), { onResync: () => assert.fail('nothing happened') });
      await node.storage.events.append(a, 's', [event]);
      await eventually(() => notices.length === 1, 'changes are found');
      const first = await rare.look(undefined, [], []);
      assert.equal((JSON.parse(first.cursor) as { timeline: unknown }).timeline, null);
      await node.storage.events.append(a, 's', [event]);
      const second = await rare.look(first.cursor, [], ['']);
      assert.deepEqual([second.resync, second.grown.map(({ sequence }) => sequence)], [false, [2]]);
      const { cursor } = await often.look(undefined, [], []);
      const again = await often.look(cursor, [[a.tenantId, 's']], ['']);
      assert.deepEqual([again.resync, again.grown, again.heads.map(({ sequence }) => sequence)], [true, [], [2]]);
      // Numbers that go backwards give another server away in any case.
      const [, next] = (JSON.parse(cursor) as { since: string }).since.split(':');
      assert.equal((await rare.look(JSON.stringify({ timeline: null, since: `${next}000:${next}000:` }), [], [''])).resync, true);
    } finally {
      await query(database.admin, `GRANT EXECUTE ON ${provider} TO PUBLIC`);
      await rare.close(false);
      await often.close(false);
    }
  });

  test('a long report goes page by page, each change once, also when streams grow or commit meanwhile', async () => {
    const raw = openRaw(database);
    try {
      const held = await heldAppend(database, 'held');
      let { cursor } = await raw.look(undefined, [], []);
      await query(database.admin, "INSERT INTO ameen.event_streams SELECT 'tenant-' || n % 7, 'p' || n, 1, 1, pg_current_xact_id() FROM generate_series(1, 2500) AS n");
      await held.commit();
      const seen: string[] = [];
      const round = async (): Promise<number> => {
        for (let looks = 1; ; looks += 1) {
          const look = await raw.look(cursor, [], ['']);
          assert.ok(look.grown.length <= 1_000);
          seen.push(...look.grown.map(({ stream, sequence }) => `${stream}:${sequence}`));
          ({ cursor } = look);
          if (!look.more) return looks;
          // One that was reported, or will be, grows again.
          if (looks === 1) await query(database.admin, "UPDATE ameen.event_streams SET last_sequence = 2, position = pg_current_xact_id() WHERE stream IN ('p1', 'p2500')");
        }
      };
      assert.equal(await round(), 3);
      assert.equal(await round(), 1);
      const reported = new Set(seen);
      assert.equal(reported.size, seen.length, 'nothing twice');
      for (const wanted of ['held:1', 'p1:2', 'p2500:2', ...Array.from({ length: 2498 }, (_, n) => `p${n + 2}:1`)]) assert.ok(reported.has(wanted), wanted);
      assert.deepEqual((await raw.look(cursor, [], [''])).grown, []);
    } finally {
      await raw.close(false);
    }
  });

  test('restored rows with positions ahead of this server are no news for ever', async () => {
    const raw = openRaw(database);
    const { storage } = stores.open({ url: database.service });
    try {
      const { cursor } = await raw.look(undefined, [], []);
      const grown = async (): Promise<string[]> => (await raw.look(cursor, [], [''])).grown.map(({ stream }) => stream);
      await query(database.admin, "INSERT INTO ameen.event_streams VALUES ('tenant-a', 'restored', 1, 1, '9000000000000000000')");
      assert.deepEqual(await grown(), []);
      await storage.events.append(a, 'restored', [event]);
      assert.deepEqual(await grown(), ['restored'], 'the first append here gives it a position of this server');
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
  registerBounds(database);
});
