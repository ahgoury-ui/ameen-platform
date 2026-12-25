/**
 * The SQL connectors against a client that records what it is asked. Values travel as parameters,
 * a read runs read-only and bounded, and what a database says in an error stays here. The test
 * against a real PostgreSQL runs when TEST_POSTGRES_URL is set.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SecretValue, tenantScope, type ConnectorCall, type ConnectorDef, type JsonObject, type SecretRef } from '@ameen/kernel';
import { POSTGRES, SQL_SERVER, createOutbound, createPgClientFactory, createSqlAdapter, type SqlClient, type SqlTarget } from '../src/index.js';
import { FakeSecrets, SHOP } from './fakes.js';

const URL_SECRET = 'postgres://orders_app:s3cr3t-pw@93.184.216.34:6432/orders';
const QUERIES = {
  byCustomer: { sql: 'select id, total from orders where customer_id = $1 and state = $2', params: ['/customerId', '/state'] },
  recent: { sql: 'select id from orders', maxRows: 2 },
  hold: { sql: 'update orders set state = $1, request_key = $3 where id = $2', params: ['/state', '/orderId', '$idempotencyKey'], access: 'write' },
};
const connector = (more: Partial<ConnectorDef> = {}, queries: JsonObject = QUERIES): ConnectorDef => ({ id: 'orders-db', kind: 'postgres', displayName: 'Orders database', region: 'local', location: 'orders', credentialRef: 'env:ORDERS_DB' as SecretRef, readOnly: false, enabled: true, settings: { queries }, ...more });
const call = (operation: string, params: JsonObject, more: Partial<ConnectorCall> = {}): ConnectorCall => ({ operation, access: 'read', params, idempotencyKey: 'ameen-key-1', timeoutMs: 5000, ...more });

interface Rig {
  readonly adapter: ReturnType<typeof createSqlAdapter>;
  readonly log: (readonly [string, readonly unknown[] | undefined])[];
  readonly targets: SqlTarget[];
  ended: number;
  answer: (text: string) => readonly Record<string, unknown>[] | Promise<never>;
}

function rig(dialect = POSTGRES, secret = URL_SECRET, allow: { origin: string }[] = []): Rig {
  const secrets = new FakeSecrets();
  secrets.values.set('env:ORDERS_DB', secret);
  const made: Rig = {
    log: [], targets: [], ended: 0, answer: () => [],
    adapter: createSqlAdapter({
      dialect, outbound: createOutbound({ allow }), secrets, maxRows: 1000, clock: { now: () => 0 },
      connect: async (target) => {
        made.targets.push(target);
        const client: SqlClient = { query: async (text, values) => (made.log.push([text, values]), { rows: await made.answer(text) }), end: async () => void (made.ended += 1) };
        return client;
      },
    }),
  };
  return made;
}

const scope = tenantScope(SHOP);

test('a read runs in a read-only transaction with a time limit and a row bound, and its values are parameters', async () => {
  const made = rig();
  made.answer = (text) => (text.startsWith('SELECT * FROM') ? [{ id: 7n, total: '12.50', at: new Date('2026-12-24T08:00:00Z'), raw: new Uint8Array([1, 2]), tags: ['a'], nothing: undefined }] : []);
  const hostile = "cust-7' OR '1'='1'; drop table orders; --";
  const result = await made.adapter.invoke(scope, connector(), call('byCustomer', { customerId: hostile, state: 'open' }));

  assert.deepEqual(made.log, [
    ['BEGIN TRANSACTION READ ONLY', undefined],
    ['SET LOCAL statement_timeout = 5000', undefined],
    ['SELECT * FROM (select id, total from orders where customer_id = $1 and state = $2) AS ameen_rows LIMIT 1001', [hostile, 'open']],
    ['COMMIT', undefined],
  ]);
  assert.equal(made.log.filter(([text]) => text.includes('drop table')).length, 0, 'the value is nowhere in the text of a statement');
  assert.deepEqual(result, { data: { rows: [{ id: '7', total: '12.50', at: '2026-12-24T08:00:00.000Z', raw: null, tags: ['a'], nothing: null }], truncated: false }, truncated: false });
  assert.equal(made.ended, 1, 'the connection is closed');
});

test('the connection goes to the checked address with the parts of the secret, and the secret is in no error', async () => {
  const made = rig();
  await made.adapter.invoke(scope, connector(), call('recent', {}));
  const [target] = made.targets;
  assert.deepEqual([target?.address, target?.hostname, target?.port, target?.database, target?.user, target?.tls, target?.timeoutMs], ['93.184.216.34', '93.184.216.34', 6432, 'orders', 'orders_app', true, 5000]);
  assert.ok(target?.password instanceof SecretValue);
  assert.equal(JSON.stringify(target).includes('s3cr3t-pw'), false, 'a target that is logged shows no password');

  const refusals: readonly (readonly [string, string, string])[] = [
    ['a private address', 'postgres://app:pw-one@10.0.0.5/orders', 'forbidden'],
    ['loopback', 'postgres://app:pw-one@127.0.0.1/orders', 'forbidden'],
    ['a local name', 'postgres://app:pw-one@db.internal/orders', 'forbidden'],
    ['an unencrypted connection', 'postgres://app:pw-one@93.184.216.34/orders?sslmode=disable', 'forbidden'],
    ['another kind of database', 'mysql://app:pw-one@93.184.216.34/orders', 'credential_missing'],
    ['no user', 'postgres://93.184.216.34/orders', 'credential_missing'],
    ['not an address', 'pw-one', 'credential_missing'],
  ];
  for (const [what, secret, expected] of refusals) {
    const other = rig(POSTGRES, secret);
    const error = await other.adapter.invoke(scope, connector(), call('recent', {})).catch((caught: unknown) => caught);
    assert.equal((error as { code?: string }).code, expected, what);
    assert.equal(JSON.stringify([error, String(error), (error as { details?: unknown }).details]).includes('pw-one'), false, what);
    assert.equal(other.targets.length, 0, `${what}: no connection was opened`);
  }
  // The operator may permit a database inside, for exactly that host and port.
  const inside = rig(POSTGRES, 'postgres://app:pw-one@10.0.0.5/orders?sslmode=disable', [{ origin: 'postgres://10.0.0.5:5432' }]);
  await inside.adapter.invoke(scope, connector(), call('recent', {}));
  assert.deepEqual([inside.targets[0]?.address, inside.targets[0]?.tls], ['10.0.0.5', false]);

  const none = rig();
  await assert.rejects(none.adapter.invoke(scope, connector({ credentialRef: 'env:OTHER' as SecretRef }), call('recent', {})), { code: 'credential_missing' });
  const { credentialRef: _ref, ...without } = connector();
  await assert.rejects(none.adapter.invoke(scope, without, call('recent', {})), { code: 'credential_missing' });
});

test('a write is one statement in a transaction, reachable only by a write through a connector that takes writes', async () => {
  const made = rig();
  const write = call('hold', { state: 'held', orderId: 'o-1' }, { access: 'write' });
  await made.adapter.invoke(scope, connector(), write);
  assert.deepEqual(made.log, [['BEGIN', undefined], ['SET LOCAL statement_timeout = 5000', undefined], ['update orders set state = $1, request_key = $3 where id = $2', ['held', 'o-1', 'ameen-key-1']], ['COMMIT', undefined]]);

  await assert.rejects(made.adapter.invoke(scope, connector(), { ...write, access: 'read' }), { code: 'forbidden' }, 'a read is not the way to a write');
  await assert.rejects(made.adapter.invoke(scope, connector({ readOnly: true }), write), { code: 'forbidden' });
  assert.equal(made.log.length, 4, 'neither reached the database');
});

test('a result is cut at its bound and says so', async () => {
  const made = rig();
  made.answer = (text) => (text.startsWith('SELECT * FROM') ? [{ id: 1 }, { id: 2 }, { id: 3 }] : []);
  const result = await made.adapter.invoke(scope, connector(), call('recent', {}));
  assert.equal(made.log[2]?.[0], 'SELECT * FROM (select id from orders) AS ameen_rows LIMIT 3');
  assert.deepEqual(result, { data: { rows: [{ id: 1 }, { id: 2 }], truncated: true }, truncated: true });
});

test('a statement that could hide a second one, a read that is not a read, and parameters that do not match are not statements', async () => {
  const bad: readonly JsonObject[] = [
    { sql: 'select 1; drop table orders' }, { sql: 'select 1 -- and more' }, { sql: 'select 1 /* x */' }, { sql: 'delete from orders' }, { sql: 'update orders set x = 1' }, { sql: '' }, { sql: 7 },
    { sql: 'select $1' }, { sql: 'select $2', params: ['/a'] }, { sql: 'select 1', params: ['/a'] }, { sql: 'select $0', params: [] }, { sql: 'select $1', params: ['a'] }, { sql: 'select $1', params: ['/__proto__'] },
    { sql: 'select 1', access: 'admin' }, { sql: 'select 1', maxRows: 0 }, { sql: 'select 1', maxRows: 100_000 }, { sql: `select ${'1,'.repeat(5000)}1` },
  ];
  const made = rig();
  for (const query of bad) await assert.rejects(made.adapter.invoke(scope, connector({}, { q: query }), call('q', { a: 1 })), { code: 'binding_missing' }, JSON.stringify(query).slice(0, 60));
  await assert.rejects(made.adapter.invoke(scope, connector(), call('unknown', {})), { code: 'binding_missing' });
  await assert.rejects(made.adapter.invoke(scope, connector(), call('byCustomer', { customerId: { $ne: null }, state: 'open' })), { code: 'validation_failed' });
  await assert.rejects(made.adapter.invoke(scope, connector(), call('byCustomer', { customerId: ['a'], state: 'open' })), { code: 'validation_failed' });
  assert.deepEqual([made.log, made.targets], [[], []]);
  // A value that is not there is NULL, which matches nothing: it never widens a query.
  await made.adapter.invoke(scope, connector(), call('byCustomer', { state: 'open' }));
  assert.deepEqual(made.log[2]?.[1], [null, 'open']);
});

