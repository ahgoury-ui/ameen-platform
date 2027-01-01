/** Workflows of format 3: what each new step says, what is refused when a pack is loaded, and what a tenant may add. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOverlay, checkFiles, readOverlay, type PackContent } from '../src/index.js';
import { serve } from '../src/served.js';
import { HOOKS, codeOf, filesOf, loadTree, samplePack, type Tree } from './helpers.js';

const both = (en: string): object => ({ en, ar: `${en} (ar)` });
const TELL = {
  id: 'orders.tell', title: both('Tell'), description: 'Sends a message.', access: 'write', riskTier: 'low', minStrategyLevel: 'L3', maxAutonomy: 'L3', confirmation: 'policy', dataClassification: 'personal', idempotent: false, notifies: true,
  slots: [{ name: 'customerId', type: 'string', required: true, description: 'Whose', bind: 'customer.id' }, { name: 'state', type: 'string', required: true, description: 'What', prompt: both('What?') }],
  resultMasking: [], binding: { target: { kind: 'fixture' }, approval: { state: 'approved' } },
};

/** Asks, looks at the amount, has a person decide on large ones, waits for the parcel, cancels and tells. */
const REFUND = {
  id: 'refund', title: both('Refund'), description: 'A refund.', start: 'ask', patterns: ['refund'],
  steps: [
    { id: 'ask', kind: 'ask', slots: [{ name: 'order', type: 'string', required: true, description: 'Which', prompt: both('Which order?') }, { name: 'amount', type: 'amount', required: true, description: 'How much', prompt: both('How much?') }], next: 'size' },
    { id: 'size', kind: 'branch', cases: [{ from: '/ask/amount', op: 'gt', value: 100, next: 'approve' }], next: 'parcel' },
    { id: 'approve', kind: 'approval', covers: 'do', within: '2d', next: 'parcel', onRefused: 'no', onExpired: 'person', text: both('A colleague looks at it.') },
    { id: 'parcel', kind: 'wait', event: 'parcel-back', within: '30d', next: 'do', onExpired: 'no' },
    { id: 'do', kind: 'action', action: 'orders.cancel', arguments: { order: { from: '/ask/order' }, amount: { from: '/ask/amount' } }, next: 'pause', onFailure: 'person' },
    { id: 'pause', kind: 'wait', within: '5m', next: 'tell' },
    { id: 'tell', kind: 'notify', action: 'orders.tell', arguments: { state: { from: '/do/state' } }, next: 'done' },
    { id: 'done', kind: 'end', text: both('Done.') }, { id: 'no', kind: 'end', text: both('It was not done.') }, { id: 'person', kind: 'handoff', queue: 'service' },
  ],
};

function shop(): Tree {
  const tree = samplePack();
  tree['pack.json'].format = 3;
  tree['workflows/cancel.json'].steps[0].kind = 'ask';
  tree['workflows/refund.json'] = structuredClone(REFUND);
  tree['actions/orders.json'].actions.push(structuredClone(TELL));
  tree['agents/orders.json'].subAgents[1].actions.push('orders.tell');
  tree['fixtures/orders.json'].fixtures['orders.tell'] = { default: { sent: true } };
  return tree;
}
const check = (tree: Tree): unknown => checkFiles(filesOf(tree), HOOKS);
const step = (tree: Tree, id: string): any => tree['workflows/refund.json'].steps.find((one: { id: string }) => one.id === id);
const tell = (tree: Tree): any => tree['actions/orders.json'].actions.at(-1);
/** Makes the last action one with which a customer asks for a person. */
const asksForPerson = (tree: Tree): any => {
  const action = tell(tree);
  delete action.notifies;
  delete tree['workflows/refund.json'];
  action.slots = action.slots.slice(0, 1);
  return Object.assign(action, { handsOver: 'service' });
};

test('a pack of format 3 with every kind of step loads', () => {
  assert.doesNotThrow(() => check(shop()));
});

test('a pack of format 2 loads as before, and its steps are served in the words of format 3', () => {
  const { content } = loadTree(samplePack());
  const [flow] = serve(content, content, undefined).lists.workflows as any[];
  assert.equal(flow.steps[0].kind, 'ask');
  assert.equal(content.workflows[0]?.steps[0]?.kind, 'collect');
});

test('the queue of a request for a person is served beside the action, not in what the gateway takes', () => {
  const tree = shop();
  asksForPerson(tree);
  const { content } = loadTree(tree);
  const { actions, lists } = serve(content, content, undefined);
  assert.equal('handsOver' in (actions.get('orders.tell') as object), false);
  assert.deepEqual((lists.tools as any[]).flatMap(({ actionId, handsOver }) => (handsOver === undefined ? [] : [[actionId, handsOver]])), [['orders.tell', 'service']]);
});

