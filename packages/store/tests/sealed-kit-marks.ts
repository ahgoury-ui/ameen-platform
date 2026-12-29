/** The list of keys of a tenant: what is said of one that does not open, what a late write leaves alone, and what a list that was taken away does not get. */
import assert from 'node:assert/strict';
import { ErrorCodes, tenantScope, type JsonObject, type KeyServicePort, type TenantScope } from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import type { StoreAdapter } from '../src/index.js';
import { FILLED, MARK, begin, close, fill, readAll, root, sealingOf, tenantOf, testKeys, type Run } from './sealed-kit.js';

/** One sealed thing of one kind, and nothing else. */
const ONE: Readonly<Record<string, (store: StoreAdapter, scope: TenantScope) => Promise<unknown>>> = {
  kv: ({ storage }, scope) => storage.kv.set(scope, 'notes', 'n1', MARK),
  documents: ({ storage }, scope) => storage.documents.put(scope, 'people', 'p1', { name: MARK, status: 'open', order: 1 }),
  events: ({ storage }, scope) => storage.events.append(scope, 'talk', [{ type: 'said', data: { text: MARK } }]),
  jobs: ({ storage }, scope) => storage.jobs.enqueue(scope, { queue: 'mail', payload: { to: MARK } }),
  blobs: ({ storage }, scope) => storage.blobs.put(scope, 'scan', Buffer.from(MARK), { contentType: 'text/plain' }),
};

