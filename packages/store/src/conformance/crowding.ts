import assert from 'node:assert/strict';
import { ErrorCodes } from '@ameen/kernel';
import { allPages, refused, type CaseDefinition } from './harness.js';

/*
 * A tenant with much data does not push another out of its own results. An adapter that ranks,
 * limits or pages first and picks the tenant's rows afterwards shows no foreign row, and still
 * answers wrongly: with too little, or with nothing. In each case tenant-a holds many rows that
 * come first in the asked order, and tenant-b asks for a few.
 */
const MANY = 60;
const many = Array.from({ length: MANY }, (_, n) => n);
const LEASE = { workerId: 'w', leaseMs: 60_000 };
/** Sorts before every key that the other tenant uses. */
const early = (n: number): string => `a${String(n).padStart(3, '0')}`;

export const crowdingCases: readonly CaseDefinition[] = [
  {
    name: 'vectors: the best matches of a tenant are its own, however many closer ones another tenant holds',
    async body({ storage: { vectors }, a, b }) {
      const own = [{ id: early(0), vector: [1, 1], metadata: { of: 'b', kind: 'x' } }, { id: 'far', vector: [0, 1], metadata: { of: 'b', kind: 'x' } }, { id: 'opposite', vector: [-1, 0], metadata: { of: 'b', kind: 'y' } }];
      await vectors.upsert(b, 'c', own.slice(0, 1));
      assert.equal((await vectors.query(b, 'c', { vector: [1, 0], topK: 1 })).length, 1);
      await vectors.upsert(a, 'c', many.map((n) => ({ id: early(n), vector: [1, n / 10_000], metadata: { of: 'a', kind: 'x' } })));
      await vectors.upsert(b, 'c', own);
      for (const topK of [1, 2, 3, 50]) {
        for (const filter of [undefined, { kind: 'x' }]) {
          const found = await vectors.query(b, 'c', { vector: [1, 0], topK, ...(filter && { filter }) });
          const expected = [[early(0), Math.SQRT1_2], ['far', 0], ['opposite', -1]].slice(0, Math.min(topK, filter ? 2 : 3)) as [string, number][];
          assert.deepEqual(found.map((match) => [match.id, match.metadata['of']]), expected.map(([id]) => [id, 'b']));
          for (const [index, match] of found.entries()) assert.ok(Math.abs(match.score - (expected[index]?.[1] as number)) < 1e-6, `${match.id}: ${match.score}`);
        }
      }
      assert.deepEqual((await vectors.query(a, 'c', { vector: [1, 0], topK: 2 })).map((match) => match.id), [early(0), early(1)]);
    },
  },
  {
    name: 'vectors: a wrong length is noticed from the tenant\'s own vectors, however many another tenant holds',
    // Asked by both tenants: a database gives rows in no particular order, so a check that looks at
    // any row and then at its tenant is wrong for one of the two, but nobody can say for which.
    async body({ storage: { vectors }, a, b }) {
      await vectors.upsert(a, 'c', many.map((n) => ({ id: early(n), vector: [1, 0, 0], metadata: {} })));
      await vectors.upsert(b, 'c', [{ id: 'v', vector: [1, 0], metadata: {} }]);
      await refused(vectors.query(b, 'c', { vector: [1, 0, 0], topK: 1 }), ErrorCodes.VALIDATION_FAILED);
      await refused(vectors.upsert(b, 'c', [{ id: 'w', vector: [1, 0, 0], metadata: {} }]), ErrorCodes.VALIDATION_FAILED);
      await refused(vectors.query(a, 'c', { vector: [1, 0], topK: 1 }), ErrorCodes.VALIDATION_FAILED);
      await refused(vectors.upsert(a, 'c', [{ id: 'w', vector: [1, 0], metadata: {} }]), ErrorCodes.VALIDATION_FAILED);
    },
  },
  {
    name: 'kv and blobs: pages are filled with the tenant\'s own entries, and end when those end',
    async body({ storage: { kv, blobs }, a, b }) {
      for (const n of many) {
        await kv.set(a, 'n', early(n), n);
        await blobs.put(a, early(n), Uint8Array.of(n));
      }
      const keys = ['b1', 'b2', 'b3'];
      for (const key of keys) {
        await kv.set(b, 'n', key, key);
        await blobs.put(b, key, Uint8Array.of(1));
      }
      for (const list of [kv.list.bind(kv, b, 'n'), blobs.list.bind(blobs, b)]) {
        const first = await list({ limit: 2 });
        assert.deepEqual(first.items.map((item) => item.key), ['b1', 'b2']);
        assert.ok(first.cursor, 'one more is left');
        const second = await list({ limit: 2, cursor: first.cursor });
        assert.deepEqual([second.items.map((item) => item.key), second.cursor], [['b3'], undefined]);
        assert.equal((await list({ limit: 3 })).cursor, undefined, 'the rows of others do not promise another page');
      }
    },
  },
  {
    name: 'documents: pages are filled with the tenant\'s own documents, in every order',
    async body({ storage: { documents }, a, b }) {
      for (const n of many) await documents.put(a, 'c', early(n), { n: n % 2 ? -n : 1000 + n, kind: 'x' });
      for (const n of [1, 2, 3]) await documents.put(b, 'c', `b${n}`, { n, kind: 'x' });
      for (const [direction, ids] of [['asc', ['b1', 'b2', 'b3']], ['desc', ['b3', 'b2', 'b1']]] as const) {
        const query = { where: { kind: 'x' }, orderBy: { field: 'n', direction }, limit: 2 };
        assert.equal((await documents.query(b, 'c', query)).items.length, 2);
        assert.deepEqual((await allPages((cursor) => documents.query(b, 'c', { ...query, ...(cursor && { cursor }) }))).map((item) => item.id), ids);
      }
      const byId = await documents.query(b, 'c', { limit: 3 });
      assert.deepEqual([byId.items.map((item) => item.id), byId.cursor], [['b1', 'b2', 'b3'], undefined]);
    },
  },
  {
    name: 'events: a limited read returns the tenant\'s own events',
    async body({ storage: { events }, a, b }) {
      await events.append(a, 's', many.map((n) => ({ type: 'e', data: { n } })));
      await events.append(b, 's', [1, 2, 3, 4].map((n) => ({ type: 'e', data: { of: n } })));
      assert.deepEqual((await events.read(b, 's', { limit: 3 })).map((item) => item.data), [{ of: 1 }, { of: 2 }, { of: 3 }]);
      assert.deepEqual((await events.read(b, 's', { limit: 3, afterSequence: 3 })).map((item) => item.data), [{ of: 4 }]);
    },
  },
  {
    name: 'jobs: older jobs of another tenant do not use up the limit of a lease',
    async body({ storage: { jobs }, clock, a, b }) {
      for (const n of many) await jobs.enqueue(a, { queue: 'q', payload: { n } });
      clock.advance(1);
      const own = [await jobs.enqueue(b, { queue: 'q', payload: {} })];
      clock.advance(1);
      own.push(await jobs.enqueue(b, { queue: 'q', payload: {} }));
      const [first, ...others] = await jobs.lease(b, 'q', { ...LEASE, limit: 1 });
      assert.deepEqual([first?.id, others.length], [own[0], 0]);
      assert.deepEqual((await jobs.lease(b, 'q', { ...LEASE, limit: 5 })).map((job) => job.id), own.slice(1));
      assert.equal((await jobs.lease(a, 'q', { ...LEASE, limit: 100 })).length, MANY);
    },
  },
];
