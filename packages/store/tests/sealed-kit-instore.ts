/** Keys kept in the store itself, against somebody who can write rows, and at the end of a tenant. */
import assert from 'node:assert/strict';
import { ErrorCodes, cryptoRegistry, tenantScope, type AeadKey } from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import { FILLED, MARK, PLAN, close, fill, readAll, root, tenantOf, type Run } from './sealed-kit.js';

const deploymentKey = (kid: string): AeadKey => cryptoRegistry.generateSecretKey('aes-256-gcm', { kid });

export function inStoreHardCases(run: Run): void {
  run('keys in the store: a key that somebody wrote among the rows is refused and wraps nothing, and keys from a time without a key of the deployment are taken only when that is said', async (world) => {
    const wrapping = [deploymentKey('w1')];
    const sealing = { keys: { inStore: wrapping }, plan: PLAN };
    const [store, plain] = [await world.open({ sealing }), await world.open()];
    await store.platform.tenants.put(root, tenantOf('seal-a'));
    const scope = tenantScope('seal-a');
    await fill(store, scope);
    const listBefore = JSON.stringify((await plain.storage.kv.get(scope, 'store.keys', 'data'))?.value);
    // Whoever can write rows knows this key, and would open everything that is wrapped under it.
    const theirs = Buffer.from(new Uint8Array(32).fill(9)).toString('base64url');
    await plain.storage.kv.set(scope, 'store.keys', 'wrapping.2', { v: 1, tenant: 'seal-a', version: 2, key: theirs });
    const node = await world.open({ sealing });
    await refused(node.storage.kv.get(scope, 'notes', 'n1'), ErrorCodes.INTEGRITY_FAILED);
    await refused(node.storage.kv.set(scope, 'notes', 'late', MARK), ErrorCodes.INTEGRITY_FAILED);
    assert.equal(JSON.stringify((await plain.storage.kv.get(scope, 'store.keys', 'data'))?.value), listBefore, 'the keys of the data were wrapped again under the key that was planted');
    assert.equal((await world.rows()).includes(MARK), false);
    await plain.storage.kv.delete(scope, 'store.keys', 'wrapping.2');
    assert.deepEqual(await readAll(await world.open({ sealing }), scope), FILLED);

    // A deployment that had no key of its own kept the keys of its tenants as they are.
    const before = await world.open({ sealing: { keys: { inStore: [] }, plan: PLAN } });
    await before.platform.tenants.put(root, tenantOf('seal-b'));
    const other = tenantScope('seal-b');
    await fill(before, other);
    assert.equal(typeof ((await plain.storage.kv.get(other, 'store.keys', 'wrapping.1'))?.value as { key?: string }).key, 'string');
    await refused((await world.open({ sealing })).storage.kv.get(other, 'notes', 'n1'), ErrorCodes.INTEGRITY_FAILED);
    const adopting = await world.open({ sealing: { keys: { inStore: wrapping, adoptUnsealed: true }, plan: PLAN } });
    assert.deepEqual(await readAll(adopting, other), FILLED);
    const kept = (await plain.storage.kv.get(other, 'store.keys', 'wrapping.1'))?.value as { key?: string; sealed?: object };
    assert.deepEqual([kept.key, typeof kept.sealed], [undefined, 'object'], 'the key was not sealed when it was adopted');
    assert.deepEqual(await readAll(await world.open({ sealing }), other), FILLED);
    await world.end();
  });

  run('keys in the store: an erasure that stops at the first row has destroyed the keys already, and a node that starts then opens nothing', async (world) => {
    const sealing = { keys: { inStore: [deploymentKey('w1')] }, plan: PLAN };
    const [store, plain] = [await world.open({ sealing }), await world.open()];
    await store.platform.tenants.put(root, tenantOf('seal-a'));
    await store.platform.tenants.put(root, tenantOf('seal-b'));
    const [scope, other] = [tenantScope('seal-a'), tenantScope('seal-b')];
    await fill(store, scope);
    await fill(store, other);
    await world.breakErasure();
    await assert.rejects(store.platform.tenants.erase(root, scope.tenantId));
    assert.notEqual(await plain.storage.kv.get(scope, 'notes', 'n1'), undefined, 'the erasure did not stop where this test stops it');
    assert.deepEqual((await plain.storage.kv.list(scope, 'store.keys')).items, [], 'a key of the tenant outlived the step that destroys it');
    assert.equal((await plain.storage.kv.list(other, 'store.keys')).items.length, 2, 'the keys of the next tenant');
    const fresh = await world.open({ sealing });
    // No key is left for it, and none is made for a tenant that is being erased.
    await refused(fresh.storage.kv.get(scope, 'notes', 'n1'), ErrorCodes.NOT_FOUND);
    assert.deepEqual(await readAll(fresh, other), FILLED);
    await close(store, plain, fresh);
  });
}
