import assert from 'node:assert/strict';
import { ErrorCodes, type TenantId, type VectorItem } from '@ameen/kernel';
import { dot, toUnitVector } from '../front/vector-math.js';
import { allPages, refused, sampleTenant, type CaseDefinition } from './harness.js';

const { CONFLICT, UNAVAILABLE, VALIDATION_FAILED } = ErrorCodes;

const item = (id: string, vector: number[], metadata: VectorItem['metadata'] = {}): VectorItem => ({ id, vector, metadata });

export const vectorCases: readonly CaseDefinition[] = [
  {
    name: 'finds the nearest by cosine, whatever the length of the vectors',
    async body({ storage: { vectors }, a }) {
      await vectors.upsert(a, 'c', [
        item('same', [3, 4]), item('near', [4, 4]), item('right angle', [-4, 3]), item('opposite', [-3e300, -4e300]), item('tiny', [3e-300, 4e-300], { m: 1 }),
      ]);
      const found = await vectors.query(a, 'c', { vector: [0.6, 0.8], topK: 10 });
      const expected: Record<string, number> = { same: 1, tiny: 1, near: 7 / Math.sqrt(50), 'right angle': 0, opposite: -1 };
      assert.equal(found.length, 5);
      for (const match of found) assert.ok(Math.abs(match.score - (expected[match.id] as number)) < 1e-6, `${match.id}: ${match.score}`);
      assert.deepEqual(found.slice(2).map((match) => match.id), ['near', 'right angle', 'opposite']);
      assert.deepEqual(found.find((match) => match.id === 'tiny')?.metadata, { m: 1 });
      assert.equal((await vectors.query(a, 'c', { vector: [1, 0], topK: 2 })).length, 2);
      assert.deepEqual(await vectors.query(a, 'none', { vector: [1], topK: 2 }), []);
    },
  },
  {
    name: 'filters on metadata by type and value, replaces on upsert and deletes by id',
    async body({ storage: { vectors }, a }) {
      await vectors.upsert(a, 'c', [item('1', [1, 0], { lang: 'en', n: 1 }), item('2', [1, 0], { lang: 'ar', n: 1 }), item('3', [1, 0], { lang: 'en', n: '1' })]);
      const ids = async (filter: VectorItem['metadata']): Promise<string[]> => (await vectors.query(a, 'c', { vector: [1, 0], topK: 9, filter })).map((match) => match.id);
      assert.deepEqual(await ids({ lang: 'en' }), ['1', '3']);
      assert.deepEqual(await ids({ lang: 'en', n: 1 }), ['1']);
      assert.deepEqual(await ids({ missing: null }), []);
      await vectors.upsert(a, 'c', [item('1', [0, 1], { lang: 'fr' }), item('1', [0, 1], { lang: 'de' })]);
      assert.deepEqual(await ids({ lang: 'de' }), ['1'], 'the last of two entries with one id wins');
      assert.equal(await vectors.delete(a, 'c', ['1', '1', 'missing', '2']), 2);
      assert.deepEqual(await ids({}), ['3']);
      assert.equal(await vectors.delete(a, 'c', []), 0);
    },
  },
  {
    name: 'a vector of another length is refused in writes and queries, never cut or padded',
    async body({ storage: { vectors }, a }) {
      await vectors.upsert(a, 'c', [item('1', [1, 0, 0])]);
      await refused(vectors.upsert(a, 'c', [item('2', [1, 0])]), VALIDATION_FAILED);
      await refused(vectors.upsert(a, 'c', [item('2', [1, 0, 0]), item('3', [1, 0, 0, 0])]), VALIDATION_FAILED);
      for (const vector of [[1, 0], [1, 0, 0, 0]]) await refused(vectors.query(a, 'c', { vector, topK: 1 }), VALIDATION_FAILED);
      assert.deepEqual((await vectors.query(a, 'c', { vector: [1, 0, 0], topK: 5 })).map((match) => match.id), ['1']);
      for (const vector of [[], [0, 0, 0], [1, Number.NaN, 0], [Infinity, 0, 0]]) await refused(vectors.upsert(a, 'c', [item('4', vector)]), VALIDATION_FAILED);
      await vectors.delete(a, 'c', ['1']);
      await vectors.upsert(a, 'c', [item('1', [1, 0])]);
      assert.equal((await vectors.query(a, 'c', { vector: [1, 0], topK: 5 })).length, 1, 'an emptied collection may take another length');
    },
  },
  {
    name: 'scores that differ in the last digits are ranked by the exact 64-bit sum, and equal ones by id, on every adapter',
    async body({ storage: { vectors }, a }) {
      const base = (index: number): number => Math.sin(index * 12.9898) + 1.5;
      // Two of each, so that every score occurs twice.
      const items = Array.from({ length: 80 }, (_, n) => item(`v${(n * 37) % 80}`, Array.from({ length: 96 }, (_unused, index) => base(index) * (1 + 1e-6 * Math.sin((n % 40) * 7.7 + index)))));
      await vectors.upsert(a, 'c', items);
      const query = Array.from({ length: 96 }, (_, index) => base(index));
      const ranked = items
        .map(({ id, vector }) => ({ id, score: dot(toUnitVector(vector), toUnitVector(query)) }))
        .sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : 1))
        .map(({ id, score }) => ({ id, score: Math.min(1, score) }));
      assert.ok((ranked[0]?.score ?? 0) - (ranked.at(-1)?.score ?? 0) < 1e-6, 'the scores are close enough to be confused');
      for (const topK of [1, 7, 80]) {
        assert.deepEqual((await vectors.query(a, 'c', { vector: query, topK })).map(({ id, score }) => ({ id, score })), ranked.slice(0, topK));
      }
    },
  },
  {
    name: 'handles batches of realistic vectors',
    async body({ storage: { vectors }, a }) {
      const wave = (seed: number): number[] => Array.from({ length: 384 }, (_, index) => Math.sin(seed * 1.7 + index * (1 + seed / 50)));
      await vectors.upsert(a, 'c', Array.from({ length: 250 }, (_, seed) => item(`v${seed}`, wave(seed))));
      for (const seed of [0, 100, 249]) assert.equal((await vectors.query(a, 'c', { vector: wave(seed), topK: 1 }))[0]?.id, `v${seed}`);
    },
  },
];

