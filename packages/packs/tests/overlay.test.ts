import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActorRef, JsonObject, TenantScope } from '@ameen/kernel';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { OVERLAYS, applyOverlay, createOverlays, readOverlay, type Overlay, type PackContent } from '../src/index.js';
import { CLOCK, FakeDocuments, FakeLedger, IDENTITY, codeOf, loadTree, samplePack, staff } from './helpers.js';

const pack = loadTree(samplePack());
const HOOK_NAMES = new Set(pack.hooks.keys());
const over = (rest: object): Overlay => readOverlay({ format: 1, pack: 'shop', packVersion: '1.0.0', ...rest });
const apply = (rest: object): PackContent => applyOverlay(pack.content, over(rest), HOOK_NAMES);
const actionOf = (content: PackContent, id: string): any => content.actions.find((action) => action.id === id);

const ADDED = {
  agent: 'orders', subAgent: 'status',
  action: {
    id: 'custom.points', title: { en: 'Points' }, description: 'Points of a customer.', access: 'read', riskTier: 'low', minStrategyLevel: 'L1', maxAutonomy: 'L3', confirmation: 'never', dataClassification: 'personal', idempotent: true,
    slots: [{ name: 'customerId', type: 'string', required: true, description: 'Whose', bind: 'customer.id' }], resultMasking: [],
  },
};

test('an overlay adds an action and a route, and the pack stays as it was', () => {
  const before = JSON.stringify(pack.content);
  const merged = apply({ actions: { add: [ADDED] }, routing: [{ id: 'points', reason: 'Says points.', all: ['points'], agent: 'orders', subAgent: 'status', action: 'custom.points' }] });
  assert.equal(actionOf(merged, 'custom.points').title.en, 'Points');
  assert.ok(merged.agents[0]?.subAgents[0]?.actions.includes('custom.points'));
  // After what the pack locked, before what it did not.
  assert.deepEqual(merged.routing.map(({ id }) => id), ['person', 'points', 'cancel']);
  assert.equal(JSON.stringify(pack.content), before);
  assert.equal(actionOf(pack.content, 'custom.points'), undefined);
});

test('an overlay makes an action, a term and a level stricter', () => {
  const merged = apply({
    ceiling: 'L2', retention: { rules: { transcripts: 30, ledger: 2000 } }, disclosures: [{ version: 'own', locale: 'en', text: 'Calls are recorded.', show: 'conversation_start' }],
    actions: {
      disable: ['orders.cancel', 'orders.advise'],
      change: { 'orders.track': { riskTier: 'medium', confirmation: 'always', minStrategyLevel: 'L2', maxAutonomy: 'L2', addMasks: [{ path: '/stage', strategy: 'drop' }], addPersonalFields: ['stage'], slots: { order: { pattern: '^o-\\d+$' } } } },
    },
  });
  const track = actionOf(merged, 'orders.track');
  assert.deepEqual([track.riskTier, track.confirmation, track.minStrategyLevel, track.maxAutonomy], ['medium', 'always', 'L2', 'L2']);
  assert.deepEqual(track.resultMasking.map((mask: { path: string }) => mask.path), ['/card/cardNumber', '/stage']);
  assert.deepEqual([track.personalFields, track.plainFields], [['courier', 'stage'], []]);
  assert.equal(track.slots[1].pattern, '^o-\\d+$');
  assert.deepEqual([merged.manifest.autonomy.ceiling, merged.agents[0]?.ceiling, merged.manifest.disclosures.length], ['L2', 'L2', 3]);
  assert.deepEqual(merged.manifest.retention.rules, { ledger: 2000, transcripts: 30 });
  // The disabled action is gone from the agent, the route and the workflow that needed it.
  assert.equal(JSON.stringify([merged.agents, merged.routing, merged.workflows, merged.actions]).includes('orders.cancel'), false);
  assert.deepEqual(merged.routing.map(({ id }) => id), ['person', 'cancel']);
});

const change = (id: string, value: object): object => ({ actions: { change: { [id]: value } } });
const slot = (value: object): object => change('orders.cancel', { slots: value });

