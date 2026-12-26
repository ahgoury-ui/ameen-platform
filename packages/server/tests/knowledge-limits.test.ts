/** Models that may not be called, quotas, and what a bundle carries of the knowledge of a tenant. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECKER, MAKER, T, fileTerms, kit, reasonIs, type Kit } from './knowledge-kit.js';

const SHOP = T('demo-shop');
const HOUR = 3_600_000;
const ask = (k: Kit): Promise<string[]> => k.texts(SHOP, 'what does a copy cost');
const recordOf = async (k: Kit, id = 'fees') => (await k.knowledge.library.parts.shelf.need(SHOP, id)).record;

test('no document and no question goes to a model where none may be called; words still find, and vectors are made when it may again', async () => {
  let may = false;
  const k = kit({ mayCallModel: async () => may });
  await k.source(SHOP, 'fees', 'A copy costs five.');
  await k.knowledge.tend(SHOP);
  assert.equal(await k.run(SHOP), 0, 'nor is work laid down that nobody may do');
  assert.deepEqual([await ask(k), k.embedded.length], [['A copy costs five.'], 0]);
  may = true;
  await k.knowledge.tend(SHOP);
  await k.run(SHOP);
  assert.deepEqual([k.embedded.length, (await recordOf(k)).embedded?.model], [1, 'test-model']);
  may = false;
  assert.deepEqual([await ask(k), k.embedded.length], [['A copy costs five.'], 1]);
  may = true;
  await k.knowledge.retrieve(SHOP, { text: 'a copy', locale: 'en', topK: 1, accessLabels: [], wordsOnly: true });
  assert.equal(k.embedded.length, 1);
  await ask(k);
  assert.equal(k.embedded.length, 2);
});

test('the next version of a source counts beside the one in use; the same text again does not', async () => {
  const k = kit({ limits: { maxTenantCharacters: 100 } });
  const next = (content: string) => k.knowledge.library.add(SHOP, { id: 'fees', terms: fileTerms(), content, replace: true, by: MAKER });
  await k.source(SHOP, 'fees', 'x '.repeat(20));
  await assert.rejects(next('y '.repeat(20)), reasonIs('quota_characters'));
  await next('x '.repeat(20));
});

test('what a bundle carries: hidden parts, and answers that have run out in the place of the ones that are there', async () => {
  const [from, to] = [kit(), kit()];
  await from.knowledge.library.add(SHOP, { id: 'page', terms: fileTerms({ name: 'a.html' }), content: '<p>A copy costs five.</p><p hidden>x</p>', replace: false, by: MAKER });
  await from.knowledge.library.use(SHOP, await from.knowledge.library.proposal(SHOP, 'page'), CHECKER);
  const answer = (text: string, expiresAt: string | null) => ({ locale: 'en', questions: ['Copies?'], text, labels: [], expiresAt, sources: ['page'] });
  await from.knowledge.answers.use(SHOP, await from.knowledge.answers.proposal(SHOP, 'copy', answer('Five.', '2027-01-11')), CHECKER);
  from.clock.advance(48 * HOUR);
  to.clock.advance(48 * HOUR);
  const out = async (k: Kit) => JSON.parse(JSON.stringify([await k.knowledge.library.exported(SHOP), await k.knowledge.answers.exported(SHOP)])) as [unknown[], unknown[]];
  const bundle = await out(from);
  assert.deepEqual([bundle[0].length, bundle[1].length], [1, 1]);
  await to.knowledge.library.restore(SHOP, bundle[0][0], CHECKER);
  await to.knowledge.answers.use(SHOP, await to.knowledge.answers.proposal(SHOP, 'copy', answer('Six.', null)), CHECKER);
  const given = async () => (await to.knowledge.approvedAnswer(SHOP, { text: 'Copies?', locale: 'en', accessLabels: [] }))?.text;
  assert.equal(await given(), 'Six.');
  await to.knowledge.answers.restore(SHOP, bundle[1][0], CHECKER);
  assert.equal(await given(), undefined, 'the bundle holds no answer that is given now');
  assert.deepEqual(await out(to), bundle);
  assert.equal((await recordOf(to, 'page')).active?.hiddenParts, 1);
});

test('more than a thousand approved answers are all found', async () => {
  const k = kit({ limits: { maxAnswers: 2000 } });
  const approvedAt = new Date(0).toISOString();
  for (let n = 0; n < 1200; n += 1) await k.storage.documents.put(SHOP, 'knowledge.answers', `a-${n}`, { id: `a-${n}`, locale: 'en', questions: [`Question ${n}?`], text: `Answer ${n}.`, labels: [], expiresAt: null, sources: [], approvedAt });
  for (const n of [0, 999, 1199]) assert.equal((await k.knowledge.approvedAnswer(SHOP, { text: `question ${n}`, locale: 'en', accessLabels: [] }))?.text, `Answer ${n}.`);
});
