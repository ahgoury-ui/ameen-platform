/** The parts of the server that stand between the modules: addresses, settings, checks before a start, the switch, the guarded reads and fetches. */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { sealingFor } from '../src/keys/sealing.js';
import { createOutbound, type TransportRequest } from '@ameen/action-gateway';
import { CASE_QUEUE, RESUME_QUEUE, RUN_QUEUE, type CaseDesk, type WorkflowRuns } from '@ameen/agent-runtime';
import type { Identity } from '@ameen/identity';
import { PlatformError, SecretValue, createManualClock, loadConfig, platformScope, tenantScope, withTenant, type Principal, type Tenant, type TurnRequest } from '@ameen/kernel';
import { offlineGatewayConfig } from '@ameen/model-gateway';
import { MemoryStore } from '@ameen/store';
import { createAddresses } from '../src/http/address.js';
import { AddressGate } from '../src/http/limits.js';
import { createIdentityReads } from '../src/identity-reads.js';
import { createGuardedKeySetFetcher } from '../src/key-sets.js';
import { createLog, errorFields } from '../src/log.js';
import { customerName } from '../src/modules.js';
import { createMonitor, type Counters } from '../src/monitor.js';
import { createPlatformLog, reservedScope } from '../src/platform-log.js';
import { createPlatformMode } from '../src/platform-mode.js';
import { checkConfig, checkRoutes } from '../src/preflight.js';
import { parseOperatorSettings } from '../src/settings.js';
import { normaliseOrigin } from '../src/web-settings.js';
import { createWorker } from '../src/worker.js';
import { WHATSAPP_QUEUE } from '../src/whatsapp/index.js';

const START = Date.parse('2026-12-24T08:00:00.000Z');
const from = (peer: string, headers: Record<string, string> = {}): IncomingMessage => ({ socket: { remoteAddress: peer }, headers: { host: 'demo-shop.example', ...headers } }) as unknown as IncomingMessage;
const problemsOf = (run: () => unknown): string[] => {
  try {
    run();
  } catch (error) {
    if (error instanceof PlatformError) return (error.details?.['problems'] as string[] | undefined) ?? [error.message];
    throw error;
  }
  return [];
};

test('a forwarded header counts only from a named proxy, and only as far as the chain of named proxies goes', () => {
  const none = createAddresses([]);
  assert.equal(none.client(from('203.0.113.9', { 'x-forwarded-for': '198.51.100.7' })), '203.0.113.9');
  assert.equal(none.host(from('203.0.113.9', { 'x-forwarded-host': 'demo-bank.example' })), 'demo-shop.example');
  const some = createAddresses(['10.0.0.0/8', '::1']);
  assert.equal(some.client(from('10.1.1.1', { 'x-forwarded-for': '198.51.100.7' })), '198.51.100.7');
  assert.equal(some.client(from('::ffff:10.1.1.1', { 'x-forwarded-for': '1.1.1.1, 198.51.100.7, 10.2.2.2' })), '198.51.100.7', 'what the client wrote in front of it is not believed');
  assert.equal(some.client(from('10.1.1.1', { 'x-forwarded-for': 'junk' })), '10.1.1.1');
  assert.equal(some.client(from('203.0.113.9', { 'x-forwarded-for': '198.51.100.7' })), '203.0.113.9');
  assert.equal(some.host(from('10.1.1.1', { 'x-forwarded-host': 'evil.example, demo-bank.example' })), 'demo-bank.example', 'the entry of the nearest proxy');
  const kept = createAddresses(['10.0.0.0/8'], 'ignore');
  assert.equal(kept.host(from('10.1.1.1', { 'x-forwarded-host': 'demo-bank.example' })), 'demo-shop.example', 'a proxy that hands on what the client wrote is not believed about the host');
  assert.equal(kept.client(from('10.1.1.1', { 'x-forwarded-for': '198.51.100.7' })), '198.51.100.7', 'and still about the address');
  assert.equal(some.client(from('2001:db8:1:2:3:4:5:6')), some.client(from('2001:db8:1:2::9')), 'one network, one customer');
  assert.notEqual(some.client(from('2001:db8:1:2::9')), some.client(from('2001:db8:1:3::9')));
  assert.throws(() => createAddresses(['10.0.0.0/99']), { code: 'validation_failed' });
});

