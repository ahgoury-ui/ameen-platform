/** The smaller mistakes in a pack or an overlay: each is found, and the message says which it is. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionDoc } from '../src/index.js';
import { applyOverlay, checkFiles, readOverlay } from '../src/index.js';
import { HOOKS, codeOf, filesOf, loadTree, samplePack, type Tree } from './helpers.js';

const act = (tree: Tree, id: string): any => tree['actions/orders.json'].actions.find((action: ActionDoc) => action.id === id);
const flow = (tree: Tree): any => tree['workflows/cancel.json'];
const system = (tree: Tree): any => tree['connections/system.json'];
/** A set about retrieval with one question and one document. */
const retrieval = (tree: Tree, asks: object, document: object | null = {}): void => {
  tree['pack.json'].evals.push({ id: 'asked', kind: 'retrieval', threshold: 1, description: 'x' });
  tree['evals/asked.jsonl'] = JSON.stringify({ id: 'q-1', query: 'x', ...asks });
  if (document) tree['evals/asked.documents.jsonl'] = JSON.stringify({ id: 'fees', title: 'Fees', locale: 'en', text: 'It costs five.', ...document });
};
const caseLine = (tree: Tree, rest: object): void => void (tree['evals/routing.jsonl'] += `${JSON.stringify({ id: 'r-3', query: 'x', ...rest })}\n`);
const answerLine = (tree: Tree, response: object): void => {
  tree['pack.json'].evals.push({ id: 'answers', kind: 'grounding', threshold: 1, description: 'x' });
  tree['evals/answers.jsonl'] = JSON.stringify({ id: 'g-1', query: 'x', expect: { agent: 'orders' }, response });
};
const deep = (levels: number): unknown => (levels === 0 ? 1 : { a: deep(levels - 1) });

