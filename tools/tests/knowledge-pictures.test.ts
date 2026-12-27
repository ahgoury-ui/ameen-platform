/** Pictures and scanned pages from the console's API to a customer's answer, on a running server. Who reads them is a stand-in here; the program that does has tests of its own. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import type { ServerOptions } from '@ameen/server';
import { plainRows, makePng } from '../../packages/knowledge/tests/make-pictures.js';
import { LANGUAGES } from '../../apps/console/src/App.js';
import { READ_REFUSALS } from '../../packages/knowledge/src/reading/refused.js';
import { fakePictures } from '../../packages/server/tests/picture-kit.js';
import { adminWorld } from './admin-helpers.js';

const SHOP = 'demo-shop';
const PICTURE = makePng({ width: 64, height: 64, rows: plainRows(64, 64, () => 255) });
const DATA = PICTURE.toString('base64');

async function shop(t: TestContext, server: Partial<ServerOptions>, settings: JsonObject = {}) {
  const world = await adminWorld(t, { tenants: [SHOP], settings, server });
  const ok = async (who: string, path: string, body?: JsonObject): Promise<any> => world.ok(SHOP, who, path, body ? { body } : {});
  return {
    world, ok,
    refused: async (who: string, path: string, body?: JsonObject) => (({ status, text }) => [status, text] as const)(await world.ask(SHOP, who, path, body ? { body } : {})),
    async read(source: string, until: (source: any) => boolean = ({ waits }) => waits): Promise<any> {
      for (let tries = 0; ; tries += 1) {
        const { source: found } = await ok('demo-auditor', `/knowledge/sources/${source}`);
        if (until(found)) return found;
        assert.ok(tries < 400, JSON.stringify(found));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
  };
}

test('a picture is read, compared, approved and answered from, and nobody gets a figure into an answer that no person compared', { timeout: 120_000 }, async (t) => {
  const pictures = fakePictures({ 1: ['Gift wrapping costs [30] riyals', 'Engraving costs [15] riyals', 'Express wrapping costs # riyals'] });
  const { world, ok, read, refused } = await shop(t, { pictures });
  await ok('demo-business', '/knowledge/sources', { source: 'fees', title: 'Fees', name: 'fees.png', data: DATA });
  const waiting = await read('fees');
  assert.deepEqual([waiting.state, waiting.figuresOpen], ['waits_for_approval', 2]);
  const { items, scanned, version } = await ok('demo-risk', '/knowledge/sources/fees/text');
  assert.deepEqual(items.map(({ text, certainty }: any) => [text, certainty]), [['Gift wrapping costs 30 riyals\nEngraving costs 15 riyals\nExpress wrapping costs […] riyals', 97]]);
  assert.deepEqual([scanned.figures, scanned.open, scanned.marks.figures.map(({ text, confirmed }: any) => [text, confirmed]), scanned.marks.gaps.length], [2, 2, [['30', false], ['15', false]], 1]);

  // Not to be asked for while a figure is open.
  const asks = (): Promise<readonly [number, string]> => refused('demo-business', '/knowledge/sources/fees/changes', { reason: 'the new fees' });
  assert.match((await asks()).join(' '), /^409 .*nobody compared/);
  const page = await ok('demo-risk', '/knowledge/sources/fees/page?page=1');
  assert.deepEqual([page.version, page.type, Buffer.from(page.picture, 'base64').subarray(1, 4).toString()], [version, 'image/png', 'PNG']);
  assert.equal((await refused('demo-risk', '/knowledge/sources/fees/page?page=2'))[0], 404);
  assert.equal((await ok('demo-risk', '/knowledge/sources/fees/original')).data, DATA);

  const [thirty, fifteen] = scanned.marks.figures;
  const says = (body: JsonObject): JsonObject => ({ version, ...body });
  for (const bad of [{ right: { [thirty.id]: '80' } }, { right: { [thirty.id]: 30 } }, {}]) assert.equal((await refused('demo-business', '/knowledge/sources/fees/figures', says(bad)))[0], 400, JSON.stringify(bad));
  assert.equal((await refused('demo-business', '/knowledge/sources/fees/figures', { version: 'another', right: { [thirty.id]: '30' } }))[0], 409);
  assert.equal((await ok('demo-business', '/knowledge/sources/fees/figures', says({ right: { [thirty.id]: '30' } }))).source.figuresOpen, 1);
  assert.match((await asks()).join(' '), /^409 .*nobody compared/, 'one is still open');
  const { source: after } = await ok('demo-business', '/knowledge/sources/fees/figures', says({ wrong: { [fifteen.id]: '15' } }));
  assert.deepEqual([after.figuresOpen, after.waiting.id === version], [0, false]);

  const { change } = await ok('demo-business', '/knowledge/sources/fees/changes', { reason: 'the new fees' });
  const { content } = await ok('demo-risk', `/changes/${change.id}`);
  assert.deepEqual([content.wanted.readFromPictures.pages, content.wanted.readFromPictures.figures, content.wanted.readFromPictures.figuresNotCompared], [[1], 1, 0]);
  assert.match(content.wanted.readFromPictures.warning, /missing altogether.*stamp.*edge of the paper/);
  assert.deepEqual(content.wanted.text, ['[read from a picture, 97 %] Gift wrapping costs 30 riyals\nEngraving costs […] riyals\nExpress wrapping costs […] riyals']);
  await world.decide(SHOP, 'demo-business', 'demo-risk', change.id);

  const token = world.signIn.token(SHOP, 'cust-1', {});
  const answer = await world.say(SHOP, await world.session(SHOP, token), 'What does gift wrapping cost?', { token });
  assert.match(answer.text, /costs 30 riyals/);
  assert.equal(answer.json.citations[0].pictureCertainty, 97);
  assert.equal((await ok('demo-auditor', '/knowledge/search', { text: 'What does gift wrapping cost?' })).items[0].certainty, 97);
});

test('after it was asked for, the same picture is given again: its figures are open again, and it is not used', { timeout: 120_000 }, async (t) => {
  const { world, ok, read } = await shop(t, { pictures: fakePictures({ 1: ['Gift wrapping costs [30] riyals'] }) });
  const file = { source: 'fees', title: 'Fees', name: 'fees.png', data: DATA };
  await ok('demo-business', '/knowledge/sources', file);
  const { waiting: { id } } = await read('fees');
  const { scanned } = await ok('demo-risk', '/knowledge/sources/fees/text');
  await ok('demo-business', '/knowledge/sources/fees/figures', { version: id, right: { [scanned.marks.figures[0].id]: '30' } });
  const { change } = await ok('demo-business', '/knowledge/sources/fees/changes', { reason: 'the new fees' });
  await ok('demo-business', '/knowledge/sources', { ...file, replace: true });
  const again = await read('fees');
  assert.deepEqual([again.waiting.id, again.figuresOpen], [id, 1]);
  await assert.rejects(world.decide(SHOP, 'demo-business', 'demo-risk', change.id), /nobody compared/);
  assert.equal((await read('fees')).inUse, false);
});

test('a bundle brings what was read from pictures with its certainty, and no picture', { timeout: 120_000 }, async (t) => {
  const { world, ok, read } = await shop(t, { pictures: fakePictures({ 1: ['Gift wrapping costs [30] riyals'] }) });
  await ok('demo-business', '/knowledge/sources', { source: 'fees', title: 'Fees', name: 'fees.png', data: DATA });
  const { waiting: { id } } = await read('fees');
  const { scanned } = await ok('demo-risk', '/knowledge/sources/fees/text');
  await ok('demo-business', '/knowledge/sources/fees/figures', { version: id, right: { [scanned.marks.figures[0].id]: '30' } });
  await world.twoPeople(SHOP, 'demo-business', 'demo-risk', '/knowledge/sources/fees/changes', {});
  const { bundle } = await ok('demo-admin', '/bundle/export', {});
  const [source] = bundle.content.knowledge.sources;
  assert.deepEqual(source.scanned, { pages: [1], notRead: [], figures: 1, open: 0 });
  assert.equal(JSON.stringify(bundle).includes(DATA), false);
});

test('where pictures are switched on and their files are missing, they are not read and the staff see why', { timeout: 120_000 }, async (t) => {
  const models = mkdtempSync(join(tmpdir(), 'no-models-'));
  t.after(() => rmSync(models, { recursive: true, force: true }));
  const { world, ok, read, refused } = await shop(t, {}, { knowledge: { pictures: { languages: ['en'], models } } });
  await ok('demo-business', '/knowledge/sources', { source: 'fees', title: 'Fees', name: 'fees.png', data: DATA });
  assert.equal((await read('fees', ({ lastTry }) => lastTry !== null)).problem, 'models_missing');
  assert.equal((await world.ledger(SHOP, 'knowledge.pictures.refused')).length, 1);
  assert.equal((await refused('demo-business', '/knowledge/sources/fees/changes', { reason: 'the new fees' }))[0] >= 400, true);
});

test('why a document or a picture was not read is said by the console in both languages', () => {
  for (const { texts } of Object.values(LANGUAGES)) assert.deepEqual(Object.keys(READ_REFUSALS).filter((reason) => !Object.hasOwn(texts, `v.${reason}`)), []);
});