test('the gate in memory holds a bounded number of addresses, however many come', () => {
  const gate = new AddressGate({ now: () => START, perMinute: 2, maxAddresses: 100 });
  for (let n = 0; n < 10_000; n += 1) gate.hit(`address-${n}`);
  assert.equal(gate.size, 100);
  assert.deepEqual([gate.hit('a').over, gate.hit('a').over, gate.hit('a').over], [false, false, true]);
});

test('production does not start on what is made for a demonstration, and every reason is named', () => {
  const production = { environment: 'production', trust: { signingKeyRef: 'env:SIGNING_KEY' } };
  const problems = problemsOf(() => checkConfig(loadConfig(production)));
  for (const word of ['STORE=memory', 'WRAPPING_KEY_REF is required', 'MODEL_PROVIDER=mock', 'PACKS_TRUSTED_KEYS', 'TRUSTED_PROXIES must say', 'READER_SOCKET must name']) assert.ok(problems.some((problem) => problem.includes(word)), word);
  assert.throws(() => loadConfig({ environment: 'production' }), /signingKeyRef/);
  const sound = { ...production, store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, keys: { directory: './keys', wrappingKeyRef: 'env:WRAPPING_KEY' }, model: { provider: 'main', routesPath: './routes.json' }, packs: { trustedKeysPath: './keys.json' }, server: { trustedProxies: ['none'], readerSocket: './reader.sock' } };
  assert.deepEqual(problemsOf(() => checkConfig(loadConfig(sound))), []);
  // What is stored is sealed: without a key to wrap the keys of the tenants, nothing starts.
  assert.match(problemsOf(() => checkConfig(loadConfig({ ...sound, keys: { directory: './keys' } }))).join(), /^WRAPPING_KEY_REF is required/);
  // Keys that are kept as they are, are taken only where that is said, and then only to be sealed.
  assert.equal(loadConfig(sound).keys.unsealed, 'refuse');
  assert.deepEqual(problemsOf(() => checkConfig(loadConfig({ ...sound, keys: { ...sound.keys, unsealed: 'adopt' } }))), []);
  assert.match(problemsOf(() => checkConfig(loadConfig({ keys: { unsealed: 'adopt' } }))).join(), /KEYS_UNSEALED=adopt/);
  const adopted: string[] = [];
  const stores = [{ kind: 'postgres', urlRef: 'env:DATABASE_URL' }, { kind: 'sqlite', path: './store.db' }] as const;
  const options = stores.map((store) => sealingFor(loadConfig({ ...sound, store, keys: { wrappingKeyRef: 'env:WRAPPING_KEY', unsealed: 'adopt' } }), `w1:${'A'.repeat(43)}`, { adopting: () => adopted.push(store.kind) }));
  assert.deepEqual([adopted, (options[0]?.keys as { adoptUnsealed?: boolean }).adoptUnsealed], [['postgres', 'sqlite'], true]);
  assert.equal((sealingFor(loadConfig({ ...sound, keys: { wrappingKeyRef: 'env:WRAPPING_KEY' } }), `w1:${'A'.repeat(43)}`).keys as { adoptUnsealed?: boolean }).adoptUnsealed, false);
  assert.equal(problemsOf(() => checkConfig(loadConfig({ ...sound, server: { trustedProxies: ['0.0.0.0/0'], readerSocket: './reader.sock' } }))).length, 1);
  assert.equal(problemsOf(() => checkConfig(loadConfig({ ...sound, server: { trustedProxies: ['none', '10.0.0.0/8'], readerSocket: './reader.sock' } }))).length, 1, 'none, and an address');
  assert.deepEqual(problemsOf(() => checkConfig(loadConfig({ ...sound, server: { trustedProxies: ['10.0.0.0/8'], readWithoutWalls: 'accept' } }))), []);
  assert.match(problemsOf(() => checkConfig(loadConfig({ ...sound, server: { trustedProxies: ['none'] } }))).join(), /^READER_SOCKET must name/);
  assert.deepEqual(problemsOf(() => checkRoutes(loadConfig(sound), offlineGatewayConfig())).length, 2, 'a mock route, and no provider called main');
  assert.deepEqual(problemsOf(() => checkConfig(loadConfig({}))), []);
  const told = (endpoint: string, more: object = {}) => problemsOf(() => checkConfig(loadConfig({ ...sound, telemetry: { exporter: 'otlp', endpoint, ...more } })));
  for (const endpoint of ['https://t.example', 'http://collector.telemetry.svc:4318', 'https://t.example/otlp']) assert.deepEqual(told(endpoint), [], endpoint);
  assert.deepEqual(told('https://t.example', { headersRef: 'env:COLLECTOR' }), []);
  assert.deepEqual(told('http://127.0.0.1:4318', { headersRef: 'env:COLLECTOR' }), []);
  assert.match(told('http://collector.example:4318', { headersRef: 'env:COLLECTOR' }).join(), /in the clear/);
  for (const unsound of [{ model: { provider: 'main' } }, { model: { endpoint: 'https://model.example' } }, { role: 'worker' }, { telemetry: { exporter: 'otlp', endpoint: 'https://t.example/v1/traces' } }, { telemetry: { endpoint: 'https://t.example' } }, { telemetry: { exporter: 'console', headersRef: 'env:COLLECTOR' } }]) assert.equal(problemsOf(() => checkConfig(loadConfig(unsound))).length, 1, JSON.stringify(unsound));
});