test('the mark that an action only tells something is served beside the action, not in what the gateway takes', () => {
  const { content } = loadTree(shop());
  const { actions, lists } = serve(content, content, undefined);
  assert.equal('notifies' in (actions.get('orders.tell') as object), false);
  assert.deepEqual((lists.tools as any[]).filter(({ notifies }) => notifies === true).map(({ actionId }) => actionId), ['orders.tell']);
});

const SPOILED: readonly [title: string, spoil: (tree: Tree) => void, message: RegExp][] = [
  // The number
  ['a new step in a pack that says 2', (t) => { t['pack.json'].format = 2; t['workflows/cancel.json'].steps[0].kind = 'collect'; delete tell(t).notifies; t['workflows/refund.json'].steps = [{ id: 'ask', kind: 'wait', within: '1m', next: 'done' }, { id: 'done', kind: 'end' }]; }, /refund step ask: is of format 3, and pack\.json says 2/],
  ['the mark in a pack that says 2', (t) => { t['pack.json'].format = 2; t['workflows/cancel.json'].steps[0].kind = 'collect'; delete t['workflows/refund.json']; }, /orders\.tell: notifies is of format 3, and pack\.json says 2/],
  ['what is urgent in a pack that says 2', (t) => { t['pack.json'].format = 2; t['workflows/cancel.json'].steps[0].kind = 'collect'; t['routing.json'].rules[1].urgent = true; }, /rule cancel: urgent is of format 3, and pack\.json says 2/],
  ['the mark of a request for a person in a pack that says 2', (t) => { t['pack.json'].format = 2; t['workflows/cancel.json'].steps[0].kind = 'collect'; asksForPerson(t); }, /orders\.tell: handsOver is of format 3, and pack\.json says 2/],
  ['the old word in a pack that says 3', (t) => (t['workflows/cancel.json'].steps[0].kind = 'collect'), /step ask: is called ask in format 3/],
  ['a name that is for tenants', (t) => (t['workflows/refund.json'].id = 'x-refund'), /may not start with x-/],
  ['a request for a person that is a read', (t) => Object.assign(asksForPerson(t), { access: 'read', minStrategyLevel: 'L1', idempotent: true }), /orders\.tell: handsOver belongs to a write/],
  ['a request for a person that asks for a value', (t) => asksForPerson(t).slots.push({ name: 'about', type: 'string', required: true, description: 'What', prompt: both('What about?') }), /orders\.tell: handsOver belongs to a write that asks the customer for nothing/],
  ['a request for a person that is a notice as well', (t) => (asksForPerson(t).notifies = true), /orders\.tell: handsOver belongs to .* not marked with notifies/],
  ['a queue with a name no queue can have', (t) => (asksForPerson(t).handsOver = 'My queue'), /handsOver: must be an id/],
  // Size
  ['a workflow no run could hold', (t) => (step(t, 'done').text = both('x'.repeat(1990)), t['workflows/refund.json'].steps.push(...Array.from({ length: 9 }, (_, n) => ({ id: `s${n}`, kind: 'say', text: both('y'.repeat(1990)), next: n === 8 ? 'done' : `s${n + 1}` }))), step(t, 'tell').next = 's0'), /workflow refund: has \d{5} characters without its patterns, and a run can hold 32768/],
  // Ways around an approval
  ['a no that leads to the action all the same', (t) => (step(t, 'approve').onRefused = 'parcel'), /covers do, and its onRefused leads to do without another approval/],
  ['no answer that leads to the action all the same', (t) => (step(t, 'approve').onExpired = 'do'), /covers do, and its onExpired leads to do without another approval/],
  ['a no that leads to the same action in another step', (t) => { t['workflows/refund.json'].steps.push({ ...step(t, 'do'), id: 'twin' }); step(t, 'approve').onRefused = 'twin'; }, /its onRefused leads to twin without another approval/],
  // Parts
  ['an approval of nothing', (t) => delete step(t, 'approve').covers, /is a approval and has no covers/],
  ['an approval without a time', (t) => delete step(t, 'approve').within, /is a approval and has no within/],
  ['an approval without a way for no', (t) => delete step(t, 'approve').onRefused, /is a approval and has no onRefused/],
  ['an approval without a way for no answer', (t) => delete step(t, 'approve').onExpired, /is a approval and has no onExpired/],
  ['an approval that takes 31 days', (t) => (step(t, 'approve').within = '31d'), /within is longer than 30 days/],
  ['a wait of 91 days', (t) => (step(t, 'pause').within = '91d'), /within is longer than 90 days/],
  ['a wait of no time', (t) => (step(t, 'pause').within = '0m'), /within: must be a time/],
  ['a wait for an event that never gives up', (t) => delete step(t, 'parcel').onExpired, /waits for parcel-back and has no onExpired/],
  ['a wait for a time that has a way for a late event', (t) => (step(t, 'pause').onExpired = 'no'), /has onExpired and waits for no event/],
  ['an event that two waits name', (t) => Object.assign(step(t, 'pause'), { event: 'parcel-back', onExpired: 'no' }), /parcel-back, which another wait names/],
  ['a way that leads nowhere', (t) => (step(t, 'approve').onRefused = 'nobody'), /goes on to nobody, which does not exist/],
  ['a case that leads nowhere', (t) => (step(t, 'size').cases[0].next = 'nobody'), /goes on to nobody, which does not exist/],
  // What an approval covers
  ['an approval of a step that is no action', (t) => (step(t, 'approve').covers = 'pause'), /covers pause, which is not an action step/],
  ['an approval of a step that does not exist', (t) => (step(t, 'approve').covers = 'none'), /covers none, which is not an action step/],
  ['an approval of a step that comes before', (t) => { step(t, 'approve').next = 'no'; }, /covers do, which its next does not lead to/],
  ['an approval of values that are not there yet', (t) => {
    t['workflows/refund.json'].steps.push({ id: 'late', kind: 'ask', slots: [{ name: 'order', type: 'string', required: true, description: 'Which', prompt: both('Which?') }], next: 'do' });
    step(t, 'parcel').next = 'late';
    step(t, 'do').arguments.order.from = '/late/order';
  }, /covers do, which reads \/late\/order, and that is not known on every way to here/],
  ['an approval of a value that only one way gives', (t) => {
    t['workflows/refund.json'].steps.push({ id: 'look', kind: 'action', action: 'orders.track', arguments: { order: { from: '/ask/order' } }, next: 'approve', onFailure: 'approve' });
    step(t, 'size').cases[0].next = 'look';
    step(t, 'do').arguments.order.from = '/look/stage';
  }, /reads \/look\/stage, and that is not known on every way to here/],
  // Branches
  ['a branch without a case', (t) => (step(t, 'size').cases = []), /cases: must be a list of 1/],
  ['a comparison nobody knows', (t) => (step(t, 'size').cases[0].op = 'contains'), /op: must be one of eq, in, lt, lte, gt, gte/],
  ['more than a word', (t) => (step(t, 'size').cases[0].value = 'much'), /gt compares numbers/],
  ['more than something that is no number', (t) => (step(t, 'size').cases[0].from = '/ask/order'), /gt compares numbers, and \/ask\/order is none/],
  ['a list for one value', (t) => Object.assign(step(t, 'size').cases[0], { op: 'in', value: 5 }), /in needs a list/],
  ['one of two for one value', (t) => Object.assign(step(t, 'size').cases[0], { op: 'eq', value: [5, 6] }), /eq needs one value/],
  ['a branch on a value nobody gave', (t) => (step(t, 'size').cases[0].from = '/ask/color'), /does not collect color/],
  ['a branch on a masked value', (t) => {
    t['workflows/refund.json'].steps.push({ id: 'look', kind: 'action', action: 'orders.track', arguments: { order: { from: '/ask/order' } }, next: 'size', onFailure: 'person' });
    step(t, 'ask').next = 'look';
    Object.assign(step(t, 'size').cases[0], { from: '/look/card/cardNumber', op: 'eq', value: 'x' });
  }, /\/look\/card\/cardNumber is masked, so it can never be compared/],
  // Telling the customer
  ['a notification by an action without the mark', (t) => delete tell(t).notifies, /tell: names orders\.tell, which is not marked with notifies/],
  ['a notification that reads', (t) => Object.assign(tell(t), { access: 'read', idempotent: true }), /orders\.tell: notifies belongs to a write of the lowest risk with a slot bound to customer\.id/],
  ['a notification of some risk', (t) => (tell(t).riskTier = 'medium'), /orders\.tell: notifies belongs to a write of the lowest risk/],
  ['a notification to somebody who was named', (t) => { tell(t).dataClassification = 'public'; delete tell(t).slots[0].bind; tell(t).slots[0].prompt = both('Who?'); }, /orders\.tell: notifies belongs to a write of the lowest risk/],
  ['a notification with a way for a failure', (t) => (step(t, 'tell').onFailure = 'no'), /is a notify and cannot have onFailure/],
];

