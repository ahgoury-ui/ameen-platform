/** What was read from pictures: gaps where nothing certain was read, figures that wait for a person, and originals that stay with their version and no longer. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, type TenantScope } from '@ameen/kernel';
import { KNOWLEDGE_QUEUE, type SourceRecord } from '@ameen/knowledge';
import { MemoryStore } from '@ameen/store';
import { CHECKER, MAKER, T, fileTerms, kit, reasonIs, type Kit } from './knowledge-kit.js';
import { fakePdf, fakePictures } from './picture-kit.js';

const SHOP = T('demo-shop');
const BYTES = Uint8Array.of(1, 2, 3);
const add = (k: Kit, name = 'fees.png', { id = 'fees', replace = false, scope = SHOP, bytes = BYTES } = {}): Promise<SourceRecord> => k.knowledge.library.add(scope, { id, terms: fileTerms({ name, title: 'Fees' }), content: bytes, replace, by: MAKER });
const recordOf = async (k: Kit, scope: TenantScope = SHOP, id = 'fees'): Promise<SourceRecord> => (await k.knowledge.library.parts.shelf.need(scope, id)).record;
const textOf = async (k: Kit): Promise<string[]> => ((await k.knowledge.library.parts.shelf.read(SHOP, 'fees', (await recordOf(k)).waiting?.id ?? ''))?.passages ?? []).map(({ text }) => text);
const marksOf = async (k: Kit) => (await k.knowledge.library.scans?.marks(SHOP, 'fees', (await recordOf(k)).waiting as never)) as NonNullable<Awaited<ReturnType<NonNullable<Kit['knowledge']['library']['scans']>['marks']>>>;
const blobs = async (k: Kit, scope: TenantScope = SHOP): Promise<string[]> => (await k.storage.blobs.list(scope, { prefix: 'knowledge/', limit: 200 })).items.map(({ key }) => key);
const compared = async (k: Kit, right: readonly string[], wrong: readonly string[] = []): Promise<SourceRecord> => {
  const { figures } = await marksOf(k);
  const pick = (texts: readonly string[]) => texts.map((text) => figures.find((figure) => figure.text === text) as (typeof figures)[number]).map(({ id, text }) => ({ id, text }));
  return k.knowledge.library.scans?.compared(SHOP, 'fees', { version: (await recordOf(k)).waiting?.id ?? '', right: pick(right), wrong: pick(wrong), by: CHECKER }) as Promise<SourceRecord>;
};

test('pictures are refused where nobody switched them on, as before, and kinds that are not read say what to do', async () => {
  const off = kit();
  await assert.rejects(add(off), (error: Error) => reasonIs('format_unsupported')(error) && /pictures are not read/.test(error.message));
  await assert.rejects(add(kit({ pictures: fakePictures({}, []) })), reasonIs('format_unsupported'));
  await assert.rejects(add(kit({ pictures: fakePictures({}) }), 'fees.tiff'), (error: Error) => reasonIs('format_unsupported')(error) && /PNG or JPEG/.test(error.message));
  // A PDF of pictures alone has no text for whoever reads none.
  await assert.rejects(add(kit({ reader: fakePdf({}, [1]) }), 'fees.pdf'), reasonIs('no_text'));
  assert.deepEqual(await blobs(off), []);
});

test('what was read keeps a gap where it is not certain, tells a figure only beside a word, and says how certain it is', async () => {
  const pictures = fakePictures({ 1: ['Gold card yearly fee | [300] SAR', '[79]', 'Late payment ? costs # SAR', '? #', '# ?', 'Free for members'] });
  const k = kit({ pictures });
  assert.equal((await add(k)).waiting, null);
  assert.equal((await recordOf(k)).wanted?.file?.format, 'png');
  await k.run(SHOP);
  assert.deepEqual(await textOf(k), ['Gold card yearly fee; 300 SAR\n[…]\nLate payment […] costs […] SAR\n[…]\nFree for members']);
  const { waiting, wanted, attempt } = await recordOf(k);
  assert.deepEqual([wanted, attempt?.outcome, waiting?.scanned?.figures, waiting?.scanned?.open, waiting?.scanned?.pages], [null, 'changed', 1, 1, [1]]);
  const { figures, gaps } = await marksOf(k);
  assert.deepEqual(figures, [{ id: '1-1-0', page: 1, text: '300', certainty: 97, box: [400, 0, 425, 30] }]);
  assert.deepEqual(gaps.map(({ figure }) => figure), [true, false, true, false, true, true, false]);
  await compared(k, ['300']);
  await k.knowledge.library.use(SHOP, await k.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  const [found] = await k.knowledge.retrieve(SHOP, { text: 'What is the yearly fee of the gold card?', locale: 'en', topK: 1, accessLabels: [] });
  assert.deepEqual([found?.citation.pictureCertainty, found?.more], [97, true]);
});

test('a passage says that there is more where its page or the pages beside it go on, also where what follows was not read', async () => {
  const moreOf = async (over: Parameters<typeof kit>[0], name: string): Promise<(readonly [string, boolean])[]> => {
    const k = kit(over);
    await add(k, name);
    await k.run(SHOP);
    return ((await k.knowledge.library.parts.shelf.read(SHOP, 'fees', (await recordOf(k)).waiting?.id ?? ''))?.passages ?? []).map(({ text, more }) => [text.slice(0, 24), more === true]);
  };
  const long = (words: string): string => `${words} ${'and so on '.repeat(40)}`.trim();
  assert.deepEqual(await moreOf({ pictures: fakePictures({ 1: ['Card replacement is free'] }) }, 'a.png'), [['Card replacement is free', false]]);
  assert.deepEqual(await moreOf({ pictures: fakePictures({ 1: [long('Card replacement is free'), long('Except premium cards')] }) }, 'a.png'), [['Card replacement is free', true], ['Except premium cards and', true]]);
  // The rest is a gap and nothing else, so it makes no passage: the one before it says so.
  assert.deepEqual(await moreOf({ pictures: fakePictures({ 1: [`Card replacement is free ${'x '.repeat(212)}x`, '? ?'] }) }, 'a.png'), [['Card replacement is free', true]]);
  // Pages go on in each other, whether they are text, a picture, or a picture nobody could read.
  const pdf = (text: Record<number, string>, scans: number[], pages: Parameters<typeof fakePictures>[0]) => moreOf({ pictures: fakePictures(pages), reader: fakePdf(text, scans) }, 'a.pdf');
  assert.deepEqual(await pdf({ 1: 'Contents', 2: 'Replacement is free' }, [3], { 3: ['Except premium cards'] }), [['Contents', false], ['Replacement is free', true], ['Except premium cards', true]]);
  assert.deepEqual(await pdf({ 5: 'Except premium cards', 7: 'Contacts' }, [4], { 4: ['Replacement is free'] }), [['Replacement is free', true], ['Except premium cards', true], ['Contacts', false]]);
  assert.deepEqual(await pdf({}, [1, 2], { 1: ['Replacement is free'], 2: 'picture_unclear' }), [['Replacement is free', true]]);
  assert.deepEqual(await pdf({ 1: 'Replacement is free' }, [2], { 2: 'picture_unclear' }), [['Replacement is free', true]]);
});

test('a figure counts as compared only by its number and as it was read, and one that is wrong becomes a gap in another version', async () => {
  const k = kit({ pictures: fakePictures({ 1: ['Gold card [300] SAR', 'Classic card [100] SAR', 'Platinum card [500] SAR'] }) });
  await add(k);
  await k.run(SHOP);
  const { scans } = k.knowledge.library;
  const version = (await recordOf(k)).waiting?.id as string;
  const look = (right: { id: string; text: string }[], wrong: { id: string; text: string }[] = [], of = version) => scans?.compared(SHOP, 'fees', { version: of, right, wrong, by: CHECKER });
  for (const bad of [[{ id: '1-0-2', text: '3OO' }], [{ id: '9-0-2', text: '300' }], [{ id: '1-0-2', text: '300' }, { id: '1-0-2', text: '300' }], []]) await assert.rejects(look(bad) as Promise<unknown>, reasonIs('field'));
  await assert.rejects(look([{ id: '1-0-2', text: '300' }], [{ id: '1-0-2', text: '300' }]) as Promise<unknown>, reasonIs('field'));
  await assert.rejects(look([{ id: '1-0-2', text: '300' }], [], 'another') as Promise<unknown>, reasonIs('changed'));
  // The library holds to it by itself, whoever asks.
  await assert.rejects(k.knowledge.library.use(SHOP, await k.knowledge.library.proposal(SHOP, 'fees'), CHECKER), reasonIs('figures_open'));
  assert.equal((await compared(k, ['300'])).waiting?.scanned?.open, 2);
  const after = await compared(k, [], ['100']);
  assert.notEqual(after.waiting?.id, version);
  assert.deepEqual([after.waiting?.scanned?.figures, after.waiting?.scanned?.open], [2, 1], 'what was found to be right stays so');
  assert.deepEqual(await textOf(k), ['Gold card 300 SAR\nClassic card […] SAR\nPlatinum card 500 SAR']);
  assert.equal(JSON.stringify(await marksOf(k)).includes('"100"'), false);
  assert.equal((await compared(k, ['500'])).waiting?.scanned?.open, 0);
  assert.ok(!(await blobs(k)).some((key) => key.includes(version)), 'the version with the wrong figure is gone');
  const said = k.entries.filter(({ entry }) => entry.type === 'knowledge.source.figures_compared').map(({ entry }) => entry.data);
  assert.deepEqual(said.map((data) => [data?.['right'], data?.['wrong'], data?.['open']]), [[['1-0-2'], [], 2], [[], ['1-1-2'], 1], [['1-2-2'], [], 0]]);
});

test('a PDF is put together from pages with text and pages that are pictures; one that cannot be read is counted and does not hold up the others', async () => {
  const pictures = fakePictures({ 2: ['Pool open until [22:00]'], 4: 'picture_form' });
  const k = kit({ pictures, reader: fakePdf({ 1: 'Welcome to the house.', 3: 'Breakfast is included.' }, [2, 4]) });
  await add(k, 'house.pdf');
  await k.run(SHOP);
  assert.deepEqual(pictures.asked.map(({ page }) => page), [2, 4]);
  assert.deepEqual(await textOf(k), ['Welcome to the house.', 'Pool open until 22:00', 'Breakfast is included.']);
  const { waiting } = await recordOf(k);
  assert.deepEqual([waiting?.scanned?.pages, waiting?.scanned?.notRead, waiting?.pictures], [[2], [4], 1]);
  // A document of text alone goes as it always did.
  const plain = kit({ pictures, reader: fakePdf({ 1: 'Welcome.' }, []) });
  assert.equal((await add(plain, 'house.pdf')).waiting?.scanned, undefined);
  await assert.rejects(add(kit({ pictures, reader: fakePdf({}, [1, 2, 3]), limits: { maxScannedPages: 2 } }), 'house.pdf'), reasonIs('too_many_scans'));
});

test('a long document is read by one job after the other, and no page twice', async () => {
  const pages = Array.from({ length: 5 }, (_, at) => at + 1);
  const pictures = fakePictures(Object.fromEntries(pages.map((page) => [page, [`Page number [${page}] of the house rules`]])));
  const k = kit({ pictures, reader: fakePdf({}, pages) });
  pictures.during = () => k.clock.advance(80_000);
  await add(k, 'house.pdf');
  // Under the lease the worker of the server takes.
  let jobs = 0;
  for (;;) {
    const [job] = await k.storage.jobs.lease(SHOP, KNOWLEDGE_QUEUE, { workerId: 'test', leaseMs: 600_000, limit: 1 });
    if (!job) break;
    await k.knowledge.handle(SHOP, job);
    jobs += 1;
  }
  assert.equal(jobs, 2);
  assert.deepEqual(pictures.asked.map(({ page }) => page), pages);
  assert.equal((await recordOf(k)).waiting?.scanned?.figures, 5);
});

test('a picture that cannot be read says why, stays as it was given, and is not tried again by itself; a server that is busy or stops is no fault of it', async () => {
  const pictures = fakePictures({ 1: 'picture_unclear' });
  const k = kit({ pictures });
  await add(k);
  await k.run(SHOP);
  assert.deepEqual([(await recordOf(k)).attempt?.reason, (await recordOf(k)).waiting], ['picture_unclear', null]);
  k.clock.advance(7_200_000);
  await k.knowledge.tend(SHOP);
  assert.equal(await k.run(SHOP), 0);
  const busy = kit({ pictures: fakePictures({ 1: new PlatformError(ErrorCodes.CONFLICT, 'busy', { details: { reason: 'reader_busy' } }) }) });
  await add(busy);
  await assert.rejects(busy.run(SHOP));
  assert.equal((await recordOf(busy)).attempt, null);
});

test('the original, the pages and what was read go with the last version that needs them, and the hourly sweep keeps what is in use and takes the rest', async () => {
  const pictures = fakePictures({ 1: ['Gold card fee is high'] });
  const k = kit({ pictures });
  await add(k);
  await k.run(SHOP);
  await k.knowledge.library.use(SHOP, await k.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  await k.run(SHOP);
  const active = (await recordOf(k)).active as NonNullable<SourceRecord['active']>;
  const { scans } = k.knowledge.library;
  assert.deepEqual(await scans?.original(SHOP, 'fees', active), BYTES);
  assert.deepEqual([...(await scans?.page(SHOP, 'fees', active, 1) ?? [])].slice(1, 4), [...Buffer.from('PNG')]);
  assert.equal(await scans?.page(SHOP, 'fees', active, 2), undefined);
  const inUse = await blobs(k);
  assert.equal(inUse.length, 6);
  k.clock.advance(7_200_000);
  await k.knowledge.tend(SHOP);
  assert.deepEqual(await blobs(k), inUse);
  // The next version comes from another file; both are there until it is used.
  pictures.pages.set(1, ['Gold card fee is low']);
  await add(k, 'fees.png', { replace: true, bytes: Uint8Array.of(9) });
  await k.run(SHOP);
  assert.equal((await blobs(k)).length, 12);
  await k.knowledge.library.use(SHOP, await k.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  assert.ok(!(await blobs(k)).some((key) => key.includes(active.scanned?.file as string) || key.includes(active.id)));
  await k.knowledge.library.withdraw(SHOP, 'fees', { by: MAKER, reason: 'old' });
  assert.deepEqual(await blobs(k), []);
  // One that was withdrawn while it waited to be read leaves nothing either.
  await add(k, 'fees.png', { bytes: Uint8Array.of(7) });
  await k.knowledge.library.withdraw(SHOP, 'fees', { by: MAKER, reason: 'old' });
  k.clock.advance(7_200_000);
  await k.knowledge.tend(SHOP);
  assert.deepEqual(await blobs(k), []);
});

test('no tenant sees or reads the picture of another', async () => {
  const pictures = fakePictures({ 1: ['Gold card fee is high'] });
  const k = kit({ pictures });
  await add(k);
  await k.run(T('demo-bank'));
  assert.deepEqual(pictures.asked, []);
  await k.run(SHOP);
  assert.deepEqual([pictures.asked.map(({ tenant }) => tenant), await blobs(k, T('demo-bank'))], [['demo-shop'], []]);
  const { waiting } = await recordOf(k);
  assert.equal(await k.knowledge.library.scans?.original(T('demo-bank'), 'fees', waiting as never), undefined);
});

test('a bundle carries what was read and says that it was, without the pictures, and one that hides it is refused', async () => {
  const k = kit({ pictures: fakePictures({ 1: ['Gold card [300] SAR'] }) });
  await add(k);
  await k.run(SHOP);
  await compared(k, ['300']);
  await k.knowledge.library.use(SHOP, await k.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  const [exported] = JSON.parse(JSON.stringify(await k.knowledge.library.exported(SHOP))) as [Record<string, unknown> & { passages: Record<string, unknown>[] }];
  assert.deepEqual(exported['scanned'], { pages: [1], notRead: [], figures: 1, open: 0 });
  const other = kit({}, { storage: new MemoryStore({ clock: k.clock }).storage });
  await other.knowledge.library.restore(SHOP, exported, CHECKER);
  const { active } = await recordOf(other);
  assert.deepEqual([active?.scanned?.file, active?.scanned?.open], [null, 0]);
  const { scanned: _scanned, ...hidden } = exported;
  assert.throws(() => k.knowledge.library.checkExport(hidden), reasonIs('field'));
  assert.throws(() => k.knowledge.library.checkExport({ ...exported, passages: exported.passages.map(({ certainty: _certainty, ...rest }) => rest) }), reasonIs('field'));
  for (const wrong of [{ pages: [], notRead: [], figures: 0, open: 0 }, { pages: [1], notRead: [], figures: 1, open: 2 }, { pages: [0], notRead: [], figures: 1, open: 0 }]) assert.throws(() => k.knowledge.library.checkExport({ ...exported, scanned: wrong }), reasonIs('field'));
  assert.throws(() => k.knowledge.library.checkExport({ ...exported, scanned: { pages: [1], notRead: [], figures: 2, open: 1 } }), reasonIs('figures_open'));
  // Over the very version it came from the pictures stay.
  await k.knowledge.library.restore(SHOP, exported, CHECKER);
  assert.notEqual((await recordOf(k)).active?.scanned?.file, null);
});
