/** Approved answers: given to the question they were approved for, and to no other. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECKER, MAKER, T, kit, reasonIs, type Kit } from './knowledge-kit.js';

const SHOP = T('demo-shop');
interface Given { locale?: string; questions?: string[]; text?: string; labels?: string[]; expiresAt?: string | null; sources?: string[] }
const approve = async (k: Kit, id: string, { locale = 'en', questions = ['Can I return the blue jacket within 14 days?'], text = 'Yes.', labels = [], expiresAt = null, sources = [] }: Given = {}): Promise<void> =>
  k.knowledge.answers.use(SHOP, await k.knowledge.answers.proposal(SHOP, id, { locale, questions, text, labels, expiresAt, sources }), CHECKER);
const ask = async (k: Kit, text: string, locale = 'en', accessLabels: string[] = []): Promise<string | undefined> => (await k.knowledge.approvedAnswer(SHOP, { text, locale, accessLabels }))?.text;

test('spelling, punctuation and politeness do not matter; every other word does', async () => {
  const k = kit();
  await approve(k, 'return');
  for (const same of ['can i return the blue jacket within 14 days', 'Hi, can I return the blue jacket within 14 days please??', 'CAN I RETURN THE BLUE JACKET WITHIN ١٤ DAYS']) assert.equal(await ask(k, same), 'Yes.', same);
  for (const other of [
    'Can I not return the blue jacket within 14 days?', "Can't I return the blue jacket within 14 days?", 'Can I return the red jacket within 14 days?', 'Can I return the blue jacket within 15 days?', 'Can I return the blue jacket within 1.4 days?', 'Can I return the blue jacket within 14 hours?',
    'Can I return the blue jacket after 14 days?', 'Can I return the blue jacket', 'Can I return the blue jacket within 14 days without a receipt?', 'Can you return the blue jacket within 14 days?', 'Could I return the blue jackets within 14 days?', 'Can I return the blue jacket within -14 days?', 'Can I return the blue jacket within 14% days?', 'Can I return the blue jacket within $14 days?', '', 'please',
  ]) assert.equal(await ask(k, other), undefined, other);
  assert.equal(await ask(k, 'Can I return the blue jacket within 14 days?', 'ar'), undefined, 'the language is exact');
  assert.equal(await ask(k, 'Can I return the blue jacket within 14 days?', 'en-GB'), 'Yes.');
});

test('a sign between two figures is a word of the question', async () => {
  const k = kit();
  await approve(k, 'under', { questions: ['Is an order < 100 free to send?'], text: 'No.' });
  assert.equal(await ask(k, 'is an order < 100 free to send'), 'No.');
  for (const other of ['Is an order > 100 free to send?', 'Is an order 100 free to send?', 'Is an order = 100 free to send?', 'Is an order ≤ 100 free to send?']) assert.equal(await ask(k, other), undefined, other);
});

test('Arabic questions meet in their spellings, and not with another meaning', async () => {
  const k = kit();
  await approve(k, 'ar', { locale: 'ar', questions: ['هل يمكنني إرجاع السترة خلال ١٤ يومًا؟'], text: 'نعم.' });
  for (const same of ['هل يمكنني ارجاع السترة خلال 14 يوما', 'مرحبا، هل يمكنني إرجاع السترة خلال ١٤ يومًا من فضلك؟']) assert.equal(await ask(k, same, 'ar'), 'نعم.', same);
  for (const other of ['هل لا يمكنني إرجاع السترة خلال ١٤ يومًا؟', 'هل يمكنني إرجاع السترة خلال ٤١ يومًا؟', 'هل يمكنني إرجاع الحذاء خلال ١٤ يومًا؟', 'هل يمكنك إرجاع السترة خلال ١٤ يومًا؟']) assert.equal(await ask(k, other, 'ar'), undefined, other);
});

test('labels, expiry and sources of an answer', async () => {
  const k = kit();
  await k.source(SHOP, 'staff-notes', 'Jackets are kept for 30 days.', { labels: ['staff', 'partner'] });
  const question = 'How long are jackets kept?';
  await assert.rejects(approve(k, 'kept', { questions: [question], sources: ['staff-notes'] }), reasonIs('source_labels'), 'an answer for everybody from a source for some');
  await assert.rejects(approve(k, 'kept', { questions: [question], sources: ['staff-notes'], labels: ['staff', 'other'] }), reasonIs('source_labels'));
  await assert.rejects(approve(k, 'kept', { questions: [question], sources: ['nothing'] }), reasonIs('source_not_in_use'));
  await approve(k, 'kept', { questions: [question], text: '30 days.', sources: ['staff-notes'], labels: ['staff'], expiresAt: '2027-01-12' });
  assert.deepEqual([await ask(k, question), await ask(k, question, 'en', ['partner']), await ask(k, question, 'en', ['staff'])], [undefined, undefined, '30 days.']);
  await approve(k, 'kept-public', { questions: [question], text: 'Ask us.' });
  assert.deepEqual([await ask(k, question), await ask(k, question, 'en', ['staff'])], ['Ask us.', '30 days.'], 'the one that is meant for the caller goes first');
  await assert.rejects(approve(k, 'again', { questions: [`${question} please`] }), reasonIs('question_taken'));
  k.clock.advance(2 * 86_400_000);
  assert.deepEqual([await ask(k, question, 'en', ['staff'])], ['Ask us.']);
  await assert.rejects(approve(k, 'late', { questions: ['x y'], expiresAt: '2027-01-01' }), reasonIs('expired'));
});

test('an approval holds for the state it was given for', async () => {
  const k = kit();
  await k.source(SHOP, 'notes', 'Jackets are kept for 30 days.');
  const input = { locale: 'en', questions: ['How long?'], text: '30 days.', labels: [], expiresAt: null, sources: ['notes'] };
  const payload = await k.knowledge.answers.proposal(SHOP, 'kept', input);
  await k.source(SHOP, 'notes', 'Jackets are kept for 20 days.');
  await assert.rejects(k.knowledge.answers.use(SHOP, payload, CHECKER), reasonIs('source_not_in_use'));
  const [first, second] = [await k.knowledge.answers.proposal(SHOP, 'kept', input), await k.knowledge.answers.proposal(SHOP, 'kept', input)];
  await k.knowledge.answers.use(SHOP, first, CHECKER);
  await assert.rejects(k.knowledge.answers.use(SHOP, second, CHECKER), reasonIs('changed'));
  await k.knowledge.answers.withdraw(SHOP, 'kept', { by: MAKER, reason: 'over' });
  assert.equal(await ask(k, 'How long?'), undefined);
});

test('sources and answers go out in a bundle and come back the same', async () => {
  const [from, to] = [kit(), kit()];
  await from.source(SHOP, 'notes', '# Jackets\n\nJackets are kept for 30 days.', { labels: ['staff'], title: 'Notes' });
  await approve(from, 'kept', { questions: ['How long?'], text: '30 days.', labels: ['staff'], sources: ['notes'] });
  const out = JSON.parse(JSON.stringify([await from.knowledge.library.exported(SHOP), await from.knowledge.answers.exported(SHOP)])) as [unknown[], unknown[]];
  for (const item of out[0]) await to.knowledge.library.restore(SHOP, item, CHECKER);
  for (const item of out[1]) await to.knowledge.answers.restore(SHOP, item, CHECKER);
  await to.run(SHOP);
  assert.equal(await ask(to, 'How long?', 'en', ['staff']), '30 days.');
  assert.deepEqual([await ask(to, 'How long?'), await to.texts(SHOP, 'jackets kept')], [undefined, []]);
  assert.deepEqual([await to.knowledge.library.exported(SHOP), await to.knowledge.answers.exported(SHOP)], out);
  const [source] = out[0] as [Record<string, unknown>];
  const placed = { ...source, format: 'xlsx', pictures: 2, passages: [{ heading: '', text: 'x', place: { kind: 'sheet', number: 2, name: 'Fees' } }, { heading: '', text: 'y', more: true, place: { kind: 'page', number: 3, to: 4 } }] };
  assert.deepEqual(to.knowledge.library.checkExport(placed), placed);
  for (const bad of [{ ...source, more: 1 }, { ...source, id: '../x' }, { ...source, passages: [] }, { ...source, passages: [{ heading: '', text: 'x'.repeat(601) }] }, { ...source, passages: [{ heading: '', text: 'a\u202eb' }] }, { ...source, format: 'doc' }, { ...source, pictures: -1 }, ...[{ kind: 'page', number: 0 }, { kind: 'page', number: 2, to: 2 }, { kind: 'slide', number: 1, to: 2 }, { kind: 'sheet', number: 1, name: 'a\u202eb' }, { kind: 'chapter', number: 1 }, { kind: 'page', number: 1, more: 1 }].map((place) => ({ ...source, passages: [{ heading: '', text: 'x', place }] }))]) assert.throws(() => to.knowledge.library.checkExport(bad));
});

test('approved answers are compared with a question by keys that are made once, and never with what the caller may not see', async () => {
  const k = kit({ limits: { maxAnswers: 500, maxAnswerCharacters: 400_000 } });
  const { answers } = k.knowledge;
  const at = new Date(k.clock.now()).toISOString();
  const questions = (n: number): string[] => Array.from({ length: 10 }, (_, m) => `Where is room ${n} on floor ${m}, seen from the main door?`);
  for (let n = 0; n < 400; n += 1) await k.storage.documents.put(SHOP, 'knowledge.answers', `a${n}`, { id: `a${n}`, locale: 'en', questions: questions(n), text: 'Behind the stairs.', labels: n < 200 ? ['staff'] : [], expiresAt: null, sources: [], approvedAt: at });
  const ask = (text: string) => k.knowledge.approvedAnswer(SHOP, { text, locale: 'en', accessLabels: [] });
  assert.equal((await ask('where is room 399 on floor 9 seen from the main door'))?.id, 'a399');
  const once = answers.read;
  assert.ok(once <= 200 * 10 * 70, `${once}: labelled ones are not even read`);
  for (let n = 0; n < 20; n += 1) await ask(`something else ${n}`);
  assert.equal(answers.read, once);
});