for (const [title, spoil, message] of SPOILED) {
  test(`refused: ${title}`, () => {
    const tree = shop();
    spoil(tree);
    assert.throws(() => check(tree), codeOf('validation_failed', message));
  });
}

test('after a no a workflow may ask staff again, or do something else', () => {
  const again = shop();
  step(again, 'approve').onRefused = 'pause';
  Object.assign(step(again, 'pause'), { next: 'approve' });
  step(again, 'do').next = 'tell';
  assert.doesNotThrow(() => check(again));
  const less = shop();
  less['workflows/refund.json'].steps.push({ ...step(less, 'do'), id: 'less', arguments: { order: { from: '/ask/order' }, amount: { value: 10 } } });
  step(less, 'approve').onRefused = 'less';
  assert.doesNotThrow(() => check(less));
});

test('a pack of a later format is refused by its number', () => {
  const tree = shop();
  tree['pack.json'].format = 4;
  assert.throws(() => check(tree), codeOf('validation_failed', /pack\.json\.format: must be one of 2, 3/));
});

const pack = loadTree(shop());
const over = (workflows: object, rest: object = {}): PackContent => applyOverlay(pack.content, readOverlay({ format: 1, pack: 'shop', packVersion: '1.0.0', ...rest, workflows }), new Set(pack.hooks.keys()));
const OWN = { ...REFUND, id: 'x-refund', patterns: ['money back'] };