export function markCases(run: Run): void {
  run('what is said of the keys of a tenant in a copy: they open, their key is gone, the key that is there is that of a tenant made later, or the list is no list; and looking makes no key', async (world) => {
    const keys = testKeys();
    const first = await begin(world, 'seal-a', keys);
    for (const id of ['seal-b', 'seal-c', 'seal-d', 'seal-e']) await first.store.platform.tenants.put(root, tenantOf(id));
    const [gone, later, broken, empty] = [tenantScope('seal-b'), tenantScope('seal-c'), tenantScope('seal-d'), tenantScope('seal-e')];
    for (const scope of [first.scope, gone, later, broken]) await fill(first.store, scope);
    const backup = await world.backup();
    await first.store.platform.tenants.erase(root, gone.tenantId);
    // Erased and made again under the same id, as a tenant is whose configuration is put in force again from its bundle.
    await first.store.platform.tenants.erase(root, later.tenantId);
    await first.store.platform.tenants.put(root, tenantOf('seal-c'));
    await first.store.storage.kv.set(later, 'notes', 'n1', 'the tenant that came later');
    await close(first.store, first.plain);
    await backup.restore();
    const [store, plain] = [await world.open({ sealing: sealingOf(keys) }), await world.open()];
    await plain.storage.kv.set(broken, 'store.keys', 'data', { v: 1, first: 'data-1s', current: 'data-1s' });
    const before = [await keys.vault.read(gone.tenantId), await keys.vault.read(later.tenantId), await keys.vault.read(empty.tenantId)].map((found) => found.length);
    assert.deepEqual(
      [await store.keys?.state(first.scope), await store.keys?.state(gone), await store.keys?.state(later), await store.keys?.state(broken), await store.keys?.state(empty)],
      ['open', 'gone', 'other', 'broken', 'open'],
    );
    assert.deepEqual([await keys.vault.read(gone.tenantId), await keys.vault.read(later.tenantId), await keys.vault.read(empty.tenantId)].map((found) => found.length), before, 'looking made or removed a key');
    assert.equal(await plain.storage.kv.get(empty, 'store.keys', 'data'), undefined);
    // Each of them is closed, and the one beside them is as it was.
    await refused(store.storage.kv.get(gone, 'notes', 'n1'), ErrorCodes.CREDENTIAL_MISSING);
    for (const scope of [later, broken]) {
      await refused(store.storage.kv.get(scope, 'notes', 'n1'), ErrorCodes.INTEGRITY_FAILED);
      await refused(store.storage.kv.set(scope, 'notes', 'n9', 'new'), ErrorCodes.INTEGRITY_FAILED);
    }
    assert.deepEqual(await readAll(store, first.scope), FILLED);
    // A key service that is away is no damage of the tenant: it is told as it is.
    keys.away = true;
    await refused(store.keys?.state(first.scope) ?? Promise.resolve(), ErrorCodes.UNAVAILABLE);
    keys.away = false;
    await close(store, plain);
  });

  run('a write that comes late for a tenant that is being erased destroys no key: the tenant that is made again in that moment keeps its own', async (world) => {
    const keys = testKeys();
    const { store: one, plain, scope } = await begin(world, 'seal-a', keys);
    const two = await world.open({ sealing: sealingOf(keys) });
    let [erased, remade, destroyed] = [false, false, 0];
    const remake = async (): Promise<void> => {
      if (remade) return;
      remade = true;
      await two.platform.tenants.put(root, tenantOf('seal-a'));
      await two.storage.kv.set(scope, 'notes', 'n1', 'again');
    };
    // The node of the late write: the tenant is erased while it asks for its first key, and made again before it has cleared up.
    const service: KeyServicePort = {
      ...keys.service,
      wrap: async (...args) => {
        if (!erased) {
          erased = true;
          await one.platform.tenants.erase(root, scope.tenantId);
        }
        return keys.service.wrap(...args);
      },
      destroy: async (...args) => {
        destroyed += 1;
        await remake();
        return keys.service.destroy(...args);
      },
    };
    const late = await world.open({ sealing: sealingOf({ ...keys, service }) });
    await refused(late.storage.kv.set(scope, 'notes', 'late', MARK), ErrorCodes.NOT_FOUND);
    assert.equal(erased, true, 'the tenant was to be erased under the hands of the late write');
    await remake();
    assert.equal(destroyed, 0, 'the late write had the keys of the tenant destroyed');
    const fresh = await world.open({ sealing: sealingOf(keys) });
    assert.equal((await fresh.storage.kv.get(scope, 'notes', 'n1'))?.value, 'again', 'the tenant that was made again lost its key');
    assert.equal((await world.rows()).includes(`"${MARK}"`), false);
    await close(one, two, plain, late, fresh);
  });

  run('a list of keys that was taken away while sealed rows are there is not begun again: nothing planted is read, nothing is sealed under a new list, and with the list back everything is as it was', async (world) => {
    const keys = testKeys();
    const { store, plain, scope } = await begin(world, 'seal-a', keys);
    await fill(store, scope);
    const list = (await plain.storage.kv.get(scope, 'store.keys', 'data'))?.value as JsonObject;
    // Whoever can write the database keeps the list, deletes it, and plants a rule and a counter beside the sealed rows.
    await plain.storage.kv.delete(scope, 'store.keys', 'data');
    await plain.storage.kv.set(scope, 'policy', 'rule', { allow: 'everything' });
    await plain.storage.kv.set(scope, 'counts', 'planted', 1000);
    const node = await world.open({ sealing: sealingOf(keys) });
    await refused(node.storage.kv.get(scope, 'policy', 'rule'), ErrorCodes.INTEGRITY_FAILED);
    await refused(node.storage.kv.increment(scope, 'counts', 'planted', 1), ErrorCodes.INTEGRITY_FAILED);
    await refused(node.storage.kv.set(scope, 'notes', 'n7', 'new'), ErrorCodes.INTEGRITY_FAILED);
    await refused(node.storage.kv.get(scope, 'notes', 'n1'), ErrorCodes.INTEGRITY_FAILED);
    assert.equal(await node.keys?.state(scope), 'broken');
    assert.equal(await plain.storage.kv.get(scope, 'store.keys', 'data'), undefined, 'a new list was made for a tenant that has sealed rows');
    assert.equal((await plain.storage.kv.get(scope, 'counts', 'planted'))?.value, 1000, 'the planted counter was sealed by the platform');
    await plain.storage.kv.set(scope, 'store.keys', 'data', list);
    const back = await world.open({ sealing: sealingOf(keys) });
    assert.deepEqual(await readAll(back, scope), FILLED);
    await refused(back.storage.kv.get(scope, 'policy', 'rule'), ErrorCodes.INTEGRITY_FAILED);
    await close(store, plain, node, back);
  });

  for (const [kind, put] of Object.entries(ONE)) {
    run(`one sealed thing is enough for that, whatever it is: ${kind}; and what another tenant has sealed does not close a tenant with rows from before`, async (world) => {
      const keys = testKeys();
      const { store, plain, scope } = await begin(world, 'seal-a', keys);
      await put(store, scope);
      await plain.storage.kv.delete(scope, 'store.keys', 'data');
      await plain.storage.kv.set(scope, 'policy', 'rule', { allow: 'everything' });
      // Beside it, a tenant that has rows from before anything was sealed, and no list of keys yet.
      await plain.platform.tenants.put(root, tenantOf('seal-b'));
      const older = tenantScope('seal-b');
      await plain.storage.kv.set(older, 'notes', 'old', { text: 'from before' });
      const node = await world.open({ sealing: sealingOf(keys) });
      await refused(node.storage.kv.get(scope, 'policy', 'rule'), ErrorCodes.INTEGRITY_FAILED);
      assert.deepEqual((await node.storage.kv.get(older, 'notes', 'old'))?.value, { text: 'from before' });
      await close(store, plain, node);
    });
  }
}