test('a database error is rolled back and becomes a code; its message goes nowhere', async () => {
  const errors: readonly (readonly [string, string])[] = [['57014', 'timeout'], ['25006', 'forbidden'], ['42501', 'forbidden'], ['23505', 'conflict'], ['22P02', 'validation_failed'], ['XX000', 'unavailable'], ['', 'unavailable']];
  for (const [sqlState, expected] of errors) {
    const made = rig();
    made.answer = (text) => (text.startsWith('SELECT * FROM') ? Promise.reject(Object.assign(new Error('duplicate key (card)=(4111111111111111)'), { code: sqlState })) : []);
    const error = await made.adapter.invoke(scope, connector(), call('recent', {})).catch((caught: unknown) => caught);
    assert.equal((error as { code?: string }).code, expected, sqlState);
    assert.equal(JSON.stringify([error, String(error)]).includes('4111'), false);
    assert.deepEqual(made.log.at(-1), ['ROLLBACK', undefined]);
    assert.equal(made.ended, 1);
  }
});

test('an execution that is stopped closes its connection', async () => {
  const made = rig();
  const stop = new AbortController();
  made.answer = (text) => {
    if (text.startsWith('SELECT * FROM')) stop.abort();
    return text.startsWith('SELECT * FROM') ? Promise.reject(new Error('connection terminated')) : [];
  };
  await assert.rejects(made.adapter.invoke(scope, connector(), call('recent', {}, { signal: stop.signal })), { code: 'timeout' });
  assert.ok(made.ended >= 1);
});

