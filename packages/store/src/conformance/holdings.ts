import assert from 'node:assert/strict';
import { ErrorCodes, type HoldingKind, type StoragePort, type TenantScope } from '@ameen/kernel';
import { allPages, refused, sampleTenant, type CaseDefinition } from './harness.js';

const KINDS: readonly HoldingKind[] = ['kv', 'documents', 'events', 'jobs', 'vectors'];
const names = (storage: StoragePort, scope: TenantScope, kind: HoldingKind): Promise<string[]> => allPages((cursor) => storage.holdings.list(scope, kind, cursor === undefined ? { limit: 1 } : { cursor, limit: 1 }));

/** One item in every part of the store, twice in the group `one` and once in `only-<tag>`. */
async function fill(storage: StoragePort, scope: TenantScope, tag: string): Promise<void> {
  for (const [group, id] of [['one', 'x'], ['one', 'y'], [`only-${tag}`, 'x']] as const) {
    await storage.kv.set(scope, group, id, tag);
    await storage.documents.put(scope, group, id, { tag });
    await storage.events.append(scope, group, [{ type: 'e', data: { tag } }]);
    await storage.jobs.enqueue(scope, { queue: group, payload: { tag } });
    await storage.vectors.upsert(scope, group, [{ id, vector: [1, 0], metadata: { tag } }]);
    await storage.blobs.put(scope, `${group}/${id}`, new Uint8Array(1));
  }
}

/** Belongs to the group `isolation`: removing a tenant filter must fail one of these. */
export const holdingIsolationCases: readonly CaseDefinition[] = [
  {
    name: 'holdings: a tenant is told the names of its own groups only, in order and page by page',
    async body({ storage, a, b }) {
      await fill(storage, a, 'a');
      await fill(storage, b, 'b');
      for (const kind of KINDS) {
        assert.deepEqual(await names(storage, a, kind), ['one', 'only-a'], kind);
        assert.deepEqual(await names(storage, b, kind), ['one', 'only-b'], kind);
        assert.deepEqual((await storage.holdings.list(b, kind, { prefix: 'only' })).items, ['only-b'], kind);
      }
    },
  },
  {
    name: 'holdings: erasing one tenant deletes all of it, its directory keys and its entry, and nothing of another',
    async body({ storage, platform, a, b, root }) {
      for (const [scope, tag] of [[a, 'a'], [b, 'b']] as const) {
        await fill(storage, scope, tag);
        await platform.tenants.put(root, sampleTenant(`tenant-${tag}`));
        await platform.directory.bind(root, 'host', `${tag}.example`, scope.tenantId);
      }
      for (const again of [1, 2]) {
        await platform.tenants.erase(root, a.tenantId);
        for (const kind of KINDS) {
          assert.deepEqual(await names(storage, a, kind), [], `${kind} ${again}`);
          assert.deepEqual(await names(storage, b, kind), ['one', 'only-b'], kind);
        }
        assert.deepEqual((await storage.blobs.list(a)).items, []);
        assert.equal((await storage.blobs.list(b)).items.length, 3);
        assert.deepEqual([await platform.tenants.get(root, a.tenantId), await platform.directory.resolve(root, 'host', 'a.example')], [undefined, undefined]);
        assert.equal((await platform.tenants.get(root, b.tenantId))?.tenant.id, 'tenant-b');
        assert.equal(await platform.directory.resolve(root, 'host', 'b.example'), 'tenant-b');
        assert.equal((await storage.kv.get(b, 'one', 'x'))?.value, 'b');
        assert.equal((await storage.events.read(b, 'one')).length, 2);
        assert.equal((await storage.vectors.query(b, 'one', { vector: [1, 0], topK: 5 })).length, 2);
      }
      // Nobody writes for it any more, until a tenant is made again under the id.
      await refused(() => storage.kv.set(a, 'one', 'x', 1), ErrorCodes.NOT_FOUND);
      await platform.tenants.put(root, sampleTenant('tenant-a'), { ifVersion: 0 });
      // What was erased is as if it had never been: streams and versions start again.
      assert.equal((await storage.vectors.query(a, 'one', { vector: [1, 0], topK: 5 })).length, 0);
      assert.deepEqual(await storage.events.bounds(a, 'one'), { last: 0, firstRetained: 1 });
      assert.equal(await storage.kv.set(a, 'one', 'x', 1, { ifVersion: 0 }), 1);
      // A vector collection may take another length, so its row is gone too.
      await storage.vectors.upsert(a, 'one', [{ id: 'x', vector: [1, 0, 0], metadata: {} }]);
    },
  },
];