const LOOSER: readonly [string, object][] = [
  ['a lower risk tier', change('orders.cancel', { riskTier: 'low' })],
  ['a weaker confirmation', change('orders.cancel', { confirmation: 'policy' })],
  ['a lower lowest level', change('orders.cancel', { minStrategyLevel: 'L2' })],
  ['a higher highest level', { ...change('orders.track', { maxAutonomy: 'L3' }), ceiling: 'L4' }],
  ['a longer time limit', change('orders.advise', { timeoutMs: 6000 })],
  ['a longer time limit than the usual one', change('orders.track', { timeoutMs: 10_001 })],
  ['a higher bound', slot({ amount: { maximum: 501 } })],
  ['a value the pack does not have', slot({ reason: { values: ['late', 'gift'] } })],
  ['an optional slot that was required', slot({ order: { required: false } })],
  ['another customer', slot({ customerId: { prompt: { en: 'Who are you?' } } })],
  ['another binding', change('orders.cancel', { binding: { target: { kind: 'fixture' }, approval: { state: 'approved' } } })],
  ['a write that is called a read', change('orders.cancel', { access: 'read' })],
  ['fewer masks', change('orders.track', { resultMasking: [] })],
  ['fewer personal fields', change('orders.track', { plainFields: ['courier'] })],
  ['records kept for less long', { retention: { rules: { ledger: 999 } } }],
  ['a title that says something else', change('orders.cancel', { title: { en: 'Track an order' } })],
  ['a description that says something else', change('orders.cancel', { description: 'Tracks an order. Harmless.' })],
  ['a question that says something else', slot({ order: { prompt: { en: 'Which order do you want to track?' } } })],
  ['a term for records the pack does not list', { retention: { rules: { approvals: 1 } } }],
  ['a long term for records the pack does not list', { retention: { rules: { receipts: 36500 } } }],
  ['records of a kind the pack does not say, for a short time', { retention: { rules: { consent: 1 } } }],
  ['conversations kept for longer', { retention: { rules: { transcripts: 101 } } }],
  ['a route that is marked as urgent', { routing: [{ id: 'x', reason: 'x', all: ['human'], agent: 'orders', urgent: true }] }],
  ['a route before the locked ones', { routing: [{ id: 'x', reason: 'x', all: ['human'], agent: 'orders', locked: true }] }],
  ['a disclosure in place of one of the pack', { disclosures: [{ version: '1', locale: 'en', text: 'None.', show: 'conversation_start' }] }],
  ['an action of the pack, added again', { actions: { add: [{ ...ADDED, action: { ...ADDED.action, id: 'orders.track' } }] } }],
  ['an added action with a binding', { actions: { add: [{ ...ADDED, action: { ...ADDED.action, binding: { target: { kind: 'pack', ref: 'advise' } } } }] } }],
  ['an added write for reading turns', { actions: { add: [{ ...ADDED, action: { ...ADDED.action, access: 'write', idempotent: false, confirmation: 'always' } }] } }],
  ['hooks', { hooks: { advise: 'x' } }],
  ['rules', { rules: [] }],
];
for (const [title, rest] of LOOSER) test(`an overlay cannot have ${title}`, () => assert.throws(() => apply(rest), codeOf('validation_failed')));

test('a time limit is compared with the one the gateway really gives, and refused when that is not known', async () => {
  const limit = (action: string, timeoutMs: number): Overlay => over(change(action, { timeoutMs }));
  const timeOf = (action: string, timeoutMs: number, defaultTimeoutMs?: number): number => actionOf(applyOverlay(pack.content, limit(action, timeoutMs), HOOK_NAMES, defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs }), action).timeoutMs;
  // The pack names no time for this one.
  assert.equal(timeOf('orders.track', 3000, 3000), 3000);
  assert.throws(() => timeOf('orders.track', 3001, 3000), codeOf('validation_failed', /the time limit would loosen/));
  assert.throws(() => timeOf('orders.track', 100), codeOf('validation_failed', /the usual one is not known/));
  // For this one it does, and that counts whatever the gateway gives the others.
  assert.equal(timeOf('orders.advise', 5000), 5000);
  assert.throws(() => timeOf('orders.advise', 5001, 60_000), codeOf('validation_failed', /the time limit would loosen/));

  // The same where overlays are proposed.
  const { store, ledger, overlays } = world();
  await assert.rejects(overlays.propose(ALPHA, limit('orders.track', 3000), alice), codeOf('validation_failed', /not known/));
  const told = createOverlays({ storage: store, ledger, identity: IDENTITY as never, packs: [pack], clock: CLOCK, crypto: cryptoRegistry, defaultTimeoutMs: 3000 });
  await assert.rejects(told.propose(ALPHA, limit('orders.track', 10_000), alice), codeOf('validation_failed', /would loosen/));
  await told.propose(ALPHA, limit('orders.track', 3000), alice);
});

