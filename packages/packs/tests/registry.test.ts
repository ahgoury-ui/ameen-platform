import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantIdOf, tenantScope, type TenantScope } from '@ameen/kernel';
import { SECTIONS, createPackRegistry, readOverlay, synonymsOf, type ActiveOverlay, type LoadedPack } from '../src/index.js';
import { HOOKS, codeOf, loadTree, samplePack, type Tree } from './helpers.js';

const shop = loadTree(samplePack());
const ALPHA = tenantScope('demo-shop');
const BETA = tenantScope('demo-hotel');

/** The sample under another name, with its actions renamed so that both fit one tenant. */
function second(change: (tree: Tree) => void = () => {}): LoadedPack {
  const tree = JSON.parse(JSON.stringify(samplePack()).replaceAll('orders', 'visits')) as Tree;
  tree['pack.json'].id = 'visits';
  tree['pack.json'].retention.rules = { ledger: 3000, transcripts: 10 };
  change(tree);
  const module = HOOKS['shop'];
  assert.ok(module);
  return loadTree(tree, { visits: { ...module, pack: 'visits' } });
}

const active = (rest: object): ActiveOverlay => ({ overlay: readOverlay({ format: 1, pack: 'shop', packVersion: '1.0.0', ...rest }), digest: 'sha-256:0123456789abcdef' });
function registry(installed: Record<string, readonly string[]>, overlays: Record<string, ActiveOverlay> = {}, packs = [shop, second()]) {
  return createPackRegistry({
    packs,
    installed: async (scope: TenantScope) => installed[tenantIdOf(scope)] ?? [],
    overlays: { active: async (scope, packId) => (packId === 'shop' ? overlays[tenantIdOf(scope)] : undefined) },
  });
}

test('a tenant has the actions, bindings and data of the packs it installed, and no others', async () => {
  const packs = registry({ 'demo-shop': ['shop'], 'demo-hotel': ['visits'] });
  assert.deepEqual(await packs.packs(ALPHA), [{ id: 'shop', version: '1.0.0', verified: true }]);
  assert.deepEqual((await packs.actions(ALPHA)).map(({ id }) => id), ['orders.list', 'orders.track', 'orders.cancel', 'orders.advise']);
  assert.equal(await packs.action(BETA, 'orders.track'), undefined);
  assert.equal(await packs.defaultBinding(BETA, 'orders.track'), undefined);
  assert.equal(await packs.fixtures.get(BETA, 'orders.track', undefined, {}), undefined);
  assert.deepEqual(await packs.packs(tenantScope('demo-clinic')), []);
  assert.equal(await packs.section(tenantScope('demo-clinic'), 'agents'), undefined);
});

test('an action is served as the kernel describes it, and a write binding with the approval the pack stated', async () => {
  const packs = registry({ 'demo-shop': ['shop'] });
  const track = await packs.action(ALPHA, 'orders.track');
  assert.equal(track?.version, '1.0.0');
  for (const own of ['binding', 'ui', 'routing', 'personalFields', 'plainFields', 'slotHints']) assert.equal(Object.hasOwn(track ?? {}, own), false, own);
  assert.deepEqual(await packs.defaultBinding(ALPHA, 'orders.cancel'), { actionId: 'orders.cancel', version: '1.0.0', source: 'fixture', target: { kind: 'fixture', ref: 'orders.cancel' }, argumentMapping: [], resultMapping: [], approval: { state: 'approved' }, secrets: {} });
  assert.deepEqual((await packs.defaultBinding(ALPHA, 'orders.advise'))?.target, { kind: 'pack', ref: 'shop.advise' });
  assert.equal(typeof (await packs.hooks(ALPHA, 'shop.advise')), 'function');
});

test('a hook is found for a tenant that has its pack, and for no other', async () => {
  const packs = registry({ 'demo-shop': ['shop'], 'demo-hotel': ['visits'], 'demo-bank': [] });
  assert.equal(typeof (await packs.hooks(BETA, 'visits.advise')), 'function');
  for (const [scope, ref] of [[BETA, 'shop.advise'], [ALPHA, 'visits.advise'], [tenantScope('demo-bank'), 'shop.advise'], [ALPHA, 'shop.other'], [ALPHA, 'constructor']] as const) assert.equal(await packs.hooks(scope, ref), undefined, ref);
  await assert.rejects(registry({ 'demo-shop': ['shop', 'gone'] }).hooks(ALPHA, 'shop.advise'), codeOf('unavailable'));
});

