import assert from 'node:assert/strict';
import { ErrorCodes, type JsonObject, type JsonValue } from '@ameen/kernel';
import { allPages, refused, type CaseDefinition } from './harness.js';

const { CONFLICT, VALIDATION_FAILED } = ErrorCodes;

/** Values that a careless mapping to SQL or JSON would change. */
const VALUES: readonly JsonValue[] = [
  null, true, false, 0, -1.5, 1e300, 5e-324, 9007199254740991, '', 'text', 'nul \u0000 inside', 'lone \ud800 surrogate', '\u{1f600} \u0639\u0631\u0628\u064a', '"; DROP TABLE kv; --',
  [], {}, [1, [2, [null]]], { a: { b: ['c'] }, '': 'empty key', 'k"\'\u0000': 1 },
];

export const kvCases: readonly CaseDefinition[] = [
  {
    name: 'values come back equal to what was stored',
    async body({ storage: { kv }, a }) {
      for (const [index, value] of VALUES.entries()) {
        await kv.set(a, 'n', `k${index}`, value);
        assert.deepEqual(await kv.get(a, 'n', `k${index}`), { key: `k${index}`, value, version: 1 });
      }
      assert.equal(await kv.get(a, 'other', 'k0'), undefined);
    },
  },
  {
    name: 'what JSON cannot carry is refused, and a stored value does not change with the caller\'s object',
    async body({ storage: { kv }, a }) {
      for (const value of [undefined, Number.NaN, 1n, () => 1, new Date(0), [undefined]]) await refused(() => kv.set(a, 'n', 'k', value as never), VALIDATION_FAILED);
      const value = { list: [1] };
      await kv.set(a, 'n', 'k', value);
      value.list.push(2);
      const read = await kv.get<{ list: number[] }>(a, 'n', 'k');
      read?.value.list.push(3);
      assert.deepEqual((await kv.get(a, 'n', 'k'))?.value, { list: [1] });
    },
  },
  {
    name: 'versions start at 1, grow by 1 and guard writes and deletes',
    async body({ storage: { kv }, a }) {
      await refused(kv.set(a, 'n', 'k', 1, { ifVersion: 1 }), CONFLICT);
      assert.equal(await kv.set(a, 'n', 'k', 1, { ifVersion: 0 }), 1);
      await refused(kv.set(a, 'n', 'k', 2, { ifVersion: 0 }), CONFLICT);
      assert.equal(await kv.set(a, 'n', 'k', 2, { ifVersion: 1 }), 2);
      await refused(kv.set(a, 'n', 'k', 3, { ifVersion: 1 }), CONFLICT);
      await refused(kv.delete(a, 'n', 'k', { ifVersion: 1 }), CONFLICT);
      assert.equal((await kv.get(a, 'n', 'k'))?.value, 2);
      assert.equal(await kv.delete(a, 'n', 'k', { ifVersion: 2 }), true);
      assert.equal(await kv.delete(a, 'n', 'k'), false);
      await refused(kv.delete(a, 'n', 'k', { ifVersion: 2 }), CONFLICT);
      assert.equal(await kv.set(a, 'n', 'k', 4), 1);
      await refused(kv.set(a, 'n', 'k', 1, { ifVersion: -1 }), VALIDATION_FAILED);
    },
  },
  {
    name: 'an expired entry is gone for every method',
    async body({ storage: { kv }, clock, a }) {
      for (const key of ['get', 'set', 'delete', 'increment', 'first']) await kv.set(a, 'n', key, 7, { ttlMs: 1000 });
      assert.equal((await kv.get(a, 'n', 'get'))?.expiresAt, new Date(clock.now() + 1000).toISOString());
      clock.advance(999);
      assert.equal((await kv.list(a, 'n')).items.length, 5);
      clock.advance(1);
      assert.equal(await kv.get(a, 'n', 'get'), undefined);
      assert.deepEqual((await kv.list(a, 'n')).items, []);
      assert.equal(await kv.delete(a, 'n', 'delete'), false);
      assert.equal(await kv.increment(a, 'n', 'increment', 2), 2);
      assert.equal(await kv.set(a, 'n', 'set', 1), 1);
      assert.equal(await kv.set(a, 'n', 'first', 1, { ifVersion: 0 }), 1);
      clock.advance(10_000);
      assert.equal((await kv.get(a, 'n', 'set'))?.value, 1, 'a write without ttlMs does not expire');
      await refused(kv.set(a, 'n', 'k', 1, { ttlMs: 0 }), VALIDATION_FAILED);
    },
  },
  {
    name: 'increment starts at 0, keeps the first expiry and refuses what is not a number',
    async body({ storage: { kv }, clock, a }) {
      assert.equal(await kv.increment(a, 'n', 'c', 5, { ttlMs: 1000 }), 5);
      clock.advance(600);
      assert.equal(await kv.increment(a, 'n', 'c', -1.5, { ttlMs: 1000 }), 3.5);
      clock.advance(400);
      assert.equal(await kv.increment(a, 'n', 'c', 1), 1);
      await kv.set(a, 'n', 'text', 'x');
      await refused(kv.increment(a, 'n', 'text', 1), CONFLICT);
      await refused(kv.increment(a, 'n', 'c', Number.NaN), VALIDATION_FAILED);
      await kv.set(a, 'n', 'huge', Number.MAX_VALUE);
      await refused(kv.increment(a, 'n', 'huge', Number.MAX_VALUE), VALIDATION_FAILED);
    },
  },
  {
    name: 'concurrent increments from two nodes all count, and one of many conditional writes wins',
    async body({ storage: { kv }, another, a }) {
      const other = (await another()).storage.kv;
      const nodes = [kv, other];
      await Promise.all(Array.from({ length: 40 }, (_, index) => (nodes[index % 2] as typeof kv).increment(a, 'n', 'c', 1)));
      assert.equal((await kv.get(a, 'n', 'c'))?.value, 40);
      for (const ifVersion of [0, 1]) {
        const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => (nodes[index % 2] as typeof kv).set(a, 'n', 'once', index, { ifVersion })));
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        for (const result of results) if (result.status === 'rejected') assert.equal(result.reason.code, CONFLICT);
        assert.equal((await kv.get(a, 'n', 'once'))?.version, ifVersion + 1);
      }
    },
  },
  {
    name: 'lists by prefix in code point order, in pages that stay stable while entries come and go',
    async body({ storage: { kv }, a }) {
      const keys = ['a', 'a%b', 'a_b', 'aXb', 'ab', 'b', 'a\u{1f600}', 'a\uff5e', 'a\u0000z', 'a\u0001z', 'a\u{10ffff}'];
      for (const key of keys) await kv.set(a, 'n', key, key);
      const order = ['a', 'a\u0000z', 'a\u0001z', 'a%b', 'aXb', 'a_b', 'ab', 'a\uff5e', 'a\u{1f600}', 'a\u{10ffff}', 'b'];
      assert.deepEqual((await kv.list(a, 'n')).items.map((item) => item.key), order);
      assert.deepEqual((await kv.list(a, 'n', { prefix: 'a%' })).items.map((item) => item.key), ['a%b']);
      assert.deepEqual((await kv.list(a, 'n', { prefix: 'a_' })).items.map((item) => item.key), ['a_b']);
      assert.deepEqual((await kv.list(a, 'n', { prefix: 'a\u0000' })).items.map((item) => item.key), ['a\u0000z']);
      assert.equal((await kv.list(a, 'n', { prefix: 'a' })).items.length, 10);
      assert.deepEqual((await allPages((cursor) => kv.list(a, 'n', { limit: 3, ...(cursor && { cursor }) }))).map((item) => item.key), order);
      const first = await kv.list(a, 'n', { limit: 3 });
      await kv.delete(a, 'n', 'a');
      await kv.set(a, 'n', 'A', 'new, sorts before the cursor');
      const second = await kv.list(a, 'n', { limit: 3, cursor: first.cursor as string });
      assert.deepEqual(second.items.map((item) => item.key), order.slice(3, 6));
      assert.equal((await kv.list(a, 'n', { prefix: 'b', limit: 1 })).cursor, undefined, 'an exactly full last page has no cursor');
      for (const cursor of ['', '!', 'bm9wZQ', Buffer.from('["doc","x"]').toString('base64url')]) await refused(kv.list(a, 'n', { cursor }), VALIDATION_FAILED);
      for (const limit of [0, 1001, 1.5]) await refused(kv.list(a, 'n', { limit }), VALIDATION_FAILED);
    },
  },
];

