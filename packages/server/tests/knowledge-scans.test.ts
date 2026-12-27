/** Files read as pictures: two people who compare at once, what a tenant may keep, and that nothing of a file stays behind. On every store. */
import assert from 'node:assert/strict';
import { platformScope, type StoragePort, type Tenant, type TenantScope } from '@ameen/kernel';
import { SCAN_PAGE_BYTES, type SourceRecord } from '@ameen/knowledge';
import { CHECKER, MAKER, T, fileTerms, kit, reasonIs, type Kit } from './knowledge-kit.js';
import { everyStore } from './knowledge-stores.js';
import { fakePdf, fakePictures } from './picture-kit.js';

const [SHOP, HOTEL] = [T('demo-shop'), T('demo-hotel')];
const REASON = { by: MAKER, reason: 'no longer so' };
const ROWS = { 1: ['Gold card [300] SAR', 'Classic card [100] SAR', 'Platinum card [500] SAR'] };
interface Given { readonly id?: string; readonly name?: string; readonly replace?: boolean; readonly scope?: TenantScope; readonly bytes?: Uint8Array; readonly title?: string }
const add = (k: Kit, { id = 'fees', name = 'fees.png', replace = false, scope = SHOP, bytes = Uint8Array.of(1, 2, 3), title = 'Fees' }: Given = {}): Promise<SourceRecord> => k.knowledge.library.add(scope, { id, terms: fileTerms({ name, title }), content: bytes, replace, by: MAKER });
const recordOf = async (k: Kit, id = 'fees'): Promise<SourceRecord> => (await k.knowledge.library.parts.shelf.need(SHOP, id)).record;
const blobs = async (storage: StoragePort, scope: TenantScope = SHOP): Promise<readonly string[]> => (await storage.blobs.list(scope, { prefix: 'knowledge/', limit: 200 })).items.map(({ key }) => key);

