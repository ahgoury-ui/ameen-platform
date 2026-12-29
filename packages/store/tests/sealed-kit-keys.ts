/** The keys behind sealing: new ones, two nodes, a stop half-way, and keys that are kept in the store itself. */
import assert from 'node:assert/strict';
import { ErrorCodes, PlatformError, createManualClock, cryptoRegistry, tenantScope, type AeadKey, type KeyServicePort, type TenantScope } from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import type { StoreAdapter } from '../src/index.js';
import { FILLED, MARK, PLAN, begin, close, fill, readAll, root, sealingOf, tenantOf, testKeys, type Run } from './sealed-kit.js';

export function rotationCases(run: Run): void {
  const DAY = 86_400_000;
  const keyOf = async (plain: StoreAdapter, scope: TenantScope, namespace: string, key: string): Promise<string> => ((await plain.storage.kv.get(scope, namespace, key))?.value as { $sealed: { kid: string } }).$sealed.kid;
  const listOf = async (plain: StoreAdapter, scope: TenantScope): Promise<{ current: string; keys: Record<string, { wrapped: { by: string } }> }> => (await plain.storage.kv.get(scope, 'store.keys', 'data'))?.value as never;

  run('a new data key by age and on request: what is there stays readable and moves when it is written', async (world) => {
    const keys = testKeys();
    const clock = createManualClock(Date.parse('2026-01-01T00:00:00Z'));
    const { store, plain, scope } = await begin(world, 'seal-a', keys, { clock, rotateAfterMs: 90 * DAY });
    await fill(store, scope);
    clock.advance(89 * DAY);
    await store.storage.kv.set(scope, 'notes', 'early', 'x');
    assert.equal(await keyOf(plain, scope, 'notes', 'early'), 'data-1s');
    clock.advance(DAY);
    await store.storage.kv.set(scope, 'notes', 'late', 'x');
    assert.equal(await keyOf(plain, scope, 'notes', 'late'), 'data-2s');
    assert.equal(await keyOf(plain, scope, 'notes', 'n1'), 'data-1s', 'everything was written again at once');
    assert.deepEqual(await readAll(store, scope), FILLED);
    await store.storage.kv.set(scope, 'notes', 'n1', { text: MARK });
    assert.equal(await keyOf(plain, scope, 'notes', 'n1'), 'data-2s');
    await store.keys?.rotate(scope);
    await store.storage.kv.set(scope, 'notes', 'asked', 'x');
    assert.equal(await keyOf(plain, scope, 'notes', 'asked'), 'data-3s');
    assert.deepEqual(await readAll(store, scope), FILLED);
    await close(store, plain);
  });

  run('a new wrapping key: each node wraps the data keys again when it next loads them, and reads all the while', async (world) => {
    const keys = testKeys();
    const clock = createManualClock(Date.parse('2026-01-01T00:00:00Z'));
    const { store, plain, scope } = await begin(world, 'seal-a', keys, { clock });
    const second = await world.open({ sealing: sealingOf(keys), clock });
    await fill(store, scope);
    assert.deepEqual(await readAll(second, scope), FILLED);
    await keys.service.rotate(root, scope.tenantId);
    // Before any node has noticed: the earlier version goes on opening.
    assert.deepEqual(await readAll(second, scope), FILLED);
    assert.equal((await listOf(plain, scope)).keys['data-1s']?.wrapped.by, 'local:1');
    clock.advance(31_000);
    assert.deepEqual(await Promise.all([readAll(store, scope), readAll(second, scope)]), [FILLED, FILLED]);
    assert.equal((await listOf(plain, scope)).keys['data-1s']?.wrapped.by, 'local:2');
    await store.storage.kv.set(scope, 'notes', 'after', 'x');
    assert.equal((await second.storage.kv.get(scope, 'notes', 'after'))?.value, 'x');
    await close(store, plain, second);
  });

  run('two nodes at once make one list of keys, and each reads what the other wrote', async (world) => {
    const keys = testKeys();
    const clock = createManualClock(Date.parse('2026-01-01T00:00:00Z'));
    const { store, plain, scope } = await begin(world, 'seal-a', keys, { clock, rotateAfterMs: 90 * DAY });
    const second = await world.open({ sealing: sealingOf(keys, { rotateAfterMs: 90 * DAY }), clock });
    // The first key of all, from both at once.
    await Promise.all([store.storage.kv.set(scope, 'notes', 'one', 1), second.storage.kv.set(scope, 'notes', 'two', 2)]);
    assert.deepEqual([(await second.storage.kv.get(scope, 'notes', 'one'))?.value, (await store.storage.kv.get(scope, 'notes', 'two'))?.value], [1, 2]);
    assert.deepEqual(Object.keys((await listOf(plain, scope)).keys), ['data-1s']);
    // And the next one, when both find the key too old at the same moment.
    clock.advance(91 * DAY);
    await Promise.all([store.storage.kv.set(scope, 'notes', 'three', 3), second.storage.kv.set(scope, 'notes', 'four', 4)]);
    assert.deepEqual([(await second.storage.kv.get(scope, 'notes', 'three'))?.value, (await store.storage.kv.get(scope, 'notes', 'four'))?.value, (await store.storage.kv.get(scope, 'notes', 'one'))?.value], [3, 4, 1]);
    assert.deepEqual(Object.keys((await listOf(plain, scope)).keys), ['data-1s', 'data-2s']);
    await close(store, plain, second);
  });

  run('a stop half-way through a new key leaves the old list whole, and the next try makes the key', async (world) => {
    const keys = testKeys();
    const clock = createManualClock(Date.parse('2026-01-01T00:00:00Z'));
    const failures: unknown[] = [];
    const { store, plain, scope } = await begin(world, 'seal-a', keys, { clock, rotateAfterMs: 90 * DAY });
    await fill(store, scope);
    clock.advance(91 * DAY);
    // The key service wraps the new key and then is away: the list in the store is never written.
    const wrap = keys.service.wrap;
    (keys.service as { wrap: KeyServicePort['wrap'] }).wrap = async (...args) => {
      await wrap(...args);
      throw new PlatformError(ErrorCodes.UNAVAILABLE, 'stopped');
    };
    const stopped = await world.open({ sealing: sealingOf(keys, { rotateAfterMs: 90 * DAY }), clock, onError: (error) => failures.push(error) });
    await stopped.storage.kv.set(scope, 'notes', 'meanwhile', 'x');
    assert.equal(await keyOf(plain, scope, 'notes', 'meanwhile'), 'data-1s');
    assert.deepEqual([failures.length, (await listOf(plain, scope)).current], [1, 'data-1s']);
    await refused(async () => (stopped.keys as NonNullable<StoreAdapter['keys']>).rotate(scope), ErrorCodes.UNAVAILABLE);
    (keys.service as { wrap: KeyServicePort['wrap'] }).wrap = wrap;
    clock.advance(31_000);
    await stopped.storage.kv.set(scope, 'notes', 'then', 'x');
    assert.equal(await keyOf(plain, scope, 'notes', 'then'), 'data-2s');
    assert.deepEqual(await readAll(stopped, scope), FILLED);
    await close(store, plain, stopped);
  });

  run('a name made under the key of a tenant is the same after new keys and on another node, is another in the next tenant, and cannot be made again once the tenant is erased', async (world) => {
    const keys = testKeys();
    const clock = createManualClock(Date.parse('2026-01-01T00:00:00Z'));
    const { store, plain, scope } = await begin(world, 'seal-a', keys, { clock, rotateAfterMs: 90 * DAY });
    await store.platform.tenants.put(root, tenantOf('seal-b'));
    const name = async (from: StoreAdapter, of: TenantScope, text = 'cust-7'): Promise<string> => (await from.keys?.digest(of, 'persons', text)) ?? '';
    const first = await name(store, scope);
    assert.match(first, /^hmac-sha-256:.{20,}$/);
    assert.notEqual(first, `sha-256:${cryptoRegistry.hash('sha-256', 'cust-7').value}`);
    assert.notEqual(await name(store, scope, 'cust-8'), first);
    assert.notEqual(await name(store, tenantScope('seal-b')), first, 'the next tenant has a key of its own');
    assert.equal((await world.rows()).includes(first.split(':')[1] ?? first), false, 'making a name writes it nowhere');
    clock.advance(91 * DAY);
    await store.keys?.rotate(scope);
    await keys.service.rotate(root, scope.tenantId);
    clock.advance(31_000);
    const second = await world.open({ sealing: sealingOf(keys, { rotateAfterMs: 90 * DAY }), clock });
    assert.deepEqual([await name(store, scope), await name(second, scope)], [first, first]);
    keys.away = true;
    const cold = await world.open({ sealing: sealingOf(keys), clock });
    await refused(name(cold, scope), ErrorCodes.UNAVAILABLE);
    keys.away = false;
    await store.platform.tenants.erase(root, scope.tenantId);
    await refused(name(store, scope), ErrorCodes.NOT_FOUND);
    await store.platform.tenants.put(root, tenantOf('seal-a'));
    assert.notEqual(await name(store, scope), first, 'a tenant made again under the id has other keys');
    await close(store, plain, second, cold);
  });
}