export const documentCases: readonly CaseDefinition[] = [
  {
    name: 'documents come back equal, with versions and times',
    async body({ storage: { documents }, clock, a }) {
      const value = Object.fromEntries(VALUES.map((item, index) => [`f${index}`, item]));
      const created = await documents.put(a, 'c', 'd', value);
      const at = new Date(clock.now()).toISOString();
      assert.deepEqual(created, { id: 'd', value, version: 1, createdAt: at, updatedAt: at });
      clock.advance(5000);
      const updated = await documents.put(a, 'c', 'd', { x: 1 }, { ifVersion: 1 });
      assert.deepEqual(updated, { id: 'd', value: { x: 1 }, version: 2, createdAt: at, updatedAt: new Date(clock.now()).toISOString() });
      assert.deepEqual(await documents.get(a, 'c', 'd'), updated);
      assert.equal(await documents.get(a, 'other', 'd'), undefined);
      for (const bad of [null, [], 'x', 1]) await refused(() => documents.put(a, 'c', 'd', bad as unknown as JsonObject), VALIDATION_FAILED);
    },
  },
  {
    name: 'conditions guard writes and deletes, also between two nodes',
    async body({ storage: { documents }, another, a }) {
      const other = (await another()).storage.documents;
      await refused(documents.put(a, 'c', 'd', {}, { ifVersion: 3 }), CONFLICT);
      const results = await Promise.allSettled([1, 2, 3, 4, 5, 6].map((n) => (n % 2 ? documents : other).put(a, 'c', 'd', { n }, { ifVersion: 0 })));
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      await Promise.all([1, 2, 3, 4, 5, 6].map((n) => (n % 2 ? documents : other).put(a, 'c', 'd', { n })));
      assert.equal((await documents.get(a, 'c', 'd'))?.version, 7);
      await refused(documents.delete(a, 'c', 'd', { ifVersion: 1 }), CONFLICT);
      assert.equal(await documents.delete(a, 'c', 'd', { ifVersion: 7 }), true);
    },
  },
  {
    name: 'where compares type and value, and a missing field is not null',
    async body({ storage: { documents }, a }) {
      const docs: Record<string, JsonObject> = {
        one: { f: 1 }, text: { f: '1' }, yes: { f: true }, nil: { f: null }, none: { g: 1 }, list: { f: [1] }, zero: { f: 0 },
        odd: { 'a.b"c\'$[0]': 'x', f: 'O\'Brien %_\u0000\u0001 \ud800' },
      };
      for (const [id, value] of Object.entries(docs)) await documents.put(a, 'c', id, value);
      const ids = async (where: JsonObject): Promise<string[]> => (await documents.query(a, 'c', { where: where as never })).items.map((item) => item.id);
      assert.deepEqual(await ids({ f: 1 }), ['one']);
      assert.deepEqual(await ids({ f: '1' }), ['text']);
      assert.deepEqual(await ids({ f: true }), ['yes']);
      assert.deepEqual(await ids({ f: null }), ['nil']);
      assert.deepEqual(await ids({ f: -0 }), ['zero']);
      assert.deepEqual(await ids({ 'a.b"c\'$[0]': 'x' }), ['odd']);
      assert.deepEqual(await ids({ f: 'O\'Brien %_\u0000\u0001 \ud800' }), ['odd']);
      assert.deepEqual(await ids({ f: 1, g: 1 }), []);
      assert.deepEqual(await ids({ "f' OR '1'='1": 1 }), []);
      await refused(documents.query(a, 'c', { where: { f: [1] as never } }), VALIDATION_FAILED);
    },
  },
  {
    name: 'orders by any field in both directions, with stable pages',
    async body({ storage: { documents }, a }) {
      const values: JsonValue[] = [null, false, true, -1e300, -2, -1.5, 0, 5e-324, 1, 10, 1e300, '', 'A', 'B', 'a', '\uff5e', '\u{1f600}'];
      for (const [index, f] of values.entries()) await documents.put(a, 'c', `d${String((index * 7) % 17).padStart(2, '0')}`, { f, group: index % 2 });
      await documents.put(a, 'c', 'zz', { group: 9 });
      for (const direction of ['asc', 'desc'] as const) {
        const orderBy = { field: 'f', direction };
        const found = await allPages((cursor) => documents.query(a, 'c', { orderBy, limit: 4, ...(cursor && { cursor }) }));
        const seen = found.map((item) => item.value['f']);
        assert.deepEqual(direction === 'asc' ? seen : seen.reverse(), [undefined, ...values]);
      }
      const tied = await allPages((cursor) => documents.query(a, 'c', { orderBy: { field: 'group', direction: 'asc' }, limit: 5, ...(cursor && { cursor }) }));
      assert.equal(new Set(tied.map((item) => item.id)).size, 18, 'equal sort values neither repeat nor hide documents');
      const first = await documents.query(a, 'c', { limit: 2, orderBy: { field: 'f', direction: 'asc' } });
      await refused(documents.query(a, 'c', { cursor: first.cursor as string }), VALIDATION_FAILED, 'a cursor of another ordering');
      const byId = await allPages((cursor) => documents.query(a, 'c', { limit: 7, ...(cursor && { cursor }) }));
      assert.deepEqual(byId.map((item) => item.id), byId.map((item) => item.id).sort());
    },
  },
];

