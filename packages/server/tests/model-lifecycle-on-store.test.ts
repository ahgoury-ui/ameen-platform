/**
 * The way of a model into service on the real store, gateway and ledger, with two nodes: what each
 * step needs, that a regression takes itself back, and that no way leads round the signed reports.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createModelLifecycle, type Examine, type ModelEntry, type ModelLifecycle, type ModelLifecycleOptions, type PackIdentity, type PackOutcome } from '@ameen/evals';
import { createIdentity } from '@ameen/identity';
import { SecretValue, createIdGenerator, createManualClock, cryptoRegistry, platformScope, tenantScope, withTenant, type JsonObject, type ManualClock, type Tenant, type TenantId, type TurnTrace } from '@ameen/kernel';
import { createModelGateway, fingerprintOf, loadGatewayConfig, type Fetcher, type GatewayConfig, type ModelGateway } from '@ameen/model-gateway';
import { MemoryStore, SqliteStore, type StoreAdapter } from '@ameen/store';
import { createLocalSigner, createTrust, type LedgerSigner, type Trust } from '@ameen/trust';
import { RESERVED_TENANT, createPlatformLog, reservedScope } from '../src/platform-log.js';

const START = Date.parse('2026-12-27T08:00:00.000Z');
const SHOP = 'demo-shop';
const PACK: PackIdentity = { id: 'generic', version: '1.0.0', digest: 'sha-256:one' };
const step = { by: { kind: 'staff', id: 'operator-one' }, reason: 'a better price' } as const;
const tenant: Tenant = { id: SHOP as TenantId, displayName: SHOP, mode: 'demo', status: 'active', residency: { restrict: false, home: 'home-1', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: ['generic'], privacy: { anonymiseModelInput: true }, createdAt: new Date(START).toISOString(), updatedAt: new Date(START).toISOString() };

const configOf = (model = 'next-model', routes: readonly object[] = []): GatewayConfig => loadGatewayConfig({
  providers: { near: { kind: 'openai-compatible', endpoint: 'https://near.example', region: 'home-1', credentialRef: 'env:KEY' }, far: { kind: 'openai-compatible', endpoint: 'https://far.example', region: 'home-1', credentialRef: 'env:KEY' } },
  routes: [{ id: 'now', provider: 'near', model: 'now-model', tier: 'a' }, { id: 'next', provider: 'far', model, tier: 'a' }, ...routes],
  tasks: { classify: ['a'] }, defaults: { allowedRoutes: '*', budgets: 'unlimited' },
  rollout: { shadow: { share: 1, minSamples: 20 }, canary: { share: 0.4, minSamples: 20 } },
});
const only = (config: GatewayConfig, id: string): GatewayConfig => ({ ...config, routes: config.routes.filter((route) => route.id === id) });
const outcome = (pack: PackIdentity, problems: readonly string[] = []): PackOutcome => ({ pack, passed: problems.length === 0, problems, sets: [] });
const passes: Examine = async () => [outcome(PACK)];
const signerOf = (kid = 'ledger-2026'): LedgerSigner => createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid }).privateKey]);

interface Node {
  readonly life: ModelLifecycle;
  readonly gateway: ModelGateway;
  readonly trust: Trust;
  readonly events: string[];
  readonly store: StoreAdapter;
}
interface Shape {
  readonly clock: ManualClock;
  readonly signer: LedgerSigner;
  readonly config?: GatewayConfig;
  readonly fetcher?: Fetcher;
  readonly over?: Partial<ModelLifecycleOptions>;
}
const answers: Fetcher = async () => new Response(JSON.stringify({ choices: [{ message: { content: 'yes' }, finish_reason: 'stop' }], usage: { prompt_tokens: 6, completion_tokens: 4 } }));

function nodeOn(store: StoreAdapter, { clock, signer, config = configOf(), fetcher = answers, over = {} }: Shape): Node {
  const { storage, platform } = store;
  const trust = createTrust({ storage, signer, clock, platformLog: createPlatformLog(storage), platformTenant: RESERVED_TENANT });
  const events: string[] = [];
  const identityOf = (id: string) => ({ route: id, provider: 'p', model: config.routes.find((route) => route.id === id)?.model ?? '', fingerprint: fingerprintOf(config, id, cryptoRegistry) ?? '' });
  const life = createModelLifecycle({
    storage, scope: reservedScope(platformScope()), ledger: trust.ledger, signer, crypto: cryptoRegistry, clock, ids: createIdGenerator({ clock }), routes: config.routes.map(({ id }) => identityOf(id)),
    settings: config.rollout, engine: 'sha-256:engine', packs: [PACK], packsOf: () => [PACK], onEvent: ({ type, route }) => void events.push(route === undefined ? type : `${type} ${route}`), ...over,
  });
  const identity = createIdentity({ storage, platform, ledger: trust.ledger, clock, crypto: cryptoRegistry });
  const gateway = createModelGateway({ config, storage, ledger: trust.ledger, identity, secrets: { resolve: async () => new SecretValue('k') }, fetcher, clock, rollout: life.rollout });
  return { life, gateway, trust, events, store };
}

/** Asks as a conversation does, and says which route answered. */
async function ask({ gateway }: Node, key: string, startedAt: number): Promise<string> {
  const response = await withTenant(tenant, () => gateway.model.generate(tenantScope(SHOP), { task: 'classify', messages: [{ role: 'user', content: 'Hello' }], maxOutputTokens: 10, session: { key, startedAt } }));
  return response.route.modelRef;
}
const settle = async (nodes: readonly Node[]): Promise<void> => {
  for (const { gateway, life } of nodes) {
    await gateway.settled();
    await life.settled();
  }
};
const offline = (entry: ModelEntry): string => entry.reports.find(({ kind }) => kind === 'offline')?.id ?? '';

