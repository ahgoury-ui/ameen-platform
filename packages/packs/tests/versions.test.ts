/** Several versions of one pack in a deployment: a tenant runs the newest, or the one it is pinned to and no other. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { compareVersions, createOverlays, createPackLoader, createPackRegistry, readPackReference, type LoadedPack } from '../src/index.js';
import { CLOCK, FakeDocuments, FakeLedger, HOOKS, IDENTITY, TRUST, codeOf, loadTree, samplePack, signed, staff, type Tree } from './helpers.js';

const SHOP = tenantScope('demo-shop');
const own = HOOKS['shop']!;
const HOOKS_OF = Object.fromEntries(['1.0.0', '1.1.0', '1.9.0', '1.10.0', '1.3.0', '2.0.0'].map((one) => [`shop@${one}`, { ...own, version: one }]));
function version(version: string, change: (tree: Tree) => void = () => {}): LoadedPack {
  const tree = structuredClone(samplePack());
  tree['pack.json'].version = version;
  change(tree);
  return loadTree(tree, HOOKS_OF);
}
const withoutTracking = (tree: Tree): void => {
  tree['pack.json'].description = 'the next release';
};
const packs = [version('1.0.0'), version('1.10.0', withoutTracking), version('1.9.0')];

test('an unpinned tenant runs the newest version, a pinned one its own, and a pin nobody loaded is an outage and not another version', async () => {
  const runs = async (installed: string): Promise<string | undefined> => (await createPackRegistry({ packs, installed: async () => [installed] }).packs(SHOP))[0]?.version;
  assert.equal(await runs('shop'), '1.10.0');
  assert.equal(await runs('shop@1.0.0'), '1.0.0');
  await assert.rejects(runs('shop@2.0.0'), codeOf('unavailable'));
  await assert.rejects(createPackRegistry({ packs, installed: async () => ['shop', 'shop@1.0.0'] }).packs(SHOP), codeOf('unavailable'));
  assert.throws(() => createPackRegistry({ packs: [...packs, version('1.9.0')], installed: async () => [] }), codeOf('conflict'));
});

test('versions are ordered by their numbers, and a pre-release comes before its release', () => {
  const sorted = ['1.10.0', '1.9.0', '1.10.0-rc.1', '2.0', '1.0.0+b'].sort(compareVersions);
  assert.deepEqual(sorted, ['1.0.0+b', '1.9.0', '1.10.0-rc.1', '1.10.0', '2.0']);
  for (const bad of ['', '@1', 'Shop', 'shop@', 'shop@1@2', 'shop@../x', '../shop', 7]) assert.equal(readPackReference(bad), undefined, String(bad));
});

test('a directory named for a version holds that version of that pack', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'packs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (name: string, own: string): Promise<void> => {
    const tree = structuredClone(samplePack());
    tree['pack.json'].version = own;
    for (const [file, text] of signed(tree)) {
      await mkdir(dirname(join(root, name, file)), { recursive: true });
      await writeFile(join(root, name, file), text);
    }
  };
  const loader = createPackLoader({ trust: TRUST, hooks: HOOKS_OF });
  await put('shop@1.0.0', '1.0.0');
  await put('shop', '1.1.0');
  assert.deepEqual((await loader.loadAll(root)).map((pack) => pack.version).sort(), ['1.0.0', '1.1.0']);
  await put('shop@1.2.0', '1.3.0');
  await assert.rejects(loader.loadAll(root), codeOf('validation_failed'));
});

test('the overlay in force is tried on every loaded version, and one is proposed over the version its tenant runs', async () => {
  const next = version('2.0.0', (tree) => {
    const text = JSON.stringify(tree).replaceAll('orders.track', 'orders.follow');
    for (const key of Object.keys(tree)) delete tree[key];
    Object.assign(tree, JSON.parse(text));
  });
  const documents = new FakeDocuments();
  let installed = ['shop@1.0.0'];
  const overlays = createOverlays({ storage: documents as never, ledger: new FakeLedger() as never, identity: IDENTITY as never, packs: [version('1.0.0'), next], installed: async () => installed, clock: CLOCK, crypto: cryptoRegistry });
  const maker = staff('alice', 'demo-shop');
  const proposal = await overlays.propose(SHOP, { format: 1, pack: 'shop', packVersion: '1.0.0', actions: { disable: ['orders.track'] } }, maker);
  assert.equal(await overlays.fit(SHOP, 'shop'), undefined, 'nothing is in force yet');
  await overlays.changeKind.apply(SHOP, { id: 'chg-1', subject: overlays.changeKind.subjectOf(proposal.payload), payload: proposal.payload, appliedBy: { kind: 'staff', id: 'anna' } });
  const fit = await overlays.fit(SHOP, 'shop');
  assert.deepEqual(fit?.versions.map(({ version: one, fits }) => [one, fits]), [['2.0.0', false], ['1.0.0', true]]);
  assert.match(fit?.versions[0]?.problem ?? '', /orders\.track/);
  installed = ['shop'];
  await assert.rejects(overlays.propose(SHOP, { format: 1, pack: 'shop', packVersion: '1.0.0', actions: { disable: ['orders.track'] } }, maker), codeOf('validation_failed'));
  assert.deepEqual((await overlays.proposals(SHOP)).items.map(({ pack, digest }) => [pack, digest]), [['shop', proposal.digest]]);
});

test('what a tenant would be served is tried without keeping it, with its overlays or as shipped', async () => {
  const documents = new FakeDocuments();
  const tree = JSON.parse(JSON.stringify(samplePack())) as Tree;
  tree['pack.json'].id = 'other';
  const other = loadTree(tree, { ...HOOKS_OF, 'other@1.0.0': { ...own, pack: 'other' } });
  const overlays = createOverlays({ storage: documents as never, ledger: new FakeLedger() as never, identity: IDENTITY as never, packs, installed: async () => ['shop'], clock: CLOCK, crypto: cryptoRegistry });
  const registry = createPackRegistry({ packs: [...packs, other], installed: async () => ['shop'], overlays });
  await registry.tryPacks(['shop@1.0.0']);
  for (const [references, why] of [[['shop', 'other'], /two packs of this tenant define/], [['shop', 'shop@1.0.0'], /installed twice/], [['shop@7.0.0'], /not loaded/], [['shop', 'a', 'b', 'c', 'd'], /can have 4 packs/]] as const) {
    await assert.rejects(registry.tryPacks(references), (error: Error) => codeOf('unavailable')(error) && why.test(error.message), String(references));
  }
  await documents.documents.put(SHOP, 'packs.overlays', 'shop', { digest: 'sha-256:none', overlay: { format: 1, pack: 'shop' } });
  await registry.tryPacks(['shop']);
  await assert.rejects(registry.tryPacks(['shop'], SHOP), codeOf('integrity_failed'));
  const fit = await overlays.fit(SHOP, 'shop');
  assert.deepEqual([fit?.digest, fit?.versions.map(({ fits }) => fits)], [undefined, [false, false, false]]);
  assert.equal((await registry.packs(tenantScope('demo-shop-2')))[0]?.version, '1.10.0', 'one tenant\'s damage is its own');
});

test('an overlay is taken away by an approved change over exactly the one in force, and the pack then holds as shipped', async () => {
  const documents = new FakeDocuments();
  const overlays = createOverlays({ storage: documents as never, ledger: new FakeLedger() as never, identity: IDENTITY as never, packs: [version('1.0.0')], clock: CLOCK, crypto: cryptoRegistry });
  const { payload, digest } = await overlays.propose(SHOP, { format: 1, pack: 'shop', packVersion: '1.0.0', actions: { disable: ['orders.track'] } }, staff('alice', 'demo-shop'));
  const apply = (content: object): Promise<void> => overlays.changeKind.apply(SHOP, { id: 'chg-1', subject: '', payload: content as never, appliedBy: { kind: 'staff', id: 'bob' } });
  await assert.rejects(apply({ pack: 'shop', digest: null, replaces: null }), codeOf('validation_failed'));
  await assert.rejects(apply({ pack: 'shop', digest: null, replaces: digest }), codeOf('conflict'));
  await apply(payload);
  await assert.rejects(apply({ pack: 'shop', digest: null, replaces: `sha-256:${'A'.repeat(43)}` }), codeOf('conflict'));
  await apply({ pack: 'shop', digest: null, replaces: digest });
  assert.equal(await overlays.active(SHOP, 'shop'), undefined);
});