export const blobCases: readonly CaseDefinition[] = [
  {
    name: 'bytes, digest, size and type come back, and a second put replaces',
    async body({ storage: { blobs }, clock, a }) {
      const all = Uint8Array.from({ length: 256 }, (_, index) => index);
      const info = await blobs.put(a, 'dir/k%_', all, { contentType: 'application/x-thing' });
      assert.deepEqual([info.key, info.size, info.contentType, info.createdAt], ['dir/k%_', 256, 'application/x-thing', new Date(clock.now()).toISOString()]);
      assert.equal(info.digest.alg, 'sha-256');
      assert.deepEqual(await blobs.get(a, 'dir/k%_'), { info, bytes: all });
      const empty = await blobs.put(a, 'dir/k%_', new Uint8Array());
      assert.equal(empty.contentType, undefined);
      assert.notEqual(empty.digest.value, info.digest.value);
      assert.deepEqual(await blobs.get(a, 'dir/k%_'), { info: empty, bytes: new Uint8Array() });
      assert.equal(await blobs.get(a, 'missing'), undefined);
      assert.equal(await blobs.delete(a, 'dir/k%_'), true);
      assert.equal(await blobs.delete(a, 'dir/k%_'), false);
    },
  },
  {
    name: 'a megabyte survives, a stored blob does not follow the caller\'s buffer, and the size limit holds',
    async body({ storage: { blobs }, a }) {
      const large = Uint8Array.from({ length: 1024 * 1024 + 1 }, (_, index) => (index * 31) & 0xff);
      const view = large.subarray(1);
      const info = await blobs.put(a, 'large', view);
      large.fill(0);
      const read = await blobs.get(a, 'large');
      assert.equal(read?.bytes.length, 1024 * 1024);
      assert.equal(read?.bytes[0], 31);
      assert.deepEqual(read?.info, info);
      await refused(blobs.put(a, 'k', new Uint8Array(16 * 1024 * 1024 + 1)), VALIDATION_FAILED);
      await refused(blobs.put(a, 'k', 'text' as never), VALIDATION_FAILED);
    },
  },
  {
    name: 'lists by prefix in pages, without content',
    async body({ storage: { blobs }, a }) {
      for (const key of ['p/2', 'p/1', 'q', 'p/3', 'p']) await blobs.put(a, key, new Uint8Array(2));
      const items = await allPages((cursor) => blobs.list(a, { prefix: 'p/', limit: 2, ...(cursor && { cursor }) }));
      assert.deepEqual(items.map((item) => item.key), ['p/1', 'p/2', 'p/3']);
      assert.ok(items.every((item) => item.size === 2 && !('bytes' in item)));
    },
  },
];