/** The store as a node sees it that is held up, once, before it has the figures it is to compare. */
function heldUp(storage: StoragePort): { readonly storage: StoragePort; readonly arrived: Promise<void>; go(): void } {
  const [arrived, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const { blobs: own } = storage;
  const held: StoragePort['blobs'] = {
    put: (...given) => own.put(...given), delete: (...given) => own.delete(...given), list: (...given) => own.list(...given),
    async get(scope, key) {
      if (key.endsWith('/marks')) await (arrived.resolve(), released.promise);
      return own.get(scope, key);
    },
  };
  return { storage: { ...storage, blobs: held }, arrived: arrived.promise, go: () => released.resolve() };
}

everyStore('of two people who compare figures at once, one is told to look again, and nothing either of them found is lost', async (storage) => {
  const slow = heldUp(storage);
  const [one, two] = [kit({ pictures: fakePictures(ROWS) }, { storage }), kit({ pictures: fakePictures(ROWS) }, { storage: slow.storage })];
  await add(one);
  await one.run(SHOP);
  const look = async (k: Kit, version: string, right: readonly (readonly [string, string])[], wrong: readonly (readonly [string, string])[] = []): Promise<SourceRecord> => {
    const of = (list: readonly (readonly [string, string])[]) => list.map(([id, text]) => ({ id, text }));
    return k.knowledge.library.scans?.compared(SHOP, 'fees', { version, right: of(right), wrong: of(wrong), by: CHECKER }) as Promise<SourceRecord>;
  };
  const version = (await recordOf(one)).waiting?.id as string;
  // The slower one has seen the state before, and writes after the other.
  const late = look(two, version, [['1-1-2', '100']]);
  const refused = assert.rejects(late, reasonIs('changed'));
  await slow.arrived;
  await look(one, version, [['1-0-2', '300']]);
  slow.go();
  await refused;
  assert.deepEqual([(await recordOf(one)).waiting?.scanned?.confirmed, (await recordOf(one)).waiting?.scanned?.open], [['1-0-2'], 2]);
  await look(two, version, [['1-1-2', '100']], [['1-2-2', '500']]);
  const { waiting } = await recordOf(one);
  assert.deepEqual([waiting?.scanned?.confirmed, waiting?.scanned?.struck, waiting?.scanned?.open], [['1-0-2', '1-1-2'], ['1-2-2'], 0]);
});

everyStore('files that are kept count against what a tenant may keep: with their pages, each once, and none for a bundle that brings none', async (storage) => {
  const limits = { maxTenantFileBytes: SCAN_PAGE_BYTES + 8000 };
  const k = kit({ pictures: fakePictures(ROWS), limits }, { storage });
  const file = (first: number, size = 1000): Uint8Array => new Uint8Array(size).fill(first);
  await assert.rejects(add(k, { bytes: file(1, 9000) }), reasonIs('quota_bytes'));
  assert.deepEqual(await blobs(storage), []);
  await add(k, { bytes: file(1) });
  // Its pages are still to come, and there has to be room for them.
  await assert.rejects(add(k, { id: 'other', bytes: file(2) }), reasonIs('quota_bytes'));
  await k.run(SHOP);
  const kept = async (): Promise<number> => (await storage.blobs.list(SHOP, { prefix: 'knowledge/', limit: 200 })).items.filter(({ key }) => key.split('/').length > 3).reduce((sum, { size }) => sum + size, 0);
  assert.equal((await recordOf(k)).waiting?.scanned?.bytes, await kept(), 'as many as there are');
  await add(k, { id: 'other', bytes: file(2) });
  await k.run(SHOP);
  await k.knowledge.library.scans?.compared(SHOP, 'fees', { version: (await recordOf(k)).waiting?.id ?? '', right: [['1-0-2', '300'], ['1-1-2', '100'], ['1-2-2', '500']].map(([id = '', text = '']) => ({ id, text })), wrong: [], by: CHECKER });
  await k.knowledge.library.use(SHOP, await k.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  const full = kit({ pictures: fakePictures(ROWS), limits: { maxTenantFileBytes: await kept() + SCAN_PAGE_BYTES } }, { storage });
  // The file in use, given again under another title, is there already. Another one beside it is not.
  await assert.rejects(add(full, { bytes: file(3), replace: true }), reasonIs('quota_bytes'));
  await assert.rejects(add(full, { id: 'third', bytes: file(3) }), reasonIs('quota_bytes'));
  await add(full, { bytes: file(1), replace: true, title: 'Fees of this year' });
  // Text is no file that is kept, another tenant has room of its own, and a bundle brings text alone.
  await full.knowledge.library.add(SHOP, { id: 'text', terms: fileTerms(), content: 'A copy costs five.', replace: false, by: MAKER });
  await add(full, { bytes: file(3), scope: HOTEL });
  const [exported] = await full.knowledge.library.exported(SHOP);
  assert.equal(JSON.stringify(exported).includes('bytes'), false);
  const over = kit({ limits: { maxTenantFileBytes: 1 } }, { storage });
  await over.knowledge.library.restore(SHOP, { ...JSON.parse(JSON.stringify(exported)), id: 'restored' }, CHECKER);
  assert.deepEqual([(await recordOf(over, 'restored')).active?.scanned?.file, (await recordOf(over, 'restored')).active?.scanned?.bytes], [null, 0]);
});

everyStore('where the pages of a file turn out to be more than there is room for, it is not used and says why', async (storage) => {
  await add(kit({ pictures: fakePictures(ROWS) }, { storage }));
  const small = kit({ pictures: fakePictures(ROWS), limits: { maxTenantFileBytes: 100 } }, { storage });
  await small.run(SHOP);
  const { waiting, attempt } = await recordOf(small);
  assert.deepEqual([waiting, attempt?.outcome, attempt?.reason], [null, 'failed', 'quota_bytes']);
});

everyStore('a file that waits to be read, or could not be, goes at once with its source or for the next one, also while it is being read', async (storage) => {
  const pictures = fakePictures(ROWS);
  const [k, paged] = [kit({ pictures }, { storage }), kit({ pictures, reader: fakePdf({}, [1, 2]) }, { storage })];
  const { library } = k.knowledge;
  await add(k);
  assert.ok((await blobs(storage)).length > 0);
  await library.withdraw(SHOP, 'fees', REASON);
  assert.deepEqual(await blobs(storage), [], 'queued');
  pictures.pages.set(1, 'picture_unclear');
  await add(k);
  await k.run(SHOP);
  assert.equal((await recordOf(k)).attempt?.reason, 'picture_unclear');
  assert.ok((await blobs(storage)).length > 0);
  await library.withdraw(SHOP, 'fees', REASON);
  assert.deepEqual(await blobs(storage), [], 'failed');
  // Replaced before it was read: of the first file nothing is left.
  const first = (await add(k)).wanted?.file?.name as string;
  const second = (await add(k, { bytes: Uint8Array.of(9), replace: true })).wanted?.file?.name as string;
  assert.deepEqual([(await blobs(storage)).some((key) => key.includes(first)), (await blobs(storage)).some((key) => key.includes(second))], [false, true]);
  await library.add(SHOP, { id: 'fees', terms: fileTerms(), content: 'A copy costs five.', replace: true, by: MAKER });
  assert.equal((await blobs(storage)).length, 1, 'the text alone');
  await library.withdraw(SHOP, 'fees', REASON);
  // Withdrawn in the middle of reading: what that wrote afterwards goes too, however it ends.
  for (const [ends, next] of [['read', ['Free']], ['failed', new Error('broken')], ['cut off', ['Free']]] as const) {
    pictures.pages.set(1, ['Gold card']).set(2, next);
    await add(paged, { name: 'fees.pdf' });
    pictures.during = async () => {
      if (ends === 'cut off') paged.clock.advance(200_000);
      if ((await recordOf(k)).state !== 'withdrawn') await library.withdraw(SHOP, 'fees', REASON);
    };
    await paged.run(SHOP).catch(() => undefined);
    delete pictures.during;
    assert.deepEqual(await blobs(storage), [], ends);
  }
});

everyStore('a tenant that is erased leaves no original, page or reading of a picture, and its neighbour keeps all', async (storage, platform) => {
  const [k, at] = [kit({ pictures: fakePictures({ 1: ['Gold card fee is high'] }) }, { storage }), new Date(0).toISOString()];
  for (const scope of [SHOP, HOTEL]) {
    await platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: 'x', mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at } as Tenant);
    await add(k, { scope });
    await k.run(scope);
    await k.knowledge.library.use(scope, await k.knowledge.library.proposal(scope, 'fees'), CHECKER);
    await add(k, { scope, id: 'unread', bytes: Uint8Array.of(7) });
  }
  const before = await blobs(storage, HOTEL);
  assert.deepEqual(before.map((key) => key.split('/').at(-1)).filter((part) => /^(?:original|page-1|shown-1|marks)$/.test(part ?? '')).sort(), ['marks', 'original', 'original', 'page-1', 'shown-1']);
  await platform.tenants.erase(platformScope(), SHOP.tenantId);
  assert.deepEqual([await blobs(storage), await blobs(storage, HOTEL)], [[], before]);
});