const ODD = ['%', '_', "'", '"', '\\', '`', ' ', '\n', '\u0000', '\u0001', '\u0001\u0001', 'a\u0000b', '\u0000\u0001\u0002', '\u0639\u0631\u0628\u064a', '\u{1f600}', 'e\u0301', '\u00e9', '..', '/', '$1', '?', ':a', '{}', 'null',
  "'; DROP TABLE kv; --", "' OR '1'='1", 'tenant-b', 'x"], "y', '-- comment', '/*', 'A', 'a'];

export const textCases: readonly CaseDefinition[] = [
  {
    name: 'any text is a distinct key, for every kind of data',
    async body({ storage: { kv, documents, events, blobs, vectors, jobs }, a }) {
      for (const [n, key] of ODD.entries()) {
        await kv.set(a, key, key, n);
        await kv.set(a, 'all', key, n);
        await documents.put(a, key, key, { n });
        await events.append(a, key, [{ type: key, data: { n } }]);
        await blobs.put(a, key, Uint8Array.of(n));
        await vectors.upsert(a, key, [item(key, [1], { n })]);
        await jobs.enqueue(a, { queue: key, payload: { n }, dedupeKey: key });
      }
      for (const [n, key] of ODD.entries()) {
        assert.deepEqual(await kv.get(a, key, key), { key, value: n, version: 1 });
        assert.deepEqual((await documents.query(a, key)).items.map((found) => [found.id, found.value['n']]), [[key, n]]);
        assert.deepEqual((await events.read(a, key)).map((found) => [found.stream, found.type, found.sequence, found.data['n']]), [[key, key, 1, n]]);
        assert.deepEqual((await blobs.get(a, key))?.bytes, Uint8Array.of(n));
        assert.deepEqual((await vectors.query(a, key, { vector: [1], topK: 5 })).map((match) => [match.id, match.metadata['n']]), [[key, n]]);
        const [job] = await jobs.lease(a, key, { workerId: key, leaseMs: 1000, limit: 5 });
        assert.deepEqual([job?.queue, job?.dedupeKey, job?.payload], [key, key, { n }]);
      }
      const listed = await allPages((cursor) => kv.list(a, 'all', { limit: 7, ...(cursor && { cursor }) }));
      assert.deepEqual(listed.map((entry) => entry.key).sort(), [...ODD].sort());
    },
  },
  {
    name: 'keys up to 1024 bytes and names up to 256 are kept apart; longer, empty and ill-formed ones are refused',
    async body({ storage: { kv, documents, events }, a }) {
      // Varied text, so that a database cannot make it fit an index by compressing it.
      const long = Array.from({ length: 1023 }, (_, index) => String.fromCharCode(33 + ((index * index * 7 + index * 13) % 90))).join('');
      const name = long.slice(0, 256);
      await kv.set(a, name, `${long}1`, 1);
      await kv.set(a, name, `${long}2`, 2);
      assert.equal((await kv.get(a, name, `${long}1`))?.value, 1);
      await documents.put(a, name, `${long}1`, {});
      await events.append(a, name, [{ type: name, data: {} }]);
      for (const bad of ['', `${long}12`, '\u20ac'.repeat(342), 'x\ud800', undefined, 7]) await refused(() => kv.set(a, 'n', bad as string, 1), VALIDATION_FAILED, String(bad).slice(0, 10));
      for (const bad of ['', `${name}x`, '\udc00']) await refused(kv.get(a, bad, 'k'), VALIDATION_FAILED);
    },
  },
  {
    name: 'values up to 4 MiB are kept, larger ones refused',
    async body({ storage: { kv, documents, events, jobs }, a }) {
      const limit = 4 * 1024 * 1024;
      const fits = 'x'.repeat(limit - 2);
      await kv.set(a, 'n', 'k', fits);
      assert.equal((await kv.get(a, 'n', 'k'))?.value, fits);
      const over = { v: 'x'.repeat(limit) };
      await refused(kv.set(a, 'n', 'k', over), VALIDATION_FAILED);
      await refused(documents.put(a, 'c', 'd', over), VALIDATION_FAILED);
      await refused(events.append(a, 's', [{ type: 't', data: over }]), VALIDATION_FAILED);
      await refused(jobs.enqueue(a, { queue: 'q', payload: over }), VALIDATION_FAILED);
    },
  },
];