/** A world with the present model in service, and the next one configured afterwards. */
async function withNext(store: StoreAdapter, shape: Shape): Promise<Node> {
  await nodeOn(store, { ...shape, config: only(shape.config ?? configOf(), 'now') }).life.open();
  const node = nodeOn(store, shape);
  await node.life.open();
  return node;
}
async function checked(node: Node): Promise<ModelEntry> {
  const named = await node.life.register('next', 'now', step);
  return node.life.check(named.id, passes, step);
}
async function inCanary(node: Node, clock: ManualClock): Promise<ModelEntry> {
  const entry = await checked(node);
  await node.life.advance(entry.id, 'shadow', offline(entry), step);
  for (let i = 0; i < 20; i += 1) {
    assert.equal(await ask(node, `before-${i}`, clock.now()), 'now');
    await settle([node]);
  }
  clock.advance(1000);
  return node.life.advance(entry.id, 'canary', offline(entry), step);
}

type Open = (t: TestContext, clock: ManualClock) => Promise<readonly [StoreAdapter, StoreAdapter]>;
const ADAPTERS: Readonly<Record<string, Open>> = {
  memory: async (_t, clock) => {
    const store = new MemoryStore({ clock });
    return [store, store];
  },
  sqlite: async (t, clock) => {
    const directory = mkdtempSync(join(tmpdir(), 'ameen-life-'));
    const stores = [new SqliteStore({ path: join(directory, 'store.db'), clock, durable: false }), new SqliteStore({ path: join(directory, 'store.db'), clock, durable: false })] as const;
    await stores[0].platform.migrate(platformScope());
    t.after(async () => {
      for (const store of stores) await store.platform.close(platformScope());
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    return stores;
  },
};

const failsFar: Fetcher = async (url, init) => (url.startsWith('https://far') ? new Response('{}', { status: 503 }) : answers(url, init));

for (const [name, open] of Object.entries(ADAPTERS)) {
  test(`${name}: a regression in the canary takes itself back, on every node and after a restart`, async (t) => {
    const clock = createManualClock(START);
    const signer = signerOf();
    const [one, two] = await open(t, clock);
    const first = await withNext(one, { clock, signer });
    assert.equal(await ask(first, 'c', clock.now()), 'now', 'a model that is only configured serves nobody');
    const entry = await inCanary(first, clock);
    // From now on the new model fails. Two nodes serve.
    const nodes = [nodeOn(one, { clock, signer, fetcher: failsFar }), nodeOn(two, { clock, signer, fetcher: failsFar })];
    let until = 0;
    for (; until < 400 && !nodes.some(({ events }) => events.includes('rolled_back next')); until += 1) {
      assert.equal(await ask(nodes[until % 2] as Node, `s-${until}`, clock.now()), 'now', 'a customer has the answer of the other model');
      await settle(nodes);
      if (until === 30) assert.equal((await first.life.list()).find(({ id }) => id === entry.id)?.stage, 'canary', 'too few samples say nothing');
    }
    assert.ok(until < 400);
    const again = nodeOn(two, { clock, signer });
    await again.life.open();
    const after = (await again.life.list()).find(({ id }) => id === entry.id);
    assert.equal(after?.stage, 'rolled_back');
    assert.equal(after?.by.kind, 'system');
    for (let i = 0; i < 30; i += 1) assert.equal(await ask(again, `later-${i}`, clock.now()), 'now');
    const report = await again.life.report(after?.reports.at(-1)?.id ?? '');
    assert.deepEqual([report?.valid, report?.report.kind, report?.report.passed, report?.report.samples?.canary.calls], [true, 'canary', false, 20]);
    assert.doesNotMatch(JSON.stringify(report), /demo-shop|s-1|Hello/);
    const { records } = await again.trust.ledger.read(platformScope(), { limit: 1000 });
    assert.deepEqual(records.map(({ body }) => String(body['type'])).filter((type) => type.startsWith('models.')), ['models.adopted', 'models.registered', 'models.checked', 'models.advanced', 'models.advanced', 'models.rolled_back']);
    await assert.rejects(again.life.advance(entry.id, 'promoted', offline(entry), step), { code: 'conflict' });
  });
}

test('a canary: a conversation keeps its model, on both nodes, through the promotion too', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const shape = { clock, signer: signerOf() };
  const node = await withNext(store, shape);
  const other = nodeOn(store, shape);
  const before = clock.now();
  const entry = await inCanary(node, clock);
  const began = clock.now();
  const served = new Map<string, string>();
  for (let i = 0; i < 80; i += 1) served.set(`s-${i}`, await ask(node, `s-${i}`, began));
  const share = [...served.values()].filter((route) => route === 'next').length;
  assert.ok(share > 15 && share < 50, `${share} of 80`);
  for (const [key, route] of served) assert.equal(await ask(other, key, began), route);
  for (let i = 0; i < 40; i += 1) assert.equal(await ask(node, `old-${i}`, before), 'now', 'a conversation that was under way stays with its model');
  await settle([node, other]);
  assert.deepEqual(await node.life.wanting(entry.id, 'promoted'), []);
  clock.advance(1000);
  await node.life.advance(entry.id, 'promoted', offline(entry), step);
  for (const [key, route] of served) assert.equal(await ask(other, key, began), route);
  assert.equal(await ask(other, 'new', clock.now()), 'next');
  await other.life.takeBack(entry.id, step);
  assert.equal(await ask(node, 'new', clock.now()), 'now');
});

test('turns are samples too: requests that go nowhere take a canary back', async () => {
  const clock = createManualClock(START);
  const node = await withNext(new MemoryStore({ clock }), { clock, signer: signerOf() });
  const entry = await inCanary(node, clock);
  const trace = (outcome: string, modelCalls = 1): TurnTrace => ({ turnId: 't', status: 'answered', strategy: 'routed', strategyLevel: 'L1', routes: [{ decidedBy: 'none', outcome }], modelCalls, grounding: 'template', resumed: 0 }) as unknown as TurnTrace;
  for (let i = 0; i < 200; i += 1) {
    const session = { key: `s-${i}`, startedAt: clock.now() };
    const route = await ask(node, session.key, clock.now());
    node.life.noteTurn(tenant, { session, trace: trace('none', 0) });
    node.life.noteTurn(tenant, { session, trace: trace(route === 'next' ? 'none' : 'performed') });
    await settle([node]);
  }
  const after = (await node.life.list()).find(({ id }) => id === entry.id);
  assert.deepEqual([after?.stage, after?.reason], ['rolled_back', 'regression in unplaced']);
  assert.equal((await node.life.tallies(entry.id)).canary.unplaced, 20, 'and what rules alone answered was not counted');
});

test('no step without the one before it, and none on too few samples', async () => {
  const clock = createManualClock(START);
  const node = await withNext(new MemoryStore({ clock }), { clock, signer: signerOf() });
  const named = await node.life.register('next', 'now', step);
  for (const to of ['shadow', 'canary', 'promoted'] as const) await assert.rejects(node.life.advance(named.id, to, '', step), { code: 'conflict' });
  await assert.rejects(node.life.register('next', 'now', step), { code: 'conflict' });
  const entry = await node.life.check(named.id, passes, step);
  for (const to of ['canary', 'promoted'] as const) await assert.rejects(node.life.advance(entry.id, to, offline(entry), step), { code: 'conflict' });
  await assert.rejects(node.life.advance(entry.id, 'shadow', 'another-report', step), { code: 'conflict' });
  await node.life.advance(entry.id, 'shadow', offline(entry), step);
  await assert.rejects(node.life.advance(entry.id, 'canary', offline(entry), step), /0 shadow calls were counted, and 20 are needed/);
});

test('a model that did not pass offline goes nowhere, nor one that was not examined with every pack', async () => {
  const clock = createManualClock(START);
  const other: PackIdentity = { id: 'other', version: '1.0.0', digest: 'sha-256:other' };
  for (const [examine, packs] of [[async () => [outcome(PACK, ['routing: 1 of 9'])], [PACK]], [async () => [], [PACK]], [passes, [PACK, other]], [async () => [], []]] as const) {
    const node = await withNext(new MemoryStore({ clock }), { clock, signer: signerOf(), over: { packs } });
    const named = await node.life.register('next', 'now', step);
    const entry = await node.life.check(named.id, examine, step);
    assert.equal(entry.stage, 'rejected');
    await assert.rejects(node.life.advance(entry.id, 'shadow', offline(entry), step), { code: 'conflict' });
    await assert.rejects(node.life.check(entry.id, passes, step), { code: 'conflict' });
  }
});

test('the offline report counts for this model, these packs, this engine and this way only', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const node = await withNext(store, { clock, signer });
  const entry = await checked(node);
  const advance = ({ life }: Node, report = offline(entry)) => life.advance(entry.id, 'shadow', report, step);
  const refusals: [string, Partial<Shape>, RegExp][] = [
    ['another model behind the route', { config: configOf('other-model') }, /no longer leads to the model/],
    ['another pack', { over: { packs: [{ ...PACK, digest: 'sha-256:two' }] } }, /is not the one it was examined with/],
    ['another engine', { over: { engine: 'sha-256:other' } }, /the engine changed/],
    ['a key nobody vouches for', { signer: signerOf('ledger-2027') }, /not validly signed/],
  ];
  for (const [what, change, reason] of refusals) await assert.rejects(advance(nodeOn(store, { clock, signer, ...change })), reason, what);

  const scope = reservedScope(platformScope());
  const { documents } = store.storage;
  const kept = await documents.get(scope, 'models.reports', offline(entry));
  assert.ok(kept);
  const changed = JSON.parse(JSON.stringify(kept.value)) as { report: JsonObject; signature: JsonObject };
  changed.report = { ...changed.report, madeAt: '2027-01-01T00:00:00.000Z' };
  await documents.put(scope, 'models.reports', offline(entry), changed as unknown as JsonObject);
  assert.equal((await node.life.report(offline(entry)))?.valid, false);
  await assert.rejects(advance(node), /not validly signed/);
  await documents.put(scope, 'models.reports', offline(entry), kept.value);

  // A second way of the same model does not start with the report of the first, whatever its entry says.
  await node.life.takeBack(entry.id, step);
  const second = await node.life.register('next', 'now', step);
  const inventory = await documents.get(scope, 'models.inventory', 'current');
  const entries = (inventory?.value['entries'] as unknown as ModelEntry[]).map((one) => (one.id === second.id ? { ...one, stage: 'checked', reports: entry.reports } : one));
  await documents.put(scope, 'models.inventory', 'current', { entries } as unknown as JsonObject);
  await assert.rejects(node.life.advance(second.id, 'shadow', offline(entry), step), /not validly signed/);
});