test('the operator\'s settings: a misspelled setting, a secret in place of a reference and an unknown store are refused', () => {
  const read = (value: unknown) => parseOperatorSettings(JSON.stringify(value), ['env', 'vault']);
  const service = { tokenEndpoint: 'https://token.example', clientId: 'a', audiences: ['core'], clientSecretRef: 'env:SECRET' };
  const settings = read({ outbound: [{ origin: 'http://10.0.0.5:80', tenants: ['demo-shop'] }], tokenServices: { main: service }, secretStores: { vault: { url: 'https://vault.example' } }, requiredConsent: ['service'] });
  assert.deepEqual([settings.outbound.length, settings.tokenServices['main']?.clientId, settings.secretStores[0]?.scheme, settings.reservedHosts], [1, 'a', 'vault', []]);
  for (const value of [{ outbund: [] }, { outbound: ['http://x'] }, { tokenServices: { main: { ...service, clientSecretRef: 'hunter2' } } }, { secretStores: { 'aws-sm': {} } }, { secretStores: { other: {} } }, []]) {
    assert.throws(() => read(value), (error: Error) => error instanceof PlatformError && !error.message.includes('hunter2'));
  }
});

test('invoices are kept for a whole number of months from 12 to 360, and for good when nobody says', () => {
  const read = (months: unknown) => parseOperatorSettings(JSON.stringify({ invoicesKeptMonths: months }), []).invoicesKeptMonths;
  assert.deepEqual([read(undefined), read(12), read(360)], [undefined, 12, 360]);
  for (const wrong of [11, 361, 12.5, '24', null]) assert.throws(() => read(wrong), /invoicesKeptMonths/, String(wrong));
});

test('the operator\'s settings: room for knowledge, and what nearness is worth for a model', () => {
  const read = (knowledge: unknown) => parseOperatorSettings(JSON.stringify({ knowledge }), []).knowledge;
  assert.deepEqual(read({ limits: { maxSources: 20 }, nearness: { 'embed-small': { none: 0.3, full: 0.7 } } }), { addresses: false, outbound: [], limits: { maxSources: 20 }, nearness: { 'embed-small': { none: 0.3, full: 0.7 } }, reading: {} });
  assert.deepEqual(read({ outbound: [{ origin: 'https://wiki.internal', tenants: ['demo-shop'] }] }).outbound, [{ origin: 'https://wiki.internal', tenants: ['demo-shop'] }]);
  assert.deepEqual(parseOperatorSettings('{}', []).knowledge, { addresses: false, outbound: [], limits: {}, nearness: {}, reading: {} });
  assert.deepEqual(read({ reading: { atOnce: 4, timeoutMs: 10_000, memoryMb: 1024 } }).reading, { atOnce: 4, timeoutMs: 10_000, memoryMb: 1024 });
  assert.equal(read({ addresses: true }).addresses, true);
  for (const wrong of [{ addresses: 'yes' }, { outbound: {} }, { outbound: ['https://wiki.internal'] }, { limit: {} }, { limits: { maxSource: 1 } }, { limits: { maxSources: 0 } }, { limits: { maxSources: '5' } }, { nearness: { m: { none: 0.7, full: 0.3 } } }, { nearness: { m: { none: 0.1 } } }, { nearness: { m: { none: 0.1, full: 2 } } }, { nearness: [] }, { reading: { atOnce: 0 } }, { reading: { timeoutMs: 1e9 } }, { reading: { memoryMb: 'much' } }, { reading: { more: 1 } }]) assert.throws(() => read(wrong), /knowledge/, JSON.stringify(wrong));
});