const SPOILED: readonly [title: string, spoil: (tree: Tree) => void, message: RegExp][] = [
  // Forms
  ['a text that is a number', (t) => (t['pack.json'].description = 5), /description: must be a text/],
  ['a number that is a text', (t) => (t['pack.json'].evals[0].threshold = '1'), /threshold: must be a number/],
  ['a truth that is a text', (t) => (act(t, 'orders.list').idempotent = 'yes'), /idempotent: must be true or false/],
  ['a list that is an object', (t) => (act(t, 'orders.list').slots = {}), /slots: must be a list/],
  ['an empty list', (t) => (t['pack.json'].locales = []), /locales: must be a list of 1/],
  ['an object that is a list', (t) => (t['pack.json'].autonomy = []), /autonomy: must be an object/],
  ['names that are a list', (t) => (t['pack.json'].displayName = ['x']), /displayName: must be an object/],
  ['more names than a file may have', (t) => (t['pack.json'].retention.rules = Object.fromEntries(Array.from({ length: 33 }, (_, n) => [`r${n}`, 1]))), /rules: has more than 32/],
  ['a name nobody can use', (t) => (t['pack.json'].retention.rules = { 'A b': 1 }), /is not a usable name/],
  ['data that nests without end', (t) => (t['data/advice.json'] = deep(20)), /nests deeper/],
  ['half a character', (t) => (t['data/advice.json'] = '{"text":"\\ud800"}'), /not well-formed/],
  ['demonstration data that is no object', (t) => (t['fixtures/orders.json'].fixtures['orders.list'].default = 5), /default: must be an object/],
  ['a mask that keeps characters and drops them', (t) => (act(t, 'orders.track').resultMasking[0].strategy = 'drop'), /belongs to the strategy partial/],
  ['a choice without choices', (t) => delete act(t, 'orders.cancel').slots[3].values, /belongs to the type enum/],
  ['bounds of a text', (t) => (act(t, 'orders.track').slots[1].minimum = 1), /bounds belong to a number/],
  ['bounds the wrong way round', (t) => (act(t, 'orders.cancel').slots[2].minimum = 501), /lowest value is above the highest/],
  ['a question about who the customer is', (t) => (act(t, 'orders.list').slots[0].prompt = { en: 'Who?' }), /is never asked/],
  ['a mapping with two sources', (t) => (act(t, 'orders.track').binding.resultMapping = [{ to: '/a', from: '/b', value: 1 }]), /exactly one of from, template and value/],
  ['a template that would run something', (t) => (act(t, 'orders.track').binding.resultMapping = [{ to: '/a', template: '{{a()}}' }]), /placeholder that is not/],
  ['a binding to a hook without its name', (t) => delete act(t, 'orders.advise').binding.target.ref, /names the hook, for the kind pack only/],
  ['a mapping to many places', (t) => (act(t, 'orders.track').binding.resultMapping = [{ to: '/a/*', from: '/b' }]), /may not hold \*/],
  ['rules for items without a list', (t) => (act(t, 'orders.track').binding.resultMapping = [{ to: '/a', value: 1, each: [{ to: '/b', from: '/b' }] }]), /belongs to a rule with from/],
  ['a list inside a list in a template', (t) => (act(t, 'orders.track').binding.resultMapping = [{ to: '/a', from: '/a', each: [{ to: '/b', from: '/b', each: [] }] }]), /each: unknown key/],
  ['a description of the result that nobody checks', (t) => (act(t, 'orders.track').resultSchema = { type: 'object', oneOf: [] }), /resultSchema: oneOf is not a word/],
  ['a currency without its words', (t) => (t['pack.json'].currency = { code: 'AED' }), /words: is missing/],
  ['a currency that is no code', (t) => (t['pack.json'].currency = { code: 'dirham', words: ['dirham'] }), /currency\.code: must be/],
  ['a word for a currency with a figure in it', (t) => (t['pack.json'].currency = { code: 'AED', words: ['500 dirhams'] }), /words\[0\]: must be/],
  // Texts
  ['a default locale that is not offered', (t) => (t['pack.json'].defaultLocale = 'fr'), /defaultLocale: is not among the locales/],
  ['a disclosure in a language of no use', (t) => t['pack.json'].disclosures.push({ version: '1', locale: 'fr', text: 'x', show: 'every_answer' }), /disclosures: has a text in fr/],
  ['a title in a language of no use', (t) => (act(t, 'orders.list').title.fr = 'x'), /has a text in fr/],
  ['an action with a name that is for tenants', (t) => (act(t, 'orders.list').id = 'custom.list'), /custom\.list: may not start with custom\./],
  // Slot hints
  ['a hint for no slot', (t) => (act(t, 'orders.track').slotHints.number = {}), /number is not a slot of the action/],
  ['a hint for who the customer is', (t) => (act(t, 'orders.track').slotHints.customerId = { patterns: [{ pattern: '(c-\\d)' }] }), /customerId is set by the gateway/],
  ['a hint that finds nothing', (t) => (act(t, 'orders.track').slotHints.order.patterns[0].pattern = 'o-1'), /neither a value nor a group/],
  ['a hint for a value that is not a choice', (t) => (act(t, 'orders.cancel').slotHints = { reason: { patterns: [{ pattern: 'gift', value: 'gift' }] } }), /gift is not a value of the slot/],
  ['choices from an action that does not exist', (t) => (act(t, 'orders.track').slotHints.order.options.action = 'orders.none'), /choices from orders\.none, which does not exist/],
  // Data, rules, routes and templates
  ['demonstration data for an argument that is not there', (t) => (t['fixtures/orders.json'].fixtures['orders.track'].cases[0].when = { number: 1 }), /number is not a slot of the action/],
  ['demonstration data for no action', (t) => (t['fixtures/orders.json'].fixtures['orders.none'] = { default: {} }), /orders\.none is not an action/],
  ['demonstration data given twice', (t) => (t['fixtures/more.json'] = { fixtures: { 'orders.list': { default: {} } } }), /has demonstration data already/],
  ['a limit on an action that does not exist', (t) => (t['rules.json'].limits = [{ id: 'l', actions: ['orders.none'] }]), /rules\.json: names the action orders\.none/],
  ['a route to a sub-agent that does not exist', (t) => (t['routing.json'].rules[0].subAgent = 'none'), /names the sub-agent none/],
  ['a template for no action', (t) => (system(t).bindings[0].actionId = 'orders.none'), /names an action that does not exist/],
  ['a template for no operation', (t) => (system(t).bindings[0].operation = 'none'), /names the operation none/],
  ['a read on an operation that writes', (t) => (system(t).operations.getOrder.method = 'POST'), /a read on an operation that writes/],
  ['a template that takes everything', (t) => (system(t).bindings[0].resultMapping = []), /resultMapping: must be a list of 1/],
  ['a template that does not say where a masked field comes from', (t) => system(t).bindings[0].resultMapping.pop(), /does not say where \/card\/cardNumber comes from/],
  ['a template that copies a masked field under a name of the system', (t) => delete system(t).bindings[0].resultMasking, /copies \/card whole and has no resultMasking/],
  ['a template whose masks are elsewhere', (t) => (system(t).bindings[0].resultMasking[0].path = '/other/pan'), /copies \/card whole and has no resultMasking/],
  // Workflows
  ['a workflow that gives too much', (t) => (flow(t).steps[1].arguments.color = { value: 'red' }), /gives color, which is not a slot/],
  ['an argument with two sources', (t) => (flow(t).steps[1].arguments.order.value = 'o-1'), /order needs exactly one of from and value/],
  ['an argument from the step itself', (t) => (flow(t).steps[1].arguments.order.from = '/do/order'), /which is not another step/],
  ['an argument nobody collected', (t) => (flow(t).steps[1].arguments.order.from = '/ask/number'), /does not collect number/],
  ['an argument from a step that gives nothing', (t) => (flow(t).steps[1].arguments.order.from = '/person/order'), /which gives nothing/],
  ['a step without what it needs', (t) => delete flow(t).steps[1].onFailure, /is a action and has no onFailure/],
  ['a step with what it cannot have', (t) => (flow(t).steps[3].next = 'ask'), /is a handoff and cannot have next/],
  ['a question without words', (t) => delete flow(t).steps[0].slots[0].prompt, /asks for order, which has no prompt/],
  ['a workflow that starts nowhere', (t) => (flow(t).start = 'none'), /starts at none/],
  ['a step nobody reaches', (t) => flow(t).steps.push({ id: 'lost', kind: 'end' }), /step lost: is never reached/],
  ['two steps with one id', (t) => flow(t).steps.push({ id: 'done', kind: 'end' }), /two steps with one id/],
  ['two workflows with one id', (t) => (t['workflows/again.json'] = flow(t)), /cancel/],
  // Evaluation cases
  ['a case with two expectations', (t) => caseLine(t, { expect: { agent: 'orders' }, reject: { agent: 'orders' } }), /exactly one of expect and reject/],
  ['a case that rejects nothing', (t) => caseLine(t, { reject: {} }), /reject: names nothing/],
  ['a case that expects nothing at all', (t) => caseLine(t, {}), /exactly one of expect and reject, or noDocument/],
  ['a word that means the same as nothing', (t) => (t['pack.json'].synonyms = [['parcel']]), /synonyms/],
  ['a synonym that is a pattern', (t) => (t['pack.json'].synonyms = [['parcel', '(a+)+']]), /synonyms/],
  ['a turn in which nobody does anything', (t) => (t['evals/slots.jsonl'] = '{"id":"s-1","turns":[{"expect":{"state":"done"}}]}'), /exactly one of say and fill/],
  ['a case that is not JSON', (t) => (t['evals/routing.jsonl'] += '{\n'), /routing\.jsonl:3: is not JSON/],
  ['more cases than a set may have', (t) => (t['evals/routing.jsonl'] = Array.from({ length: 5001 }, (_, n) => `{"id":"r-${n}","query":"x","expect":{"agent":"orders"}}`).join('\n')), /more than 5000 cases/],
  ['a case about an agent that does not exist', (t) => caseLine(t, { expect: { agent: 'none' } }), /names the agent none/],
  ['a case about a sub-agent that does not exist', (t) => caseLine(t, { expect: { agent: 'orders', subAgent: 'none' } }), /names the sub-agent none/],
  ['a case about an action elsewhere', (t) => caseLine(t, { expect: { agent: 'orders', subAgent: 'status', action: 'orders.cancel' } }), /which status does not have/],
  ['a case about a component nobody declared', (t) => answerLine(t, { components: ['chart'] }), /names the component chart/],
  ['a result better than all', (t) => (t['pack.json'].evals[0].baseline = { passed: 3, total: 2 }), /passed is more than total/],
  ['a result on other cases', (t) => (t['pack.json'].evals[0].baseline = { passed: 3, total: 3 }), /is about 3 cases, and 2 are as they were/],
  ['a result that counts a changed case', (t) => Object.assign(t['pack.json'].evals[0], { baseline: { passed: 2, total: 2 }, changed: { 'r-1': 'The query.' } }), /is about 2 cases, and 1 are as they were/],
  ['questions without the documents they are asked of', (t) => retrieval(t, { finds: { source: 'fees', contains: 'five' } }, null), /asked\.documents\.jsonl: is missing/],
  ['a question about a document that is not there', (t) => retrieval(t, { finds: { source: 'hours', contains: 'five' } }), /names the document hours, which the set does not have/],
  ['a question that says neither what is found nor that nothing is', (t) => retrieval(t, {}), /exactly one of finds and nothing/],
  ['a document without a language', (t) => retrieval(t, { nothing: true }, { locale: undefined }), /documents\.jsonl:1.*locale/],
  ['a change of a case that is not there', (t) => (t['pack.json'].evals[0].changed = { 'r-9': 'x' }), /r-9 is not a case/],
];