test('a trial reaches only a tenant whose packs are the ones it was examined with, and no conversation without a beginning', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  const node = await withNext(store, { clock, signer });
  await inCanary(node, clock);
  const routes = async (one: Node, startedAt = clock.now()): Promise<Set<string>> => new Set(await Promise.all(Array.from({ length: 40 }, (_, i) => ask(one, `s-${i}`, startedAt))));
  assert.deepEqual([...(await routes(node))].sort(), ['next', 'now']);
  assert.deepEqual([...(await routes(node, Number.NaN))], ['now']);
  for (const packsOf of [() => [], () => [{ ...PACK, digest: 'sha-256:two' }], () => [PACK, { ...PACK, digest: 'sha-256:two' }]]) {
    assert.deepEqual([...(await routes(nodeOn(store, { clock, signer, over: { packsOf } })))], ['now']);
  }
  // A pack the tenant has and this node does not.
  const more = { ...tenant, packIds: ['generic', 'gone'] };
  assert.equal((await node.life.rollout.view(more, { key: 's-1', startedAt: clock.now() })).sample, undefined);
});

test('with nothing in service an examined model may begin alone; the last one is not taken away', async () => {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = signerOf();
  await nodeOn(store, { clock, signer, config: only(configOf(), 'now') }).life.open();
  const node = nodeOn(store, { clock, signer, config: only(configOf(), 'next') });
  await node.life.open();
  assert.deepEqual(node.events, ['not_in_service next']);
  await assert.rejects(ask(node, 's', clock.now()), { code: 'unavailable' });
  const named = await node.life.register('next', undefined, step);
  await assert.rejects(node.life.advance(named.id, 'promoted', '', step), { code: 'conflict' });
  const entry = await node.life.check(named.id, passes, step);
  await node.life.advance(entry.id, 'promoted', offline(entry), step);
  assert.equal(await ask(node, 's', clock.now()), 'next');
  await assert.rejects(node.life.takeBack(entry.id, step), /no other model is in service here/);
});