test('the operator\'s settings: pictures are read only where a language is named, with its files', () => {
  const read = (pictures: unknown) => parseOperatorSettings(JSON.stringify({ knowledge: { pictures } }), []).knowledge.pictures;
  assert.equal(parseOperatorSettings('{}', []).knowledge.pictures, undefined);
  assert.deepEqual(read({ languages: ['ar', 'en'], models: '/srv/models', limits: { timeoutMs: 120_000 } }), { languages: ['ar', 'en'], models: '/srv/models', limits: { timeoutMs: 120_000 } });
  assert.deepEqual(read({}), { languages: [], models: '', limits: {} });
  for (const wrong of [{ languages: ['en'] }, { languages: ['fr'], models: '/m' }, { languages: ['en', 'en'], models: '/m' }, { languages: 'en', models: '/m' }, { models: 5 }, { more: 1 }, { limits: { atOnce: 2 } }, { limits: { memoryMb: 1 } }]) assert.throws(() => read(wrong), /knowledge\.pictures/, JSON.stringify(wrong));
});

test('work on documents has a lane of its own: a turn is taken up while every place for documents is busy, and one tenant\'s trouble stays its own', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const at = new Date(START).toISOString();
  const scope = tenantScope('demo-shop');
  await store.platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: 'x', mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at });
  for (let n = 0; n < 8; n += 1) await store.storage.jobs.enqueue(scope, { queue: 'knowledge', payload: { task: 'fetch', source: `s-${n}` } });
  await store.storage.jobs.enqueue(scope, { queue: RESUME_QUEUE, payload: { sessionKey: 'k', turnId: 't' } });
  await store.storage.jobs.enqueue(scope, { queue: RUN_QUEUE, payload: { runId: 'run-1', at: 7 } });
  await store.storage.jobs.enqueue(scope, { queue: CASE_QUEUE, payload: { caseId: 'case-1', at: 9 } });
  await store.storage.jobs.enqueue(scope, { queue: WHATSAPP_QUEUE, payload: { line: 'line-1' } });
  let [reading, most, resumed] = [0, 0, false];
  const looked: string[] = [];
  let letGo = (): void => undefined;
  const held = new Promise<void>((resolve) => void (letGo = resolve));
  const worker = createWorker({
    store, clock, log: () => undefined, workerId: 'w', leaseMs: 60_000, prepare: async () => undefined, retention: { handlePurgeJob: async () => assert.fail('no purge') },
    runtime: { resume: async () => ((resumed = true), 'done'), runs: { look: async (_scope: unknown, { runId, at }: { runId: string; at?: number }) => (looked.push(`${runId} ${at}`), 'done') } as unknown as WorkflowRuns, desk: { look: async (_scope: unknown, { caseId, at }: { caseId: string; at?: number }) => (looked.push(`${caseId} ${at}`), 'done') } as unknown as CaseDesk },
    whatsapp: { run: async (_scope, line) => (looked.push(line), 'done') },
    knowledge: { handle: async (its, job) => {
      most = Math.max(most, (reading += 1));
      await held;
      reading -= 1;
      await store.storage.jobs.complete(its, job);
    } },
  } as Parameters<typeof createWorker>[0]);
  const round = worker.once();
  for (let tries = 0; tries < 200 && !(resumed && looked.length === 3 && reading === 4); tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([resumed, [...looked].sort(), reading], [true, ['case-1 9', 'line-1', 'run-1 7'], 4]);
  letGo();
  assert.equal(await round, 8);
  assert.deepEqual([await worker.once(), await worker.once(), most], [4, 0, 4]);
});