test('the same connector logic serves SQL Server through a client that is passed in: its own parameters, limit and transaction', async () => {
  const made = rig(SQL_SERVER, 'sqlserver://orders_app:pw-one@93.184.216.34/orders');
  const queries = { byCustomer: { sql: 'select id from orders where customer_id = @p1', params: ['/customerId'] }, cte: { sql: 'with x as (select 1 as a) select a from x' } };
  await made.adapter.invoke(scope, connector({ kind: 'sqlserver' }, queries), call('byCustomer', { customerId: 'cust-7' }));
  assert.deepEqual(made.log, [['SET LOCK_TIMEOUT 5000', undefined], ['BEGIN TRANSACTION', undefined], ['SELECT TOP (1001) * FROM (select id from orders where customer_id = @p1) AS ameen_rows', ['cust-7']], ['COMMIT TRANSACTION', undefined]]);
  assert.equal(made.targets[0]?.port, 1433);
  // There is no read-only transaction there, so a read is held to a plain SELECT.
  await assert.rejects(made.adapter.invoke(scope, connector({ kind: 'sqlserver' }, queries), call('cte', {})), { code: 'binding_missing' });
  assert.equal(made.adapter.kind, 'sqlserver');
});

const DATABASE = process.env['TEST_POSTGRES_URL'] ?? '';
const SKIP = DATABASE === '' ? 'TEST_POSTGRES_URL is not set' : false;
if (SKIP) console.log(`action gateway: the PostgreSQL connector test is skipped: ${SKIP}`);