const id = (text: string): TenantId => sampleTenant(text).id;

export const platformCases: readonly CaseDefinition[] = [
  {
    name: 'the registry keeps tenants with versions and lists them in pages',
    async body({ platform: { tenants }, another, root }) {
      assert.equal(await tenants.get(root, id('t1')), undefined);
      assert.equal(await tenants.put(root, sampleTenant('t1'), { ifVersion: 0 }), 1);
      await refused(tenants.put(root, sampleTenant('t1'), { ifVersion: 0 }), CONFLICT);
      assert.equal(await tenants.put(root, sampleTenant('t1', 'Renamed'), { ifVersion: 1 }), 2);
      assert.deepEqual(await tenants.get(root, id('t1')), { tenant: sampleTenant('t1', 'Renamed'), version: 2 });
      for (const name of ['t3', 't-2', 't2']) await tenants.put(root, sampleTenant(name));
      const listed = await allPages((cursor) => tenants.list(root, { limit: 2, ...(cursor && { cursor }) }));
      assert.deepEqual(listed.map((tenant) => tenant.id), ['t-2', 't1', 't2', 't3']);
      const other = (await another()).platform.tenants;
      const race = await Promise.allSettled([1, 2, 3, 4].map((n) => (n % 2 ? tenants : other).put(root, sampleTenant('race'), { ifVersion: 0 })));
      assert.equal(race.filter((result) => result.status === 'fulfilled').length, 1);
      await refused(tenants.get(root, 'Not An Id' as TenantId), VALIDATION_FAILED);
    },
  },
  {
    name: 'the directory maps a key to one tenant, and only one of two racing tenants gets it',
    async body({ platform: { directory }, another, root }) {
      assert.equal(await directory.resolve(root, 'host', 'h'), undefined);
      await directory.bind(root, 'host', 'h', id('t1'));
      await directory.bind(root, 'host', 'h', id('t1'));
      await directory.bind(root, 'issuer', 'h', id('t2'));
      assert.equal(await directory.resolve(root, 'host', 'h'), 't1');
      assert.equal(await directory.resolve(root, 'issuer', 'h'), 't2');
      await refused(directory.bind(root, 'host', 'h', id('t2')), CONFLICT);
      assert.equal(await directory.unbind(root, 'host', 'h'), true);
      assert.equal(await directory.unbind(root, 'host', 'h'), false);
      const other = (await another()).platform.directory;
      const race = await Promise.allSettled([1, 2, 3, 4, 5, 6].map((n) => (n % 2 ? directory : other).bind(root, 'host', 'h', id(`t${n}`))));
      assert.equal(race.filter((result) => result.status === 'fulfilled').length, 1);
    },
  },
  {
    name: 'ready answers, migrating again changes nothing, and a closed store refuses everything',
    async body({ storage, platform, a, root }) {
      await platform.ready(root);
      assert.deepEqual(await platform.migrate(root), []);
      await platform.close(root);
      await platform.close(root);
      await refused(storage.kv.get(a, 'n', 'k'), UNAVAILABLE);
      await refused(platform.ready(root), UNAVAILABLE);
    },
  },
];