test('demonstration data answers by the arguments, or with the default', async () => {
  const packs = registry({ 'demo-shop': ['shop'] });
  assert.deepEqual(await packs.fixtures.get(ALPHA, 'orders.track', undefined, { order: 'O-2' }), { stage: 'sent' });
  assert.equal(((await packs.fixtures.get(ALPHA, 'orders.track', undefined, { order: 'o-9' })) as { stage: string }).stage, 'packed');
});

test('every section is served, versioned by its content, and marked with its pack', async () => {
  const packs = registry({ 'demo-shop': ['shop', 'visits'] });
  for (const name of SECTIONS) {
    const section = await packs.section(ALPHA, name);
    assert.match(section?.version ?? '', /^sha-256:/, name);
  }
  assert.equal(await packs.section(ALPHA, 'constructor'), undefined);
  const agents = (await packs.section(ALPHA, 'agents'))?.content as { pack: string; id: string }[];
  assert.deepEqual(agents.map(({ pack, id }) => [pack, id]), [['shop', 'orders'], ['visits', 'visits']]);
  const tools = (await packs.section(ALPHA, 'tools'))?.content as { actionId: string; personalFields: string[]; plainFields: string[]; ui?: object }[];
  assert.deepEqual(tools.filter(({ actionId }) => actionId === 'orders.track').map(({ personalFields, plainFields, ui }) => [personalFields, plainFields, ui]), [[['courier'], ['stage'], { component: 'info_card', version: 1 }]]);
  // Of two packs the stricter term counts: records longest, conversations shortest.
  assert.deepEqual((await packs.section(ALPHA, 'retention'))?.content, { rules: { ledger: 3000, transcripts: 10 } });
});

test('an overlay with a time limit is served only where the usual one is known and not shorter', async () => {
  const overlay = active({ actions: { change: { 'orders.track': { timeoutMs: 3000 } } } });
  const served = (limits: { defaultTimeoutMs?: number }) => createPackRegistry({ packs: [shop], installed: async () => ['shop'], overlays: { active: async () => overlay }, ...limits }).action(ALPHA, 'orders.track');
  assert.equal((await served({ defaultTimeoutMs: 3000 }))?.timeoutMs, 3000);
  await assert.rejects(served({ defaultTimeoutMs: 2000 }), codeOf('unavailable'));
  await assert.rejects(served({}), codeOf('unavailable'));
});

test('the overlay of one tenant changes nothing for another', async () => {
  const packs = registry({ 'demo-shop': ['shop'], 'demo-hotel': ['shop'] }, { 'demo-shop': active({ actions: { change: { 'orders.track': { confirmation: 'always' } }, disable: ['orders.advise'] } }) });
  const [own, other] = [await packs.action(ALPHA, 'orders.track'), await packs.action(BETA, 'orders.track')];
  assert.deepEqual([own?.confirmation, other?.confirmation], ['always', 'never']);
  // Receipts name the version, so an action that an overlay changed has another one.
  assert.deepEqual([own?.version, other?.version, (await packs.action(ALPHA, 'orders.list'))?.version], ['1.0.0+0123456789ab', '1.0.0', '1.0.0']);
  assert.equal(await packs.defaultBinding(ALPHA, 'orders.advise'), undefined);
  assert.ok(await packs.defaultBinding(BETA, 'orders.advise'));
});

test('words that mean the same are those of the packs and those the tenant added, for that tenant only', async () => {
  const tree = samplePack();
  tree['pack.json'].synonyms = [['parcel', 'package']];
  const own = loadTree(tree);
  const packs = registry({ 'demo-shop': ['shop'], 'demo-hotel': ['shop'] }, { 'demo-shop': active({ synonyms: [['pouch', 'gift bag']] }) }, [own]);
  const wordsOf = synonymsOf(packs);
  assert.deepEqual(await wordsOf(ALPHA), [['parcel', 'package'], ['pouch', 'gift bag']]);
  assert.deepEqual(await wordsOf(BETA), [['parcel', 'package']]);
  assert.deepEqual(own.content.manifest.synonyms, [['parcel', 'package']], 'the pack stays as it was');
  // A tenant without packs, or whose packs cannot be served, has none, and its search goes on.
  assert.deepEqual(await wordsOf(tenantScope('demo-bank')), []);
  assert.deepEqual(await synonymsOf({ section: () => Promise.reject(new Error('down')) })(ALPHA), []);
});