export const holdingCases: readonly CaseDefinition[] = [
  {
    name: 'holdings: whatever still writes for a tenant that is erased is refused, in every part, and no key leads to it any more',
    async body({ storage, platform, a, b, root }) {
      await fill(storage, a, 'a');
      const lease = (await storage.jobs.lease(a, 'one', { workerId: 'w', leaseMs: 60_000, limit: 1 }))[0];
      assert.ok(lease);
      const { version } = await platform.tenants.put(root, sampleTenant('tenant-a')).then((written) => ({ version: written }));
      await refused(() => platform.tenants.erase(root, a.tenantId, { ifVersion: version + 1 }), ErrorCodes.CONFLICT);
      assert.equal((await storage.kv.get(a, 'one', 'x'))?.value, 'a', 'another tenant than the one that was looked at is not touched');
      await platform.tenants.erase(root, a.tenantId, { ifVersion: version });
      const late: Readonly<Record<string, () => Promise<unknown>>> = {
        kv: () => storage.kv.set(a, 'one', 'late', 1), document: () => storage.documents.put(a, 'one', 'late', {}), event: () => storage.events.append(a, 'one', [{ type: 'e', data: {} }]),
        job: () => storage.jobs.enqueue(a, { queue: 'one', payload: {} }), vector: () => storage.vectors.upsert(a, 'one', [{ id: 'late', vector: [1, 0], metadata: {} }]), blob: () => storage.blobs.put(a, 'late', new Uint8Array(1)),
        key: () => platform.directory.bind(root, 'host', 'late.example', a.tenantId),
      };
      for (const write of Object.values(late)) await refused(write, ErrorCodes.NOT_FOUND);
      for (const kind of KINDS) assert.deepEqual(await names(storage, a, kind), [], kind);
      assert.equal(await platform.directory.resolve(root, 'host', 'late.example'), undefined);
      await storage.kv.set(b, 'one', 'x', 'b');
      await platform.tenants.put(root, sampleTenant('tenant-a'), { ifVersion: 0 });
      for (const write of Object.values(late)) await write();
    },
  },
  {
    name: 'holdings: more than fits in one step is erased as well',
    async body({ storage, platform, a, root }) {
      const each = async (count: number, write: (index: number) => Promise<unknown>): Promise<void> => {
        for (let from = 0; from < count; from += 50) await Promise.all(Array.from({ length: Math.min(50, count - from) }, (_, index) => write(from + index)));
      };
      await each(620, (index) => storage.documents.put(a, 'many', String(index), {}));
      await each(45, (index) => storage.blobs.put(a, `many/${index}`, new Uint8Array(1)));
      await platform.tenants.erase(root, a.tenantId);
      assert.deepEqual([(await storage.documents.query(a, 'many')).items, (await storage.blobs.list(a)).items], [[], []]);
    },
  },
  {
    name: 'holdings: names keep any character, an expired entry holds no namespace, and a trimmed stream stays listed',
    async body({ storage, clock, a }) {
      await storage.kv.set(a, 'short', 'k', 1, { ttlMs: 1000 });
      await storage.kv.set(a, 'nul\u0000\u0001', 'k', 1);
      await storage.events.append(a, 's', [{ type: 'e', data: {} }]);
      await storage.events.trim(a, 's', 2);
      clock.advance(1000);
      assert.deepEqual(await names(storage, a, 'kv'), ['nul\u0000\u0001']);
      assert.deepEqual(await names(storage, a, 'events'), ['s']);
      await refused(() => storage.holdings.list(a, 'blobs' as HoldingKind), ErrorCodes.VALIDATION_FAILED);
      // A cursor continues the listing it came from.
      await storage.kv.set(a, 'z', 'k', 1);
      const { cursor } = await storage.holdings.list(a, 'kv', { limit: 1 });
      assert.ok(cursor);
      await refused(() => storage.holdings.list(a, 'events', { cursor }), ErrorCodes.VALIDATION_FAILED);
    },
  },
];
