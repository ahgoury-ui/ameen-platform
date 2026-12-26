/** What two nodes do at the same time, what a node leaves that stops half way, and what is left of a tenant that is erased. On every store. */
import assert from 'node:assert/strict';
import { platformScope, type JsonObject, type StoragePort, type Tenant, type TenantScope } from '@ameen/kernel';
import { createTextReader, type DocumentReader } from '@ameen/knowledge';
import { CHECKER, MAKER, T, fileTerms, kit, reasonIs, urlTerms, type Kit } from './knowledge-kit.js';
import { everyStore } from './knowledge-stores.js';

const SHOP = T('demo-shop');
const URL_ = 'https://help.demo-shop.example/fees';
const HOUR = 3_600_000;
const REASON = { by: MAKER, reason: 'no longer so' };
const ask = (k: Kit): Promise<string[]> => k.texts(SHOP, 'what does a copy cost');
const recordOf = async (k: Kit, id = 'fees') => (await k.knowledge.library.parts.shelf.need(SHOP, id)).record;
const page = (text: string): string => `<h1>Fees</h1><p>${text}</p>`;

/** Every vector that is kept, in whatever collection. */
async function vectors(storage: StoragePort, scope: TenantScope = SHOP): Promise<string[]> {
  const { items } = await storage.holdings.list(scope, 'vectors');
  return (await Promise.all(items.map((name) => storage.vectors.query(scope, name, { vector: new Array(64).fill(1), topK: 1000 })))).flat().map(({ id }) => id).sort();
}
const texts = async (storage: StoragePort, scope: TenantScope = SHOP): Promise<string[]> => (await storage.blobs.list(scope, { prefix: 'knowledge/' })).items.map(({ key }) => key);
const noted = async (storage: StoragePort): Promise<number> => (await storage.documents.query(SHOP, 'knowledge.indexing', { limit: 10 })).items.length;
const long = (word: string): string => Array.from({ length: 70 }, (_, n) => `## Part ${n}\n\nA ${word} copy of part ${n} costs five.`).join('\n\n');

everyStore('of two people who put the same source forward or to use at once, one does, and the text in use is whole', async (storage) => {
  const [one, two] = [kit({}, { storage }), kit({}, { storage })];
  const add = (k: Kit, content: string) => k.knowledge.library.add(SHOP, { id: 'fees', terms: fileTerms(), content, replace: false, by: MAKER });
  const added = await Promise.allSettled([add(one, 'A copy costs five.'), add(two, 'A copy costs six.')]);
  assert.equal(added.filter(({ status }) => status === 'fulfilled').length, 1);
  const wanted = await one.knowledge.library.proposal(SHOP, 'fees');
  const used = await Promise.allSettled([one.knowledge.library.use(SHOP, wanted, CHECKER), two.knowledge.library.use(SHOP, wanted, CHECKER)]);
  assert.equal(used.filter(({ status }) => status === 'fulfilled').length, 1);
  const [mine, other] = [await ask(one), await ask(two)];
  assert.deepEqual([mine, mine.length, /^A copy costs (?:five|six)\.$/.test(mine[0] ?? '')], [other, 1, true]);
});

everyStore('use and withdrawal at the same moment, on two nodes, twenty times: withdrawn is withdrawn, and nothing stays behind', async (storage) => {
  const [one, two] = [kit({}, { storage }), kit({}, { storage })];
  for (let round = 0; round < 20; round += 1) {
    await one.knowledge.library.add(SHOP, { id: 'fees', terms: fileTerms(), content: `A copy costs ${round}.`, replace: false, by: MAKER });
    const wanted = await one.knowledge.library.proposal(SHOP, 'fees');
    const [use] = await Promise.allSettled([one.knowledge.library.use(SHOP, wanted, CHECKER), two.knowledge.library.withdraw(SHOP, 'fees', REASON)]);
    // Whichever came first, the withdrawal was asked for a source that was there, and it holds.
    if (use?.status === 'rejected') assert.ok(reasonIs('changed')(use.reason), String(use.reason));
    assert.equal((await recordOf(one)).state, 'withdrawn');
    await Promise.all([one.run(SHOP), two.run(SHOP)]);
    assert.deepEqual([await ask(one), await ask(two), await vectors(storage), await noted(storage)], [[], [], [], 0]);
  }
  one.clock.advance(2 * HOUR);
  await one.knowledge.tend(SHOP);
  assert.deepEqual(await texts(storage), []);
});