for (const [title, spoil, message] of SPOILED) {
  test(`refuses ${title}`, () => {
    const tree = samplePack();
    spoil(tree);
    assert.throws(() => checkFiles(filesOf(tree), HOOKS), codeOf('validation_failed', message));
  });
}

test('a case may say only that no document answers it', () => {
  const tree = samplePack();
  caseLine(tree, { noDocument: true });
  assert.doesNotThrow(() => checkFiles(filesOf(tree), HOOKS));
});

test('what a hook module makes must be hooks', () => {
  const shop = HOOKS['shop'];
  assert.ok(shop);
  for (const made of [{ advise: 'x' }, { 'Not A Name': async () => null }]) assert.throws(() => loadTree(samplePack(), { shop: { ...shop, create: () => made as never } }), codeOf('validation_failed', /not a usable hook/));
});

const pack = loadTree(samplePack());
const apply = (rest: object): unknown => applyOverlay(pack.content, readOverlay({ format: 1, pack: 'shop', packVersion: '1.0.0', ...rest }), new Set(pack.hooks.keys()));
const change = (id: string, value: object): object => ({ actions: { change: { [id]: value } } });
const ADDED = { agent: 'orders', subAgent: 'status', action: { ...pack.content.actions[0], id: 'other.points', binding: undefined } };
delete (ADDED.action as { binding?: unknown }).binding;

