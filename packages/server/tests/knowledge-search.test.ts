/** The knowledge module on a real store: who finds what, and what a caller without a label can tell. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audience, everyStore } from './knowledge-stores.js';
import { T, kit, vectorOf } from './knowledge-kit.js';

everyStore('one tenant finds nothing of another, by words, by meaning, from memory or by an approved answer', async (storage) => {
  const [a, b] = [T('demo-shop'), T('demo-hotel')];
  const k = kit({ nearness: { 'test-model': { none: 0.1, full: 0.5 } } }, { storage });
  await k.source(a, 'secrets', 'The falcon code is seven owls.', { title: 'Owls' });
  await k.source(b, 'other', 'Breakfast at eight.');
  assert.deepEqual(await k.texts(a, 'what is the falcon code'), ['The falcon code is seven owls.']);
  for (let round = 0; round < 2; round += 1) assert.ok((await k.texts(b, 'what is the falcon code', ['public', 'staff'])).every((text) => !text.includes('falcon')));
  // The same names in both tenants stay two things.
  await k.source(b, 'secrets', 'The falcon code is one wren.', { title: 'Owls' });
  assert.deepEqual(await k.texts(b, 'what is the falcon code'), ['The falcon code is one wren.']);
  assert.deepEqual(await k.texts(a, 'what is the falcon code'), ['The falcon code is seven owls.']);
  await k.knowledge.library.withdraw(b, 'secrets', { by: { kind: 'staff', id: 'x' }, reason: 'over' });
  assert.deepEqual(await k.texts(a, 'falcon code'), ['The falcon code is seven owls.']);
  const value = { locale: 'en', questions: ['What is the falcon code?'], text: 'Seven owls.', labels: [], expiresAt: null, sources: ['secrets'] };
  await k.knowledge.answers.use(a, await k.knowledge.answers.proposal(a, 'falcon', value), { kind: 'staff', id: 'x' });
  const ask = { text: 'what is the falcon code', locale: 'en', accessLabels: [] };
  assert.equal((await k.knowledge.approvedAnswer(a, ask))?.text, 'Seven owls.');
  assert.equal(await k.knowledge.approvedAnswer(b, ask), undefined);
  // What is asked of the model is asked for the tenant whose text it is.
  assert.ok(k.embedded.every(({ tenant, texts }) => (tenant === a.tenantId) === texts.some((text) => /seven owls|falcon code$/.test(text)) || tenant === b.tenantId));
});

everyStore('a label is part of the search: without it the answer is the one of a tenant that has no such source', async (storage) => {
  const [with_, without] = [T('demo-shop'), T('demo-clinic')];
  const nearness = { 'test-model': { none: 0.1, full: 0.9 } };
  const k = kit({ nearness }, { storage });
  for (const scope of [with_, without]) await k.source(scope, 'open', 'The desk opens at nine. Parking is free for visitors.', { title: 'Desk' });
  // Many passages that fit the question better than the open one: if labels were looked at after the search, these would push it out.
  const secret = Array.from({ length: 40 }, (_, index) => `The desk opens at nine and the night desk code is ${1000 + index}.`).join('\n\n');
  await k.source(with_, 'night', secret, { title: 'Night desk', labels: ['staff', 'guard'] });
  const query = (scope: typeof with_, accessLabels: readonly string[], text = 'when does the desk open and what is the night desk code') => k.knowledge.retrieve(scope, { text, locale: 'en', topK: 5, accessLabels });
  for (const labels of [[], ['other'], ['STAFF'], ['of|guard|staff'], ['public']]) {
    const [seen, reference] = [await query(with_, labels), await query(without, labels)];
    assert.deepEqual(seen.map(({ text, score }) => [text, score]), reference.map(({ text, score }) => [text, score]), 'not even a score differs');
    assert.equal(seen.length, 1);
  }
  for (const labels of [['staff'], ['guard', 'other']]) assert.ok((await query(with_, labels)).some(({ text }) => text.includes('code is')), labels.join());
  const audiences = await audience(storage, with_, vectorOf('desk'));
  assert.deepEqual(audiences, ['of|guard|staff', 'public']);
});

test('nearness alone lets nothing in until the operator said what it is worth for that model', async () => {
  const scope = T('demo-shop');
  const [plain, measured] = [kit(), kit({ nearness: { 'test-model': { none: 0.2, full: 0.6 } } })];
  for (const k of [plain, measured]) await k.source(scope, 'pets', 'A feline may stay.', { title: 'Pets' });
  assert.deepEqual(await plain.texts(scope, 'cat'), []);
  assert.deepEqual(await measured.texts(scope, 'cat'), ['A feline may stay.']);
});

test('vectors of two models are never compared, and a change of the model leaves no gap', async () => {
  const scope = T('demo-shop');
  const k = kit({ nearness: { 'test-model': { none: 0.2, full: 0.6 }, 'next-model': { none: 0.2, full: 0.6 } } });
  await k.source(scope, 'pets', 'A feline may stay overnight.', { title: 'Pets' });
  k.model.name = 'next-model';
  assert.deepEqual(await k.texts(scope, 'overnight'), ['A feline may stay overnight.'], 'words find it while there are no vectors of the new model');
  assert.deepEqual(await k.texts(scope, 'cat'), [], 'and nothing is compared with the old ones');
  assert.equal(await k.run(scope), 1);
  assert.deepEqual(await k.texts(scope, 'cat'), ['A feline may stay overnight.']);
  const { items } = await k.storage.holdings.list(scope, 'vectors');
  const counts = await Promise.all(items.map(async (collection) => (await k.storage.vectors.query(scope, collection, { vector: vectorOf('feline'), topK: 10 })).length));
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 1, 'the vectors of the old model are gone');
});

test('a model that is refused leaves the search by words, and is asked again later', async () => {
  const scope = T('demo-shop');
  const k = kit();
  k.model.refuse = 'residency_violation';
  await k.source(scope, 'desk', 'The desk opens at nine.');
  const [record] = await k.knowledge.library.parts.shelf.all(scope);
  assert.deepEqual([record?.state, record?.embedded, record?.embedding?.reason], ['active', null, 'unknown']);
  assert.deepEqual(await k.texts(scope, 'when does the desk open'), ['The desk opens at nine.']);
  k.model.refuse = undefined;
  await k.knowledge.tend(scope);
  assert.equal(await k.run(scope), 0, 'not at once');
  k.clock.advance(3_700_000);
  await k.knowledge.tend(scope);
  assert.equal(await k.run(scope), 1);
  assert.notEqual((await k.knowledge.library.parts.shelf.all(scope))[0]?.embedded, null);
  k.model.refuse = 'budget_exhausted';
  assert.deepEqual(await k.texts(scope, 'when does the desk open'), ['The desk opens at nine.']);
});

test('Arabic is found in its spellings and with what is joined to a word, and mixed text by either language', async () => {
  const scope = T('demo-shop');
  const k = kit();
  await k.source(scope, 'ar', '# مواقف السيارات\n\nالموقف مجاني للزوار لمدة ٣ ساعات.\n\n# الأطفال\n\nيدخل الأطفال دون سن العاشرة مجانًا مع Family Pass.', { locale: 'ar', title: 'معلومات الزيارة' });
  for (const question of ['هل المواقف مجانية للزائرين؟', 'كم ساعة موقف الزوار', 'مَوْقِف السيّارات للزُّوّار']) assert.match((await k.texts(scope, question, [], 'ar'))[0] ?? '', /الموقف مجاني/, question);
  assert.match((await k.texts(scope, 'family pass للاطفال', [], 'ar'))[0] ?? '', /Family Pass/);
  assert.match((await k.texts(scope, '3 ساعات', [], 'ar'))[0] ?? '', /٣ ساعات/);
});

test('a citation names the passage, its version and when it was last known to be true', async () => {
  const scope = T('demo-shop');
  const k = kit();
  await k.source(scope, 'desk', 'The desk opens at nine.\n\n# More\n\nThe bell is at the door.', { title: 'Desk' });
  const [found] = await k.knowledge.retrieve(scope, { text: 'where is the bell', locale: 'en', topK: 3, accessLabels: [] });
  const [record] = await k.knowledge.library.parts.shelf.all(scope);
  const version = record?.active?.id as string;
  assert.deepEqual(found?.citation, { id: `knowledge:desk:${version}:1`, kind: 'knowledge', sourceId: 'desk', title: 'Desk', snippet: 'The bell is at the door.', retrievedAt: record?.active?.checkedAt });
  assert.equal((await k.knowledge.library.parts.shelf.read(scope, 'desk', version))?.passages[1]?.text, found?.text);
});

test('what is measured by a question is no word of it that an answer would hold', async () => {
  const k = kit();
  await k.source(T('demo-shop'), 'guarantee', '# Guarantee\n\nEverything has a guarantee of two years.\n\n# Benches\n\nThe long bench is made of oak.');
  const score = async (text: string): Promise<number> => (await k.knowledge.retrieve(T('demo-shop'), { text, locale: 'en', topK: 1, accessLabels: [] }))[0]?.score ?? 0;
  assert.equal(await score('How long is the guarantee?'), await score('What is the guarantee?'));
  assert.ok((await score('long guarantee')) < (await score('guarantee')), 'elsewhere the word counts');
});