/** The wrapping keys of tenants kept among their own rows: for a deployment whose nodes share nothing but the database. */
export function inStoreCases(run: Run): void {
  const deploymentKey = (kid: string): AeadKey => cryptoRegistry.generateSecretKey('aes-256-gcm', { kid });
  const printed = (key: AeadKey): string[] => (['base64url', 'base64', 'hex'] as const).map((form) => Buffer.from(cryptoRegistry.exportSecretKey(key)).toString(form));

  run('keys in the store: two nodes share them, no row holds a key or readable text, and a newer key of the deployment takes the older one\'s place', async (world) => {
    const [old, next] = [deploymentKey('w1'), deploymentKey('w2')];
    const [store, second, plain] = [await world.open({ sealing: { keys: { inStore: [old] }, plan: PLAN } }), await world.open({ sealing: { keys: { inStore: [old] }, plan: PLAN } }), await world.open()];
    await store.platform.tenants.put(root, tenantOf('seal-a'));
    const scope = tenantScope('seal-a');
    await Promise.all([fill(store, scope), second.storage.kv.set(scope, 'notes', 'two', 2)]);
    assert.deepEqual([await readAll(second, scope), (await store.storage.kv.get(scope, 'notes', 'two'))?.value], [FILLED, 2]);
    const rows = await world.rows();
    assert.equal(rows.includes(MARK), false);
    for (const text of [...printed(old), ...printed(next)]) assert.equal(rows.includes(text), false, 'a key of the deployment is in a row');
    assert.deepEqual((await store.storage.holdings.list(scope, 'kv')).items.includes('store.keys'), false);
    // Another deployment's key opens nothing; the new one in front does, and afterwards alone.
    const stranger = await world.open({ sealing: { keys: { inStore: [deploymentKey('w1')] }, plan: PLAN } });
    await refused(stranger.storage.kv.get(scope, 'notes', 'n1'), ErrorCodes.INTEGRITY_FAILED);
    const both = await world.open({ sealing: { keys: { inStore: [next, old] }, plan: PLAN } });
    assert.deepEqual(await readAll(both, scope), FILLED);
    const alone = await world.open({ sealing: { keys: { inStore: [next] }, plan: PLAN } });
    assert.deepEqual(await readAll(alone, scope), FILLED);
    await close(store, second, plain, stranger, both, alone);
  });

  run('keys in the store: an erased tenant is gone with its keys, and is made again with new ones; an earlier backup of the database opens it again, which is the price that is said', async (world) => {
    const wrapping = [deploymentKey('w1')];
    const sealing = { keys: { inStore: wrapping }, plan: PLAN };
    const [store, plain] = [await world.open({ sealing }), await world.open()];
    await store.platform.tenants.put(root, tenantOf('seal-a'));
    const scope = tenantScope('seal-a');
    await fill(store, scope);
    assert.notEqual(await plain.storage.kv.get(scope, 'store.keys', 'wrapping.1'), undefined);
    const backup = await world.backup();
    await store.platform.tenants.erase(root, scope.tenantId);
    assert.equal(await plain.storage.kv.get(scope, 'store.keys', 'wrapping.1'), undefined);
    assert.equal(await plain.storage.kv.get(scope, 'store.keys', 'data'), undefined);
    await store.platform.tenants.put(root, tenantOf('seal-a'));
    await store.storage.kv.set(scope, 'notes', 'n1', 'again');
    assert.equal((await store.storage.kv.get(scope, 'notes', 'n1'))?.value, 'again');
    await close(store, plain);
    await backup.restore();
    const restored = await world.open({ sealing });
    assert.deepEqual(await readAll(restored, scope), FILLED, 'the guide says a backup of the database opens again: if that is no longer so, say so there');
    // Without the key of the deployment the backup is as closed as any.
    const without = await world.open({ sealing: { keys: { inStore: [deploymentKey('w1')] }, plan: PLAN } });
    await refused(without.storage.kv.get(scope, 'notes', 'n1'), ErrorCodes.INTEGRITY_FAILED);
    assert.equal((await world.rows()).includes(MARK), false);
    await close(restored, without);
  });
}