export const durabilityCases: readonly CaseDefinition[] = [
  {
    name: 'everything is there after closing and opening again',
    persistentOnly: true,
    async body({ storage, platform, reopen, a, b, root }) {
      await storage.kv.set(a, 'n', 'k', { v: 1 });
      await storage.documents.put(a, 'c', 'd', { v: 1 });
      await storage.events.append(a, 's', [1, 2, 3].map((n) => ({ type: 'e', data: { n } })));
      await storage.events.trim(a, 's', 9);
      await storage.vectors.upsert(a, 'c', [item('v', [1, 2])]);
      await storage.blobs.put(a, 'b', Uint8Array.of(1, 2, 3));
      await storage.jobs.enqueue(a, { queue: 'q', payload: { n: 1 } });
      const [job] = await storage.jobs.lease(a, 'q', { workerId: 'w', leaseMs: 60_000 });
      await platform.tenants.put(root, sampleTenant('tenant-a'));
      await platform.directory.bind(root, 'host', 'h', id('tenant-a'));

      const { storage: again, platform: platformAgain } = await reopen();
      assert.deepEqual(await again.kv.get(a, 'n', 'k'), { key: 'k', value: { v: 1 }, version: 1 });
      assert.deepEqual((await again.documents.get(a, 'c', 'd'))?.value, { v: 1 });
      assert.deepEqual(await again.events.bounds(a, 's'), { last: 3, firstRetained: 4 });
      assert.equal(await again.events.append(a, 's', [{ type: 'e', data: {} }], { expectedSequence: 3 }), 4);
      assert.equal((await again.vectors.query(a, 'c', { vector: [1, 2], topK: 1 }))[0]?.id, 'v');
      assert.deepEqual((await again.blobs.get(a, 'b'))?.bytes, Uint8Array.of(1, 2, 3));
      assert.ok(job);
      await again.jobs.complete(a, job);
      assert.deepEqual((await platformAgain.tenants.get(root, id('tenant-a')))?.tenant, sampleTenant('tenant-a'));
      assert.equal(await platformAgain.directory.resolve(root, 'host', 'h'), 'tenant-a');
      assert.equal(await again.kv.get(b, 'n', 'k'), undefined);
    },
  },
];