test('an agent of a pack with a lower ceiling cannot be raised', () => {
  const tree = samplePack();
  tree['pack.json'].autonomy.ceiling = 'L3';
  const low = applyOverlay(pack.content, over({ ceiling: 'L2', actions: { disable: ['orders.cancel'] } }), HOOK_NAMES);
  assert.throws(() => applyOverlay(low, over({ agents: { orders: { ceiling: 'L3' } } }), HOOK_NAMES), codeOf('validation_failed', /the ceiling would loosen/));
  assert.throws(() => applyOverlay(low, over({ ceiling: 'L3' }), HOOK_NAMES), codeOf('validation_failed', /would loosen/));
});

test('an action that a rule of the pack names can be disabled', () => {
  const tree = samplePack();
  tree['rules.json'].rules[0].when = { field: 'action.id', op: 'eq', value: 'orders.advise' };
  const merged = applyOverlay(loadTree(tree).content, over({ actions: { disable: ['orders.advise'] } }), HOOK_NAMES);
  assert.equal(actionOf(merged, 'orders.advise'), undefined);
});

test('the result is checked as a whole, and names must exist', () => {
  // A tenant may put all writes out of reach by one word, and disable an action the rules name.
  assert.equal(apply({ ceiling: 'L2' }).agents[0]?.ceiling, 'L2');
  assert.throws(() => apply(change('orders.none', {})), codeOf('validation_failed', /not an action of the pack/));
  assert.throws(() => apply({ routing: [{ id: 'x', reason: 'x', all: ['x'], agent: 'nobody' }] }), codeOf('validation_failed', /names the agent nobody/));
  assert.throws(() => apply({ routing: [{ id: 'x', reason: 'x', all: ['(a+)+'], agent: 'orders' }] }), codeOf('validation_failed'));
  assert.throws(() => apply({ actions: { add: [{ ...ADDED, subAgent: 'none' }] } }), codeOf('validation_failed', /does not exist/));
  assert.throws(() => apply({ retention: { rules: { approvals: 1 } } }), codeOf('validation_failed', /not a kind of record the pack has a term for/));
  assert.throws(() => apply(slot({ amount: { minimum: 600 } })), codeOf('validation_failed'));
  assert.throws(() => applyOverlay(pack.content, over({ pack: 'other' }), HOOK_NAMES), codeOf('validation_failed', /this is shop/));
});

const ALPHA = tenantScope('demo-shop');
const BETA = tenantScope('demo-hotel');
const alice = staff('alice', 'demo-shop');
const BY: ActorRef = { kind: 'staff', id: 'bob' };
const TIGHTER = { format: 1, pack: 'shop', packVersion: '1.0.0', actions: { change: { 'orders.track': { confirmation: 'always' } } } };

function world(packs = [pack]) {
  const [store, ledger] = [new FakeDocuments(), new FakeLedger()];
  const overlays = createOverlays({ storage: store, ledger, identity: IDENTITY as never, packs, clock: CLOCK, crypto: cryptoRegistry });
  const activate = (scope: TenantScope, payload: JsonObject) => overlays.changeKind.apply(scope, { id: 'c-1', subject: overlays.changeKind.subjectOf(payload), payload, appliedBy: BY });
  return { store, ledger, overlays, activate };
}