test('an origin is exact: no wildcard, path, user or other spelling', () => {
  assert.equal(normaliseOrigin('https://shop.example'), 'https://shop.example');
  assert.equal(normaliseOrigin('http://localhost:8081'), 'http://localhost:8081');
  for (const value of ['*', 'https://*.shop.example', 'https://shop.example/', 'https://shop.example/a', 'https://a@shop.example', 'null', 'file:///x', "https://shop.example;script-src 'x'", 7, undefined]) assert.equal(normaliseOrigin(value), undefined, String(value));
});

test('the switch for the whole deployment reaches another node, is recorded first, and stops a node that cannot read it', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const records: string[] = [];
  const ledger = { appendPlatform: async (_scope: unknown, entry: { type: string }) => (records.push(entry.type), { sequence: 1, hash: { alg: 'sha-256', value: 'x' } as never }) };
  let broken = false;
  const kv = { ...store.storage.kv, get: (...args: Parameters<typeof store.storage.kv.get>) => (broken ? Promise.reject(new Error('down')) : store.storage.kv.get(...args)) } as typeof store.storage.kv;
  const node = (own = store.storage.kv) => createPlatformMode({ storage: { kv: own }, ledger, clock, log: () => undefined });
  const [here, there] = [node(), node(kv)];
  assert.equal(there.current(), 'stopped', 'before the first reading');
  assert.equal(await there.refresh(), 'normal');
  await here.set({ mode: 'safe', by: { kind: 'staff', id: 'platform:op-1' }, reason: 'drill' });
  assert.deepEqual([records, await there.refresh()], [['platform.mode.changed'], 'safe']);
  broken = true;
  clock.advance(9000);
  assert.equal(await there.refresh(), 'safe');
  clock.advance(2000);
  assert.equal(await there.refresh(), 'stopped');
  broken = false;
  await store.storage.kv.set(reservedScope(platformScope()), 'platform.switches', 'mode', { mode: 'off' });
  assert.equal(await there.refresh(), 'stopped', 'a word nobody knows');
});

const tenant = { id: 'demo-shop', status: 'active' } as unknown as Tenant;

test('the platform\'s own stream cannot be reached from a tenant\'s flow', async () => {
  const store = new MemoryStore();
  const log = createPlatformLog(store.storage);
  const scope = platformScope();
  await log.append(scope, 'trust.ledger', [{ type: 'x', data: {} }], { expectedSequence: 0 });
  await assert.rejects(withTenant(tenant, () => log.read(scope, 'trust.ledger')), { code: 'tenant_scope_violation' });
  assert.equal((await log.read(scope, 'trust.ledger')).length, 1);
});

test('key sets are fetched through the outbound guard: a private address, plain http and a redirect are refused', async () => {
  const sent: TransportRequest[] = [];
  let status = 200;
  const outbound = createOutbound({
    transport: async (request) => (sent.push(request), { status, headers: {}, body: new TextEncoder().encode('{"keys":[]}') }),
    resolver: async (name) => [{ address: name === 'inside.example' ? '10.0.0.1' : '93.184.215.14', family: 4 }],
    allow: [{ origin: 'https://for-one.example', tenants: ['demo-shop'] }],
  });
  const fetchKeys = createGuardedKeySetFetcher(outbound);
  assert.equal(await fetchKeys('https://issuer.example/keys'), '{"keys":[]}');
  assert.equal(sent[0]?.address, '93.184.215.14', 'the address that was checked is the one that is used');
  for (const uri of ['https://inside.example/keys', 'http://issuer.example/keys', 'https://169.254.169.254/latest', 'https://localhost/keys', 'file:///etc/passwd']) await assert.rejects(fetchKeys(uri), { code: 'forbidden' }, uri);
  status = 302;
  await assert.rejects(fetchKeys('https://issuer.example/keys'), { code: 'unavailable' });
  assert.equal(sent.length, 2);
});