test('an added action has no default binding: the tenant binds it', async () => {
  const action = { id: 'custom.points', title: { en: 'Points' }, description: 'Points.', access: 'read', riskTier: 'low', minStrategyLevel: 'L1', maxAutonomy: 'L3', confirmation: 'never', dataClassification: 'public', idempotent: true, slots: [], resultMasking: [] };
  const packs = registry({ 'demo-shop': ['shop'] }, { 'demo-shop': active({ actions: { add: [{ agent: 'orders', subAgent: 'status', action }] } }) });
  assert.equal((await packs.action(ALPHA, 'custom.points'))?.version, '1.0.0+0123456789ab');
  assert.equal(await packs.defaultBinding(ALPHA, 'custom.points'), undefined);
});

test('what cannot be served as a whole is not served at all', async () => {
  const refused = codeOf('unavailable');
  const spoiled = active({ actions: { change: { 'orders.gone': { confirmation: 'always' } } } });
  const cases: [string, ReturnType<typeof registry>][] = [
    ['a pack that is not loaded', registry({ 'demo-shop': ['shop', 'other'] })],
    ['a pack twice', registry({ 'demo-shop': ['shop', 'shop'] })],
    ['an overlay that does not fit this version', registry({ 'demo-shop': ['shop'] }, { 'demo-shop': spoiled })],
    ['two packs with one action', registry({ 'demo-shop': ['shop', 'visits'] }, {}, [shop, second((tree) => Object.assign(tree, JSON.parse(JSON.stringify(tree).replace(/visits\.(?!json)/g, 'orders.'))))])],
    ['two packs with one agent', registry({ 'demo-shop': ['shop', 'visits'] }, {}, [shop, second((tree) => (tree['agents/visits.json'].id = 'orders', tree['routing.json'].rules.forEach((rule: { agent: string }) => (rule.agent = 'orders')), Object.keys(tree).filter((path) => path.startsWith('evals/')).forEach((path) => (tree[path] = tree[path].replaceAll('"agent":"visits"', '"agent":"orders"')))))])],
  ];
  for (const [title, packs] of cases) {
    await assert.rejects(packs.actions(ALPHA), refused, title);
    await assert.rejects(packs.defaultBinding(ALPHA, 'orders.list'), refused, title);
    await assert.rejects(packs.section(ALPHA, 'rules'), refused, title);
    await assert.rejects(packs.fixtures.get(ALPHA, 'orders.list', undefined, {}), refused, title);
  }
  assert.throws(() => createPackRegistry({ packs: [shop, shop], installed: async () => [] }), codeOf('conflict'));
});

test('a change of the overlay is seen on the next call', async () => {
  const overlays: Record<string, ActiveOverlay> = {};
  const packs = registry({ 'demo-shop': ['shop'] }, overlays);
  assert.equal((await packs.action(ALPHA, 'orders.track'))?.confirmation, 'never');
  overlays['demo-shop'] = active({ actions: { change: { 'orders.track': { confirmation: 'policy' } } } });
  assert.equal((await packs.action(ALPHA, 'orders.track'))?.confirmation, 'policy');
});

test('what a tenant adds to the notice at the start is said after what the pack says there, never in its place', async () => {
  const overlay = { digest: `sha-256:${'d'.repeat(43)}`, overlay: { format: 1, pack: 'shop', packVersion: '1.0.0', disclosures: [{ version: 'own', locale: 'en', text: 'Calls are recorded.', show: 'conversation_start' }] } } as const;
  const notices = (await createPackRegistry({ packs: [shop], installed: async () => ['shop'], overlays: { active: async () => overlay } }).section(ALPHA, 'disclosures'))?.content as { locale: string; version: string; text: string }[];
  assert.deepEqual(notices.map(({ locale, version, text }) => [locale, version, text]), [['en', '1+own', 'An assistant (en).\nCalls are recorded.'], ['ar', '1', 'An assistant (ar).']]);
});