test('a tenant adds a workflow, takes one of the pack away, and the pack stays as it was', () => {
  const merged = over({ add: [OWN], disable: ['refund'] });
  assert.deepEqual(merged.workflows.map(({ id }) => id), ['x-refund', 'cancel']);
  assert.deepEqual(pack.content.workflows.map(({ id }) => id), ['cancel', 'refund']);
});

test('a tenant may add one to a pack of format 2', () => {
  const old = loadTree(samplePack());
  const add = { ...OWN, steps: [{ id: 'ask', kind: 'wait', within: '1h', next: 'do' }, { id: 'do', kind: 'action', action: 'orders.list', arguments: {}, next: 'done', onFailure: 'done' }, { id: 'done', kind: 'end' }] };
  assert.equal(applyOverlay(old.content, readOverlay({ format: 1, pack: 'shop', packVersion: '1.0.0', workflows: { add: [add] } }), new Set(old.hooks.keys())).workflows.length, 2);
});

test('a workflow of a tenant is held to what one of a pack is held to', () => {
  assert.throws(() => over({ add: [REFUND] }), codeOf('validation_failed', /must start with x-/));
  assert.throws(() => over({ disable: ['none'] }), codeOf('validation_failed', /none: is not a workflow of the pack/));
  // No agent would answer for it, and nobody could ask for it.
  assert.throws(() => over({ add: [{ ...OWN, start: 'done', steps: [{ id: 'done', kind: 'end' }] }] }), codeOf('validation_failed', /x-refund: has no action step/));
  assert.throws(() => over({ add: [OWN, OWN] }), codeOf('validation_failed', /x-refund is used twice/));
  assert.throws(() => over({ add: [{ ...OWN, steps: OWN.steps.map((one) => (one.id === 'do' ? { ...one, action: 'orders.none' } : one)) }] }), codeOf('validation_failed', /names the action orders\.none/));
  assert.throws(() => over({ add: [{ ...OWN, steps: OWN.steps.map((one) => (one.id === 'ask' ? { ...one, kind: 'collect' } : one)) }] }), codeOf('validation_failed', /is called ask in format 3/));
  // What it needs was taken away by the same overlay.
  assert.throws(() => over({ add: [OWN] }, { actions: { disable: ['orders.cancel'] } }), codeOf('validation_failed', /names the action orders\.cancel, which does not exist/));
});

test('a tenant may mark an action of its own, under the same terms', () => {
  const { binding: _binding, ...own } = TELL;
  const add = (action: object): object => ({ actions: { add: [{ agent: 'orders', subAgent: 'status', action: { ...own, id: 'custom.tell', ...action } }] } });
  assert.doesNotThrow(() => over({}, add({})));
  assert.throws(() => over({}, add({ riskTier: 'medium' })), codeOf('validation_failed', /custom\.tell: notifies belongs to a write of the lowest risk/));
});