test('reads of keys, issuers, hosts and roles ask for the permission first', async () => {
  const asked: string[] = [];
  const reads: string[] = [];
  const read = (name: string) => async () => (reads.push(name), []);
  const identity = {
    authorize: async (_scope: unknown, by: Principal, permission: string) => {
      asked.push(permission);
      if (by.id !== 'admin') throw new PlatformError('forbidden');
    },
    apiKeys: { list: read('keys'), get: read('key') }, issuers: { list: read('issuers') }, hosts: { list: read('hosts') }, roles: { assignment: read('roles') }, access: { get: read('access') },
  } as unknown as Identity;
  const guarded = createIdentityReads(identity);
  const scope = tenantScope('demo-shop');
  const calls = (by: Principal) => [guarded.apiKeys(scope, by), guarded.apiKey(scope, 'k', by), guarded.issuers(scope, by), guarded.hosts(scope, by), guarded.roleAssignment(scope, { kind: 'staff', id: 'x' }, by), guarded.access(scope, by)];
  for (const call of calls({ id: 'somebody' } as Principal)) await assert.rejects(call, { code: 'forbidden' });
  assert.deepEqual([asked, reads], [['keys.read', 'keys.read', 'identity.read', 'identity.read', 'roles.read', 'tenant.read'], []]);
  await Promise.all(calls({ id: 'admin' } as Principal));
  assert.equal(reads.length, 6);
});

test('the name of a customer comes from the token they signed in with; a customer without their token gets no model', async () => {
  const jwt = (claims: object): SecretValue => new SecretValue(`${Buffer.from('{"alg":"EdDSA","kid":"k"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${Buffer.from('signature').toString('base64url')}`);
  const turn = (customer: object, principal?: object): TurnRequest => ({ customer, principal }) as unknown as TurnRequest;
  const scope = tenantScope('demo-shop');
  assert.equal(await customerName(scope, turn({ id: 'c-1' }, { subjectToken: jwt({ iss: 'x', sub: 'c-1', name: 'Demo Person' }) })), 'Demo Person');
  assert.equal(await customerName(scope, turn({ id: 'c-1' }, { subjectToken: jwt({ iss: 'x', sub: 'c-1' }) })), undefined);
  assert.equal(await customerName(scope, turn({ authLevel: 'anonymous' })), undefined);
  await assert.rejects(customerName(scope, turn({ id: 'c-1' }, {})));
});

test('a counter that rises is an alert, once for each rise', async () => {
  const alerts: unknown[] = [];
  const counted: unknown[] = [];
  const counters = { unreportedLedgerRefusals: 0, identityRecordsDropped: 0 } as { -readonly [K in keyof Counters]: number };
  let refreshed = 0;
  const monitor = createMonitor({ counters: () => ({ ...counters }), refresh: async () => (refreshed += 1), log: (level, event, fields) => void alerts.push([level, event, fields]), telemetry: { counter: (name, value, attributes) => void counted.push([name, value, attributes?.['ameen.incident']]) } });
  await monitor.look();
  counters.unreportedLedgerRefusals = 2;
  await monitor.look();
  await monitor.look();
  counters.unreportedLedgerRefusals = 3;
  await monitor.look();
  assert.deepEqual(alerts, [['error', 'server.alert', { counter: 'unreportedLedgerRefusals', total: 2, since: 2 }], ['error', 'server.alert', { counter: 'unreportedLedgerRefusals', total: 3, since: 1 }]]);
  assert.deepEqual(counted, [['ameen.incidents', 0, 'unreportedLedgerRefusals'], ['ameen.incidents', 0, 'identityRecordsDropped'], ['ameen.incidents', 2, 'unreportedLedgerRefusals'], ['ameen.incidents', 1, 'unreportedLedgerRefusals']], 'every counter is there from the first look on');
  assert.equal(refreshed, 4);
});

test('the log names an error by its code and never by its message', () => {
  const lines: string[] = [];
  const log = createLog({ level: 'info', service: 'ameen', clock: createManualClock(START), write: (line) => void lines.push(line) });
  log('debug', 'not.this');
  log('error', 'request.failed', errorFields(new Error('password=hunter2')));
  log('error', 'request.failed', errorFields(new PlatformError('unavailable', 'secret detail', { details: { reason: 'store_down' } })));
  assert.deepEqual(lines.map((line) => JSON.parse(line) as object), [
    { at: '2026-12-24T08:00:00.000Z', level: 'error', service: 'ameen', event: 'request.failed', code: 'internal', kind: 'Error' },
    { at: '2026-12-24T08:00:00.000Z', level: 'error', service: 'ameen', event: 'request.failed', code: 'unavailable', reason: 'store_down' },
  ]);
});