const OVERLAYS: readonly [title: string, overlay: object, message: RegExp][] = [
  ['an added action without the prefix', { actions: { add: [ADDED] } }, /must start with custom\./],
  ['a change of who the customer is', change('orders.track', { slots: { customerId: { pattern: '^c-1$' } } }), /is set by the gateway and cannot be changed/],
  ['a slot the action does not have', change('orders.track', { slots: { number: { required: true } } }), /number is not a slot/],
  ['a change of what it disables', { actions: { change: { 'orders.track': { confirmation: 'always' } }, disable: ['orders.track'] } }, /is changed and disabled/],
  ['a synonym that is no word', { synonyms: [['parcel', '.*']] }, /synonyms/],
  ['an agent the pack does not have', { agents: { none: { ceiling: 'L1' } } }, /overlay agent none: is not an agent/],
];
for (const [title, overlay, message] of OVERLAYS) test(`an overlay is refused with ${title}`, () => assert.throws(() => apply(overlay), codeOf('validation_failed', message)));

test('a pattern the pack gave a slot cannot be replaced', () => {
  const tree = samplePack();
  act(tree, 'orders.track').slots[1].pattern = '^o-\\d+$';
  const { content, hooks } = loadTree(tree);
  const overlay = readOverlay({ format: 1, pack: 'shop', packVersion: '1.0.0', ...change('orders.track', { slots: { order: { pattern: '.' } } }) });
  assert.throws(() => applyOverlay(content, overlay, new Set(hooks.keys())), codeOf('validation_failed', /cannot be replaced/));
});

test('a template may give the items of a list other names, and still says where each masked place comes from', () => {
  const tree = samplePack();
  act(tree, 'orders.track').resultMasking.push({ path: '/lines/*/phone', strategy: 'redact' });
  tree['fixtures/orders.json'].fixtures['orders.track'].default.lines = [{ phone: '1' }];
  const { resultMapping } = system(tree).bindings[0];
  resultMapping.push({ to: '/lines', from: '/rows', each: [{ to: '/sku', from: '/s' }] });
  assert.throws(() => loadTree(tree), /does not say where \/lines\/\*\/phone comes from/);
  resultMapping[resultMapping.length - 1].each.push({ to: '/phone', from: '/tel' });
  assert.doesNotThrow(() => loadTree(tree));
});