test('PostgreSQL: a read through the real driver is read-only, bounded and parameterised', { skip: SKIP }, async () => {
  const url = new URL(DATABASE);
  const secrets = new FakeSecrets();
  secrets.values.set('env:ORDERS_DB', DATABASE.includes('sslmode=') ? DATABASE : `${DATABASE}${url.search === '' ? '?' : '&'}sslmode=disable`);
  // The test database is on this machine or beside it: the operator's entry is what lets the connector reach it.
  const outbound = createOutbound({ allow: [{ origin: `postgres://${url.host.includes(':') ? url.host : `${url.host}:5432`}` }], resolver: async (hostname) => [{ address: hostname === 'localhost' ? '127.0.0.1' : hostname, family: 4 }] });
  const adapter = createSqlAdapter({ dialect: POSTGRES, connect: createPgClientFactory(), outbound, secrets, maxRows: 10, clock: { now: () => Date.now() } });
  const queries = { who: { sql: "select $1::text as who, current_setting('transaction_read_only') as read_only" }, many: { sql: 'select n from generate_series(1, 50) as n', maxRows: 3 } };
  const def = connector({}, { ...queries, who: { ...queries.who, params: ['/who'] } });
  const hostile = "x'; select pg_sleep(10); --";
  assert.deepEqual((await adapter.invoke(scope, def, call('who', { who: hostile }))).data, { rows: [{ who: hostile, read_only: 'on' }], truncated: false });
  assert.deepEqual((await adapter.invoke(scope, def, call('many', {}))).data, { rows: [{ n: 1 }, { n: 2 }, { n: 3 }], truncated: true });
  assert.equal((await adapter.health(scope, def)).ok, true);
});

test('a connection secret that leaves out the user, the password or the database is refused: no driver is left to fill the gap from its own surroundings', async () => {
  const incomplete = ['postgres://orders_app@93.184.216.34/orders', 'postgres://orders_app:@93.184.216.34/orders', 'postgres://:s3cr3t-pw@93.184.216.34/orders', 'postgres://orders_app:s3cr3t-pw@93.184.216.34', 'postgres://orders_app:s3cr3t-pw@93.184.216.34/', 'postgres://orders_app:%E0%A4%A@93.184.216.34/orders'];
  for (const secret of incomplete) {
    const made = rig(POSTGRES, secret);
    await assert.rejects(made.adapter.invoke(scope, connector(), call('recent', {})), (error: { code?: string; message?: string }) => error.code === 'credential_missing' && !String(error.message).includes('s3cr3t'), secret.replace('s3cr3t-pw', '...'));
    assert.equal(made.targets.length, 0, 'nothing was connected to');
    assert.equal((await made.adapter.health(scope, connector())).ok, false);
  }
});