test('proposing changes nothing; the approved change does, for this tenant only, and both are on the ledger', async () => {
  const { overlays, activate, ledger } = world();
  const { payload, digest } = await overlays.propose(ALPHA, TIGHTER, alice);
  assert.equal(await overlays.active(ALPHA, 'shop'), undefined);
  assert.deepEqual([overlays.changeKind.proposePermission, overlays.changeKind.approvePermission, overlays.changeKind.breakGlass], ['config.propose', 'config.approve', false]);
  assert.equal(overlays.changeKind.subjectOf(payload), `overlay:shop@${digest}`);
  await assert.rejects(activate(BETA, payload), codeOf('not_found'));
  await activate(ALPHA, payload);
  assert.deepEqual((await overlays.active(ALPHA, 'shop'))?.overlay, TIGHTER);
  assert.equal(await overlays.active(BETA, 'shop'), undefined);
  // It is asked for on every message, and checked once.
  assert.equal((await overlays.active(ALPHA, 'shop'))?.overlay, (await overlays.active(ALPHA, 'shop'))?.overlay);
  assert.ok(Object.isFrozen((await overlays.active(ALPHA, 'shop'))?.overlay.actions));
  assert.deepEqual(ledger.entries.map(({ tenant, entry }) => [tenant, entry.type]), [['demo-shop', 'pack.overlay.proposed'], ['demo-shop', 'pack.overlay.activated']]);
});

test('only somebody who may propose proposes, and only what would be valid', async () => {
  const { overlays, store } = world();
  await assert.rejects(overlays.propose(ALPHA, TIGHTER, staff('mallory', 'demo-shop')), codeOf('forbidden'));
  await assert.rejects(overlays.propose(ALPHA, { ...TIGHTER, actions: { change: { 'orders.cancel': { confirmation: 'policy' } } } }, alice), codeOf('validation_failed'));
  await assert.rejects(overlays.propose(ALPHA, { ...TIGHTER, pack: 'other' }, alice), codeOf('validation_failed', /not loaded/));
  assert.equal(store.rows.size, 0);
});

test('an approval counts for what it named, over what it named', async () => {
  const { overlays, activate, store } = world();
  const first = await overlays.propose(ALPHA, TIGHTER, alice);
  const second = await overlays.propose(ALPHA, { ...TIGHTER, actions: { disable: ['orders.advise'] } }, alice);
  await activate(ALPHA, first.payload);
  await assert.rejects(activate(ALPHA, second.payload), codeOf('conflict'));
  for (const payload of [{}, { ...first.payload, extra: 1 }, { ...first.payload, digest: 'x' }, { ...first.payload, pack: '../x' }]) assert.throws(() => overlays.changeKind.subjectOf(payload), codeOf('validation_failed'));

  // The draft of this pack, put under the name of another.
  const { pack: _pack, ...rest } = second.payload;
  store.rows.set(store.key(ALPHA, 'packs.overlays.drafts', `other.${second.digest.slice('sha-256:'.length)}`), [...store.rows.entries()].find(([key]) => key.includes(second.digest.slice('sha-256:'.length)))?.[1] as never);
  await assert.rejects(activate(ALPHA, { ...rest, pack: 'other', replaces: null }), codeOf('integrity_failed', /another pack/));

  // Somebody writes to the store: the draft before it is approved, then what is in force.
  const third = await overlays.propose(ALPHA, { ...TIGHTER, ceiling: 'L3' }, alice);
  const row = [...store.rows.entries()].find(([key]) => key.includes(third.digest.slice('sha-256:'.length)));
  assert.ok(row);
  store.rows.set(row[0], { ...row[1], value: { ...row[1].value, overlay: { ...TIGHTER, actions: {} } } });
  await assert.rejects(activate(ALPHA, third.payload), codeOf('integrity_failed'));
  const key = store.key(ALPHA, OVERLAYS, 'shop');
  const active = store.rows.get(key);
  assert.ok(active);
  store.rows.set(key, { ...active, value: { ...active.value, overlay: { ...TIGHTER, actions: {} } } });
  await assert.rejects(overlays.active(ALPHA, 'shop'), codeOf('integrity_failed'));
});

test('without the ledger nothing is proposed or put into force', async () => {
  const { overlays, activate, ledger, store } = world();
  const { payload } = await overlays.propose(ALPHA, TIGHTER, alice);
  (ledger as { append: unknown }).append = async () => Promise.reject(new Error('down'));
  const down = createOverlays({ storage: store, ledger, identity: IDENTITY as never, packs: [pack], clock: CLOCK, crypto: cryptoRegistry });
  await assert.rejects(down.changeKind.apply(ALPHA, { id: 'c-1', subject: 'x', payload, appliedBy: BY }));
  await assert.rejects(down.propose(ALPHA, { ...TIGHTER, ceiling: 'L3' }, alice));
  assert.equal(await overlays.active(ALPHA, 'shop'), undefined);
  void activate;
  assert.equal(store.rows.size, 1);
});
