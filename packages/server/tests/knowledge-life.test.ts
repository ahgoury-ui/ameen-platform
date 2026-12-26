/** A source over time: what is used when, on every node, and what is left when something fails. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, canonicalJson } from '@ameen/kernel';
import { KNOWLEDGE_QUEUE, createKnowledge, createTextReader, readerBusy } from '@ameen/knowledge';
import { MemoryStore } from '@ameen/store';
import { kit, T, CHECKER, MAKER, fileTerms, reasonIs, urlTerms, type Kit } from './knowledge-kit.js';
import { everyStore } from './knowledge-stores.js';

const SHOP = T('demo-shop');
const URL_ = 'https://help.demo-shop.example/fees';
const page = (text: string): { body: string } => ({ body: `<html><title>Fees</title><body><h1>Fees</h1><p>${text}</p></body></html>` });
const use = async (k: Kit, id: string): Promise<void> => k.knowledge.library.use(SHOP, await k.knowledge.library.proposal(SHOP, id), CHECKER);
const recordOf = async (k: Kit, id: string) => (await k.knowledge.library.parts.shelf.need(SHOP, id)).record;
const HOUR = 3_600_000;

everyStore('nothing is used before a second person approved exactly what is used', async (storage) => {
  const k = kit({}, { storage });
  const { library } = k.knowledge;
  await library.add(SHOP, { id: 'fees', terms: fileTerms(), content: 'A copy costs five.', replace: false, by: MAKER });
  assert.deepEqual(await k.texts(SHOP, 'what does a copy cost'), []);
  const approved = await library.proposal(SHOP, 'fees');
  await library.add(SHOP, { id: 'fees', terms: fileTerms(), content: 'A copy costs fifty.', replace: true, by: MAKER });
  await assert.rejects(library.use(SHOP, approved, CHECKER), reasonIs('changed'));
  await use(k, 'fees');
  await assert.rejects(library.use(SHOP, approved, CHECKER), reasonIs('changed'));
  // Terms are part of what is approved: nobody can widen them on the way.
  await library.add(SHOP, { id: 'fees', terms: fileTerms({ labels: ['staff'] }), content: 'A copy costs six.', replace: true, by: MAKER });
  const labelled = await library.proposal(SHOP, 'fees');
  await assert.rejects(library.use(SHOP, { ...labelled, terms: { ...labelled.terms, labels: [] } }, CHECKER), reasonIs('changed'));
  assert.deepEqual(await k.texts(SHOP, 'what does a copy cost'), ['A copy costs fifty.'], 'the version in use stays until then');
});

everyStore('a source that is replaced, withdrawn or run out is out of the answers at once, on another node too', async (storage) => {
  const [one, other] = [kit({}, { storage }), kit({}, { storage })];
  const ask = (k: Kit) => k.texts(SHOP, 'what does a copy cost');
  await one.source(SHOP, 'fees', 'A copy costs five.');
  assert.deepEqual([await ask(one), await ask(other)], [['A copy costs five.'], ['A copy costs five.']]);
  const answers = { locale: 'en', questions: ['What does a copy cost?'], text: 'Five.', labels: [], expiresAt: null, sources: ['fees'] };
  await one.knowledge.answers.use(SHOP, await one.knowledge.answers.proposal(SHOP, 'copy', answers), CHECKER);
  const approved = async (k: Kit) => (await k.knowledge.approvedAnswer(SHOP, { text: 'what does a copy cost', locale: 'en', accessLabels: [] }))?.text;
  assert.deepEqual([await approved(one), await approved(other)], ['Five.', 'Five.']);
  await one.source(SHOP, 'fees', 'A copy costs six.', { expiresAt: '2027-01-11' });
  assert.deepEqual([await ask(one), await ask(other)], [['A copy costs six.'], ['A copy costs six.']]);
  assert.deepEqual([await approved(one), await approved(other)], [undefined, undefined], 'an answer written from the version before is not given');
  assert.deepEqual([...(await other.knowledge.answers.states(SHOP))], [['copy', 'source_gone']]);
  other.clock.advance(24 * HOUR);
  assert.deepEqual(await ask(other), [], 'run out');
  await one.knowledge.library.withdraw(SHOP, 'fees', { by: MAKER, reason: 'wrong' });
  assert.deepEqual(await ask(one), []);
  // Nothing of it is left in the store, apart from the record that it was withdrawn.
  assert.deepEqual((await storage.blobs.list(SHOP, { prefix: 'knowledge/' })).items, []);
  for (const collection of (await storage.holdings.list(SHOP, 'vectors')).items) assert.deepEqual(await storage.vectors.query(SHOP, collection, { vector: new Array(64).fill(1), topK: 10 }), []);
  assert.ok(!canonicalJson((await storage.documents.query(SHOP, 'knowledge.sources')).items as never).includes('costs'));
});

test('an address is read by the worker, and its text waits for a person', async () => {
  const k = kit();
  k.pages.set(URL_, page('A copy costs five.'));
  await k.knowledge.library.add(SHOP, { id: 'fees', terms: urlTerms(URL_), replace: false, by: MAKER });
  assert.deepEqual(k.asked, [], 'not while somebody waits');
  await k.run(SHOP);
  assert.deepEqual([k.asked, await k.texts(SHOP, 'copy cost')], [[URL_], []]);
  await use(k, 'fees');
  const [found] = await k.knowledge.retrieve(SHOP, { text: 'copy cost', locale: 'en', topK: 1, accessLabels: [] });
  assert.deepEqual([found?.text, found?.citation.uri, found?.citation.retrievedAt], ['A copy costs five.', URL_, '2027-01-10T08:00:00.000Z']);
});

test('an address that got no turn to be read, or met a server that stops, did nothing wrong: the job is tried again', async () => {
  // Who has no turn waits twice for one with the same page.
  for (const [refused, times] of [[readerBusy(), 2], [new PlatformError(ErrorCodes.UNAVAILABLE, 'stopping', { details: { reason: 'stopping' } }), 1]] as const) {
    const [text, turns] = [createTextReader(), Array.from({ length: times }, () => refused)];
    const k = kit({ reader: { read: async (scope, request) => {
      const none = turns.pop();
      if (none) throw none;
      return text.read(scope, request);
    } } });
    k.pages.set(URL_, page('A copy costs five.'));
    await k.knowledge.library.add(SHOP, { id: 'fees', terms: urlTerms(URL_), replace: false, by: MAKER });
    await assert.rejects(k.run(SHOP), (error) => error === refused);
    const { attempt, wanted } = await recordOf(k, 'fees');
    assert.deepEqual([attempt, wanted !== null, k.entries.some(({ entry }) => entry.type === 'knowledge.source.fetch_failed')], [null, true, false]);
    k.clock.advance(HOUR);
    assert.equal(await k.run(SHOP), 1, 'the job is still there');
    assert.ok((await recordOf(k, 'fees')).waiting);
    assert.deepEqual(k.asked, [URL_, URL_]);
  }
});

test('a page is not fetched while its text could not be read, and not once more because it had to wait', async () => {
  const text = createTextReader();
  let [room, busy] = [false, 1];
  const k = kit({ reader: { hasRoom: () => room, read: async (scope, request) => {
    if (busy > 0) throw ((busy -= 1), readerBusy());
    return text.read(scope, request);
  } } });
  k.pages.set(URL_, page('A copy costs five.'));
  await k.knowledge.library.add(SHOP, { id: 'fees', terms: urlTerms(URL_), replace: false, by: MAKER });
  await assert.rejects(k.run(SHOP), reasonIs('reader_busy'));
  assert.deepEqual([k.asked, (await recordOf(k, 'fees')).attempt], [[], null], 'nobody was asked, and nothing is said of the source');
  room = true;
  k.clock.advance(HOUR);
  await k.run(SHOP);
  assert.deepEqual([k.asked, busy, (await recordOf(k, 'fees')).waiting !== null], [[URL_], 0, true]);
});

test('a refresh: unchanged text is fresh again, changed text waits, and a failure leaves the last good text with its age', async () => {
  const k = kit();
  k.pages.set(URL_, page('A copy costs five.'));
  await k.knowledge.library.add(SHOP, { id: 'fees', terms: urlTerms(URL_, { refreshHours: 24 }), replace: false, by: MAKER });
  await k.run(SHOP);
  await use(k, 'fees');
  await k.run(SHOP);
  const round = async (hours: number): Promise<number> => (k.clock.advance(hours * HOUR), await k.knowledge.tend(SHOP), k.run(SHOP));
  assert.equal(await round(23), 0, 'not due');
  assert.equal(await round(1), 1);
  assert.deepEqual([(await recordOf(k, 'fees')).active?.checkedAt, (await recordOf(k, 'fees')).attempt?.outcome], ['2027-01-11T08:00:00.000Z', 'unchanged']);
  for (const [answer, reason] of [[new Error('cut off'), 'unknown'], [{ status: 500, body: '' }, 'http_status'], [{ status: 302, body: '' }, 'http_status'], [{ type: 'application/pdf', body: '%PDF' }, 'type_refused'], [{ body: '<nav>only a menu</nav>' }, 'no_text']] as const) {
    k.pages.set(URL_, answer);
    assert.equal(await round(24), 1);
    const { attempt, active } = await recordOf(k, 'fees');
    assert.deepEqual([attempt?.outcome, attempt?.reason, active?.checkedAt], ['failed', reason, '2027-01-11T08:00:00.000Z']);
    assert.deepEqual(await k.texts(SHOP, 'copy cost'), ['A copy costs five.']);
  }
  assert.equal(await round(0.5), 0, 'a failure is not tried again at once');
  k.pages.set(URL_, page('A copy costs six.'));
  assert.equal(await round(0.5), 1);
  assert.deepEqual(await k.texts(SHOP, 'copy cost'), ['A copy costs five.'], 'changed text is not used by itself');
  assert.equal((await recordOf(k, 'fees')).waiting?.passages, 1);
  await use(k, 'fees');
  assert.deepEqual(await k.texts(SHOP, 'copy cost'), ['A copy costs six.']);
});

test('a source withdrawn while its address is read or its vectors are made stays withdrawn, and leaves nothing behind', async () => {
  const k: Kit = kit({ fetcher: async () => {
    await k.knowledge.library.withdraw(SHOP, 'fees', { by: MAKER, reason: 'no' });
    return { status: 200, contentType: 'text/html', body: new TextEncoder().encode('<p>late</p>') };
  } });
  await k.knowledge.library.add(SHOP, { id: 'fees', terms: urlTerms(URL_), replace: false, by: MAKER });
  await k.run(SHOP);
  assert.deepEqual([(await recordOf(k, 'fees')).state, (await recordOf(k, 'fees')).waiting], ['withdrawn', null]);
  k.clock.advance(2 * HOUR);
  await k.knowledge.tend(SHOP);
  // Its text was laid down before the source was looked at again. An hour later it is swept away.
  assert.deepEqual((await k.storage.blobs.list(SHOP, { prefix: 'knowledge/' })).items, []);
});

test('no half-made set of vectors is searched', async () => {
  const { storage } = new MemoryStore();
  let [calls, broken] = [0, true];
  const vectors = {
    query: storage.vectors.query, delete: storage.vectors.delete,
    upsert: async (...given: Parameters<typeof storage.vectors.upsert>) => {
      calls += 1;
      if (broken && calls === 2) throw new Error('the store went away');
      return storage.vectors.upsert(...given);
    },
  };
  const k = kit({ nearness: { 'test-model': { none: 0.1, full: 0.4 } } }, { storage: { ...storage, vectors } });
  const text = Array.from({ length: 80 }, (_, index) => `# Part ${index}\n\nThe feline number ${index} is blue.`).join('\n\n');
  await k.knowledge.library.add(SHOP, { id: 'cars', terms: fileTerms(), content: text, replace: false, by: MAKER });
  await use(k, 'cars');
  await k.run(SHOP);
  assert.equal(calls, 2);
  assert.deepEqual(await k.texts(SHOP, 'cat'), [], 'the first part of the vectors is there and is not used');
  broken = false;
  k.clock.advance(HOUR + 1);
  await k.knowledge.tend(SHOP);
  await k.run(SHOP);
  assert.equal((await k.texts(SHOP, 'cat')).length, 5);
});

test('quotas are per tenant, and what is not a source is refused', async () => {
  const k = kit({ limits: { maxSources: 2, maxTenantCharacters: 180, maxAudiences: 2 } });
  const add = (id: string, content: string, labels: string[] = [], scope = SHOP) => k.knowledge.library.add(scope, { id, terms: fileTerms({ labels }), content, replace: false, by: MAKER });
  await add('a', 'x '.repeat(40));
  await assert.rejects(add('b', 'y '.repeat(40)), reasonIs('quota_characters'));
  await add('b', 'short', ['one']);
  await assert.rejects(add('c', 'z'), reasonIs('quota_sources'));
  await add('c', 'y '.repeat(40), [], T('demo-hotel'));
  await k.knowledge.library.withdraw(SHOP, 'a', { by: MAKER, reason: 'room' });
  await add('c', 'z');
  await assert.rejects(add('b', 'again'), reasonIs('exists'));
  await assert.rejects(k.knowledge.library.add(SHOP, { id: 'nope', terms: fileTerms(), content: 'x', replace: true, by: MAKER }), reasonIs('unknown_source'));
  for (const url of ['http://a.example/', 'https://u:p@a.example/', 'ftp://a.example/', 'file:///etc/passwd', 'javascript:alert(1)', 'https://']) await assert.rejects(k.knowledge.library.add(SHOP, { id: 'u', terms: urlTerms(url), replace: false, by: MAKER }), reasonIs('address_refused'), url);
  for (const bad of [fileTerms({ labels: ['public'] }), fileTerms({ labels: ['A|b'] }), fileTerms({ name: 'x.pdf' }), fileTerms({ title: '\u200b' }), fileTerms({ locale: 'English' }), fileTerms({ expiresAt: 'soon' }), fileTerms({ expiresAt: '2020-01-01' }), { ...fileTerms(), more: 1 }]) await assert.rejects(k.knowledge.library.add(SHOP, { id: 'd', terms: bad, content: 'x', replace: false, by: MAKER }));
});

test('what is recorded names sources and versions, and never their text or address', async () => {
  const k = kit();
  k.pages.set(URL_, page('A copy costs five.'));
  await k.knowledge.library.add(SHOP, { id: 'fees', terms: urlTerms(URL_), replace: false, by: MAKER });
  await k.run(SHOP);
  await use(k, 'fees');
  await k.knowledge.library.withdraw(SHOP, 'fees', { by: CHECKER, reason: 'no longer so' });
  assert.deepEqual(k.entries.map(({ entry }) => entry.type), ['knowledge.source.added', 'knowledge.source.fetched', 'knowledge.source.used', 'knowledge.source.withdrawn']);
  assert.ok(!/five|example/.test(JSON.stringify(k.entries)));
  assert.deepEqual(k.entries.at(-1)?.entry.data?.['reason'], 'no longer so', 'an auditor can read why it was taken out');
});

test('no change of a page goes into use without a person, whatever a source says of it, and the same text only renews its age', async () => {
  const text = 'The desk is open every day. Pets are welcome. The door is on the left. Bring your card along.';
  const old = { ...urlTerms(URL_), origin: { kind: 'url', url: URL_, refreshHours: 1, onChange: 'use' } };
  const changes = [
    ['Pets are welcome.', 'We prohibit pets.'], ['left', 'right'], ['your card', 'your cards'], ['every day', 'every  day.'], ['every day', 'on Mondays'], ['on the left', 'on the left and costs 5 AED'], ['Pets are welcome. ', ''], ['along.', 'along. Thank you.'], ['Pets', 'pets'],
    [text, 'We are closed.'], [text, `${text} ${text}`], [text, `<h2>Desk</h2>${text}`],
  ] as const;
  // As it is added, as it was stored before, and as a bundle brings it.
  for (const way of ['added', 'stored', 'restored'] as const) {
    const k = kit();
    k.pages.set(URL_, page(text));
    await k.knowledge.library.add(SHOP, { id: 'desk', terms: old, replace: false, by: MAKER });
    await k.run(SHOP);
    await use(k, 'desk');
    if (way === 'restored') {
      const [item] = await k.knowledge.library.exported(SHOP);
      await k.knowledge.library.restore(SHOP, { ...item, terms: { ...item?.terms, origin: old.origin } }, CHECKER);
      await k.run(SHOP);
    } else if (way === 'stored') {
      const found = await k.storage.documents.get(SHOP, 'knowledge.sources', 'desk');
      const { active, ...rest } = found?.value as { active: { terms: object } };
      await k.storage.documents.put(SHOP, 'knowledge.sources', 'desk', { ...rest, active: { ...active, terms: { ...active.terms, origin: old.origin } } } as never);
    }
    const first = (await recordOf(k, 'desk')).active;
    assert.ok(first && !JSON.stringify(await k.knowledge.library.parts.shelf.all(SHOP)).includes('onChange'), way);
    const round = async (body: string): Promise<void> => {
      k.pages.set(URL_, page(body));
      k.clock.advance(HOUR);
      await k.knowledge.tend(SHOP);
      await k.run(SHOP);
    };
    for (const [from, to] of changes) {
      await round(text.replace(from, to));
      const { active, waiting } = await recordOf(k, 'desk');
      assert.equal(active?.id, first.id, `${way}: ${to}`);
      assert.ok(waiting && waiting.id !== first.id, `${way}: ${to} waits`);
    }
    await round(text);
    const { active, waiting } = await recordOf(k, 'desk');
    assert.deepEqual([active?.id, waiting, active?.checkedAt], [first.id, null, new Date(k.clock.now()).toISOString()], way);
    assert.equal(k.entries.filter(({ entry }) => entry.type === 'knowledge.source.used' && entry.actor.kind !== 'staff').length, 0, way);
  }
});

test('what a node left that stopped while it made vectors is removed however much of it there is', async () => {
  const k = kit();
  await k.source(SHOP, 'desk', 'The desk is open.');
  for (let n = 0; n < 450; n += 1) await k.storage.documents.put(SHOP, 'knowledge.indexing', `s${n}.v`, { source: `s${n}`, version: 'v', passages: 1, at: new Date(k.clock.now()).toISOString() });
  k.clock.advance(2 * HOUR);
  await k.knowledge.tend(SHOP);
  assert.deepEqual((await k.storage.documents.query(SHOP, 'knowledge.indexing', { limit: 500 })).items, []);
});

test('where addresses are switched off again, what came from one stays in use, nobody asks for it, and it can be withdrawn', async () => {
  const on = kit();
  on.pages.set(URL_, page('A copy costs five.'));
  await on.knowledge.library.add(SHOP, { id: 'fees', terms: urlTerms(URL_, { refreshHours: 1 }), replace: false, by: MAKER });
  await on.run(SHOP);
  await on.knowledge.library.use(SHOP, await on.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  await on.run(SHOP);
  const off = createKnowledge({ storage: on.storage, clock: on.clock, model: { embed: async () => Promise.reject(new Error('no model')) }, ledger: { append: async () => ({}) as never }, reader: createTextReader() });
  on.clock.advance(3 * 3_600_000);
  await off.tend(SHOP);
  assert.deepEqual(await on.storage.jobs.lease(SHOP, KNOWLEDGE_QUEUE, { workerId: 'test', leaseMs: 1000, limit: 10 }), []);
  assert.equal((await off.retrieve(SHOP, { text: 'what does a copy cost', locale: 'en', topK: 5, accessLabels: [] })).length, 1);
  await assert.rejects(off.library.askAgain(SHOP, 'fees', MAKER), reasonIs('addresses_off'));
  await assert.rejects(off.library.add(SHOP, { id: 'fees', terms: urlTerms(URL_), replace: true, by: MAKER }), reasonIs('addresses_off'));
  await off.library.withdraw(SHOP, 'fees', { by: MAKER, reason: 'old' });
  assert.equal((await off.retrieve(SHOP, { text: 'what does a copy cost', locale: 'en', topK: 5, accessLabels: [] })).length, 0);
});
