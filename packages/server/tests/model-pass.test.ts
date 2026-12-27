/** The pass to propose changes: which model has it, and everything that takes it away. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, createManualClock, platformScope, tenantScope, type ActionDef, type ManualClock, type Tenant } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import type { ModelEntry } from '@ameen/evals';
import type { LedgerSigner } from '@ameen/trust';
import { reservedScope } from '../src/platform-log.js';
import { PACK, START, configOf, inCanary, nodeOn, offline, only, outcome, passes, settle, signerOf, step, tenant, turn, withNext, type Node, type Shape } from './lifecycle-kit.js';

const action = { id: 'orders.cancel', version: '1', title: { en: 'Cancel' }, access: 'write' } as unknown as ActionDef;
const signedAction = async (_tenant: Tenant, id: string) => (id === action.id ? action : undefined);

interface Promoted {
  readonly store: MemoryStore;
  readonly shape: Shape;
  readonly entry: ModelEntry;
  readonly clock: ManualClock;
  /** The deployment started again, with something about it changed. */
  again(more?: Partial<Shape>): Node;
}

async function inCanaryWorld(): Promise<Promoted & { readonly node: Node }> {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const shape: Shape = { clock, signer: signerOf(), over: { signedAction } };
  const node = await withNext(store, shape);
  const entry = await inCanary(node, clock);
  return { store, shape, entry, clock, node, again: (more = {}) => nodeOn(store, { ...shape, ...more, over: { signedAction, ...more.over } }) };
}
async function promoted(): Promise<Promoted> {
  const world = await inCanaryWorld();
  for (let i = 0; i < 120; i += 1) await turn(world.node, `s-${i}`, world.clock.now());
  await settle([world.node]);
  await world.node.life.advance(world.entry.id, 'promoted', offline(world.entry), step);
  return world;
}
const may = async ({ life: { proposals } }: Node, pass: string, who: Tenant = tenant, what: ActionDef = action) => [await proposals.offers(tenantScope(who.id), who), await proposals.passOf(tenantScope(who.id), who, 'next', what), await proposals.holds(tenantScope(who.id), who, pass, what)];

test('a model has the pass once it serves everybody, and not as an adopted one or on trial', async () => {
  const { node, entry, clock } = await inCanaryWorld();
  assert.deepEqual(await may(node, entry.id), [false, undefined, false]);
  assert.equal(await node.life.proposals.passOf(tenantScope(tenant.id), tenant, 'now', action), undefined);
  for (let i = 0; i < 120; i += 1) await turn(node, `s-${i}`, clock.now());
  await settle([node]);
  await node.life.advance(entry.id, 'promoted', offline(entry), step);
  assert.deepEqual(await may(node, entry.id), [true, entry.id, true]);
  // A tenant beside the scope of another one has none.
  const { proposals } = node.life;
  const other = tenantScope('demo-hotel');
  assert.deepEqual([await proposals.offers(other, tenant), await proposals.passOf(other, tenant, 'next', action), await proposals.holds(other, tenant, entry.id, action)], [false, undefined, false]);
  // The one that was there before answers beside it, and has none.
  assert.equal(await node.life.proposals.passOf(tenantScope(tenant.id), tenant, 'now', action), undefined);
  await node.life.takeBack(entry.id, step);
  assert.deepEqual(await may(node, entry.id), [false, undefined, false]);
});

test('a pass is about this model, these packs, this engine and this key: with another it is gone, on a running node and on a new one', async () => {
  const { again, entry, store, shape } = await promoted();
  assert.deepEqual(await may(again(), entry.id), [true, entry.id, true]);
  const other = { ...PACK, version: '1.0.1', digest: 'sha-256:two' };
  const unable: LedgerSigner = { ...shape.signer, sign: (bytes) => shape.signer.sign(bytes), publicKeys: async () => { throw new PlatformError(ErrorCodes.UNAVAILABLE, 'away'); } };
  for (const [name, more] of [
    ['another model behind the route', { config: configOf('next-model-2') }],
    ['the route is gone', { config: only(configOf(), 'now') }],
    ['another pack', { over: { packsOf: () => [other] } }],
    ['a pack beside it that was in no examination', { over: { packsOf: () => [PACK, other] } }],
    ['another engine', { over: { engine: 'sha-256:changed' } }],
    ['another key', { signer: signerOf('ledger-2027') }],
  ] as const) assert.deepEqual(await may(again(more), entry.id), [false, undefined, false], name);
  assert.deepEqual(await may(again(), entry.id, { ...tenant, packIds: ['generic', 'more'] }), [false, undefined, false], 'a pack that is not loaded');
  await assert.rejects(again({ signer: unable }).life.proposals.holds(tenantScope(tenant.id), tenant, entry.id, action), { code: 'unavailable' });

  // Changed in the store after it was read: this node looks again.
  const node = again();
  assert.deepEqual(await may(node, entry.id), [true, entry.id, true]);
  const scope = reservedScope(platformScope());
  const kept = await store.storage.documents.get(scope, 'models.reports', offline(entry));
  const value = kept?.value as { report: { packs: object[] } };
  await store.storage.documents.put(scope, 'models.reports', offline(entry), { ...value, report: { ...value.report, packs: [...value.report.packs, outcome(other)] } } as never, { ifVersion: kept?.version ?? 0 });
  assert.deepEqual(await may(node, entry.id), [false, undefined, false]);
});

test('a report of another model, or of another way into service, is no pass', async () => {
  const { again, entry, store } = await promoted();
  const node = again();
  const scope = reservedScope(platformScope());
  await node.life.takeBack(entry.id, step);
  const second = await node.life.check((await node.life.register('next', 'now', step)).id, passes, step);
  const inventory = await store.storage.documents.get(scope, 'models.inventory', 'current');
  const entries = (inventory?.value as unknown as { entries: ModelEntry[] }).entries.map((one) => (one.id === second.id ? { ...one, stage: 'promoted', reports: entry.reports } : one));
  await store.storage.documents.put(scope, 'models.inventory', 'current', { entries } as never, { ifVersion: inventory?.version ?? 0 });
  assert.deepEqual(await may(node, second.id), [false, undefined, false]);
});

test('an action the tenant changed or added was in no examination', async () => {
  const { again, entry } = await promoted();
  const node = again();
  assert.deepEqual((await may(node, entry.id, tenant, { ...action, riskTier: 'low' })).slice(1), [undefined, false]);
  assert.deepEqual((await may(node, entry.id, tenant, { ...action, id: 'orders.own' })).slice(1), [undefined, false]);
});