everyStore('while a file is read the vectors of the text in use are made, and the file is taken; a withdrawal or another file in that time is a conflict', async (storage) => {
  const two = kit({}, { storage });
  let meanwhile = async (): Promise<unknown> => undefined;
  const reads = createTextReader();
  const reader: DocumentReader = { read: async (scope, request) => (await meanwhile(), reads.read(scope, request)) };
  const one = kit({ reader }, { storage });
  const add = (content: string, k = one, replace = true) => k.knowledge.library.add(SHOP, { id: 'fees', terms: fileTerms(), content, replace, by: MAKER });
  await add('A copy costs five.', one, false);
  await one.knowledge.library.use(SHOP, await one.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  meanwhile = () => two.run(SHOP);
  await add('A copy costs six.');
  const { embedded, active, waiting } = await recordOf(one);
  assert.ok(embedded && embedded.version === active?.id && waiting);
  for (const other of [() => add('A copy costs seven.', two), () => two.knowledge.library.withdraw(SHOP, 'fees', REASON)]) {
    meanwhile = other;
    await assert.rejects(add('A copy costs eight.'), reasonIs('changed'));
  }
  assert.equal((await recordOf(one)).state, 'withdrawn');
});

everyStore('an address that is read while its source is withdrawn or given other terms by the other node', async (storage) => {
  const two = kit({}, { storage });
  let meanwhile = async (): Promise<unknown> => undefined;
  let body = page('A copy costs five.');
  const one = kit({ fetcher: async () => {
    await meanwhile();
    return { status: 200, contentType: 'text/html', body: new TextEncoder().encode(body) };
  } }, { storage });
  const terms = urlTerms(URL_, { refreshHours: 24 });
  await one.knowledge.library.add(SHOP, { id: 'fees', terms, replace: false, by: MAKER });
  await one.run(SHOP);
  await one.knowledge.library.use(SHOP, await one.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  await one.run(SHOP);
  // Other terms are asked for while it is read: what was read for the old ones is not used for the new.
  body = page('A copy costs six.');
  meanwhile = async () => ((meanwhile = async () => undefined), two.knowledge.library.add(SHOP, { id: 'fees', terms: { ...terms, labels: ['staff'] }, replace: true, by: MAKER }));
  await one.knowledge.library.askAgain(SHOP, 'fees', MAKER);
  await one.run(SHOP);
  const record = await recordOf(two);
  assert.deepEqual([record.active?.terms.labels, record.waiting?.terms.labels, await ask(two)], [[], ['staff'], ['A copy costs five.']]);
  meanwhile = () => two.knowledge.library.withdraw(SHOP, 'fees', REASON);
  await one.knowledge.library.askAgain(SHOP, 'fees', MAKER);
  await one.run(SHOP);
  assert.deepEqual([(await recordOf(one)).state, await ask(one), await vectors(storage)], ['withdrawn', [], []]);
  one.clock.advance(2 * HOUR);
  await one.knowledge.tend(SHOP);
  assert.deepEqual(await texts(storage), []);
});

everyStore('vectors of a version that went while they were made, or whose making failed or was cut off, do not stay', async (storage) => {
  let at = async (_call: number): Promise<void> => undefined;
  const plain = kit({}, { storage });
  let calls = 0;
  const model = { embed: async (_scope: TenantScope, { texts: given }: { readonly texts: readonly string[] }) => {
    await at((calls += 1));
    return { vectors: given.map(() => [1, ...new Array<number>(63).fill(0)]), usage: { inputTokens: 1, outputTokens: 0 }, route: { providerRef: 'test', modelRef: 'test-model', region: 'local' } } as never;
  } };
  const k = kit({ model }, { storage });
  const begin = async (text: string, then: typeof at): Promise<void> => {
    [calls, at] = [0, then];
    const known = (await k.knowledge.library.parts.shelf.get(SHOP, 'fees'))?.record;
    await k.knowledge.library.add(SHOP, { id: 'fees', terms: fileTerms(), content: long(text), replace: known !== undefined && known.state !== 'withdrawn', by: MAKER });
    await k.knowledge.library.use(SHOP, await k.knowledge.library.proposal(SHOP, 'fees'), CHECKER);
  };
  // Refused at the second of three calls, the source being withdrawn by then.
  await begin('red', async (call) => {
    if (call !== 2) return;
    await plain.knowledge.library.withdraw(SHOP, 'fees', REASON);
    throw new Error('out of budget');
  });
  await k.run(SHOP);
  assert.deepEqual([calls, await vectors(storage), await noted(storage)], [2, [], 0]);
  // Refused while it is still in use: what was made is not kept as if it were all.
  await begin('blue', async (call) => {
    if (call === 3) throw new Error('out of budget');
  });
  await k.run(SHOP);
  assert.deepEqual([await vectors(storage), (await recordOf(k)).embedded], [[], null]);
  // The node stops half way: it neither clears up nor says so.
  await begin('green', async (call) => {
    if (call === 2) await new Promise<never>(() => undefined);
  });
  void k.run(SHOP);
  while (calls < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  const left = await vectors(storage);
  assert.equal(left.length, 32);
  // The source is withdrawn meanwhile, and one more part of the node's work arrives behind that.
  const [collection] = (await storage.holdings.list(SHOP, 'vectors')).items;
  await plain.knowledge.library.withdraw(SHOP, 'fees', REASON);
  await storage.vectors.upsert(SHOP, collection as string, [{ id: left[0] as string, vector: [1, ...new Array<number>(63).fill(0)], metadata: { audience: 'public' } }]);
  await plain.knowledge.tend(SHOP);
  assert.equal((await vectors(storage)).length, 1, 'the node may still be at work');
  plain.clock.advance(2 * HOUR);
  await plain.knowledge.tend(SHOP);
  assert.deepEqual([await vectors(storage), await noted(storage), await texts(storage)], [[], 0, []]);
});

everyStore('a tenant that is erased leaves no text, vector, job, record or answer, and its neighbour keeps all', async (storage, platform) => {
  const [other, at] = [T('demo-hotel'), new Date(0).toISOString()];
  const k = kit({}, { storage });
  for (const scope of [SHOP, other]) {
    await platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: 'x', mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at } as Tenant);
    await k.source(scope, 'fees', 'A copy costs five.');
    await k.knowledge.answers.use(scope, await k.knowledge.answers.proposal(scope, 'copy', { locale: 'en', questions: ['Copies?'], text: 'Five.', labels: [], expiresAt: null, sources: ['fees'] }), CHECKER);
    await k.knowledge.library.add(scope, { id: 'page', terms: urlTerms(URL_), replace: false, by: MAKER });
  }
  const held = async (scope: TenantScope): Promise<JsonObject> => ({
    vectors: (await vectors(storage, scope)).length, texts: (await texts(storage, scope)).length, sources: (await storage.documents.query(scope, 'knowledge.sources')).items.length, answers: (await storage.documents.query(scope, 'knowledge.answers')).items.length,
    jobs: (await storage.holdings.list(scope, 'jobs')).items.length,
  });
  const before = await held(other);
  assert.deepEqual(before, { vectors: 1, texts: 1, sources: 2, answers: 1, jobs: 1 });
  await platform.tenants.erase(platformScope(), SHOP.tenantId);
  assert.deepEqual([await held(SHOP), await held(other)], [{ vectors: 0, texts: 0, sources: 0, answers: 0, jobs: 0 }, before]);
  assert.deepEqual([await ask(k), await k.texts(other, 'what does a copy cost')], [[], ['A copy costs five.']], 'what a node had in memory is not used either');
});
