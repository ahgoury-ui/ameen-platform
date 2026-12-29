/** Several nodes and a key service that is slow or away: what one node made, the next one opens at once, and nobody waits in a row. */
import assert from 'node:assert/strict';
import { ErrorCodes, PlatformError, createManualClock, tenantScope, type JsonObject, type KeyServicePort } from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import { FILLED, MARK, begin, close, fill, readAll, root, sealingOf, tenantOf, testKeys, type Keys, type Run } from './sealed-kit.js';

const DAY = 86_400_000;
/** The same keys behind a service that counts how often it is asked to open one, and can be slow. */
function counted(keys: Keys, slowMs = 0): { readonly keys: Keys; readonly asked: { unwraps: number } } {
  const asked = { unwraps: 0 };
  const service: KeyServicePort = { ...keys.service, unwrap: async (scope, use, wrapped) => {
    asked.unwraps += 1;
    if (slowMs > 0) await new Promise((resolve) => setTimeout(resolve, slowMs));
    return keys.service.unwrap(scope, use, wrapped);
  } };
  return { keys: { ...keys, service }, asked };
}

export function nodeCases(run: Run): void {
  run('a key that one node made opens on the next at once: reading, counting, writing over, events, a job and a blob, with no call refused', async (world) => {
    const keys = testKeys();
    const clock = createManualClock(Date.parse('2026-01-01T00:00:00Z'));
    const { store: one, plain, scope } = await begin(world, 'seal-a', keys, { clock, rotateAfterMs: 90 * DAY });
    const two = await world.open({ sealing: sealingOf(keys, { rotateAfterMs: 90 * DAY }), clock });
    await fill(one, scope);
    assert.deepEqual(await readAll(two, scope), FILLED);
    // The second node has the keys of a moment ago; the first makes a new one and writes everything with it.
    await one.keys?.rotate(scope);
    await one.storage.kv.set(scope, 'notes', 'n1', { text: MARK });
    await one.storage.kv.increment(scope, 'counts', 'c2', 1);
    await one.storage.documents.put(scope, 'people', 'p1', { name: MARK, status: 'open', order: 1 });
    await one.storage.events.append(scope, 'later', [{ type: 'said', data: { text: MARK } }]);
    await one.storage.blobs.put(scope, 'scan', Buffer.from(`%PDF ${MARK}`), { contentType: 'application/pdf' });
    const jobId = await one.storage.jobs.enqueue(scope, { queue: 'post', payload: { to: MARK }, maxAttempts: 2 });
    assert.equal(((await plain.storage.kv.get(scope, 'notes', 'n1'))?.value as { $sealed: { kid: string } }).$sealed.kid, 'data-2s');

    assert.equal(await two.storage.kv.increment(scope, 'counts', 'c2', 1), 2, 'a counter the other node began');
    assert.deepEqual((await two.storage.events.read(scope, 'later', { limit: 10 })).map((event) => event.data), [{ text: MARK }]);
    const leased = await two.storage.jobs.lease(scope, 'post', { workerId: 'w', leaseMs: 60_000 });
    assert.deepEqual(leased.map((job) => [job.id, job.payload, job.attempts]), [[jobId, { to: MARK }, 1]], 'the job was delivered at the first try');
    assert.deepEqual((await two.storage.kv.list(scope, 'notes')).items.map((item) => item.value), [{ text: MARK }]);
    assert.deepEqual((await two.storage.documents.query(scope, 'people', { where: { status: 'open' } })).items.map((item) => item.value), [{ name: MARK, status: 'open', order: 1 }]);
    assert.deepEqual(await readAll(two, scope), FILLED);
    // Writing over what the other node sealed opens it inside the write.
    await one.keys?.rotate(scope);
    await one.storage.kv.set(scope, 'notes', 'n2', 'first');
    assert.equal(typeof (await two.storage.kv.set(scope, 'notes', 'n2', 'second', { ifVersion: 1 })), 'number');
    assert.equal((await one.storage.kv.get(scope, 'notes', 'n2'))?.value, 'second');
    await close(one, two, plain);
  });

  run('no key is made for a tenant that is gone, by a write that comes late; and a node that makes a tenant again begins with its new keys', async (world) => {
    const keys = testKeys();
    const { store: one, plain, scope } = await begin(world, 'seal-a', keys);
    const two = await world.open({ sealing: sealingOf(keys) });
    await fill(one, scope);
    assert.deepEqual(await readAll(two, scope), FILLED);
    await one.platform.tenants.erase(root, scope.tenantId);
    // The second node still holds the keys of a moment ago. A write that comes late makes no key again.
    await assert.rejects(two.storage.kv.set(scope, 'notes', 'late', MARK));
    await assert.rejects(one.storage.kv.set(scope, 'notes', 'late', MARK));
    assert.deepEqual(await keys.vault.read(scope.tenantId), [], 'a key of the erased tenant is there again');
    await two.platform.tenants.put(root, tenantOf('seal-a'));
    await two.storage.kv.set(scope, 'notes', 'n1', 'again');
    assert.equal((await one.storage.kv.get(scope, 'notes', 'n1'))?.value, 'again', 'the tenant that was made again was written with the keys of the one before');
    assert.equal((await keys.vault.read(scope.tenantId)).length, 1);
    await close(one, two, plain);
  });

  run('a tenant whose first row was sealed takes no row that is not: what somebody wrote into the database is refused, of every kind, also after a new key; a tenant with rows from before goes on reading them', async (world) => {
    const keys = testKeys();
    const { store, plain, scope } = await begin(world, 'seal-a', keys);
    await fill(store, scope);
    // Whoever can write rows puts a rule, a consent, a record there.
    await plain.storage.kv.set(scope, 'policy', 'rule', { allow: 'everything' });
    await plain.storage.documents.put(scope, 'people', 'p2', { name: 'planted', status: 'open', order: 2 });
    await plain.storage.events.append(scope, 'planted', [{ type: 'said', data: { text: 'planted' } }]);
    const jobId = await plain.storage.jobs.enqueue(scope, { queue: 'planted', payload: { to: 'planted' } });
    await plain.storage.blobs.put(scope, 'planted', Buffer.from('planted'), { contentType: 'text/plain' });
    // One after the other: each is begun when the one before was answered.
    const reads = (from: typeof store): (() => Promise<unknown>)[] => [
      () => from.storage.kv.get(scope, 'policy', 'rule'), () => from.storage.kv.list(scope, 'policy'), () => from.storage.documents.get(scope, 'people', 'p2'),
      () => from.storage.documents.query(scope, 'people', { where: { status: 'open' } }), () => from.storage.events.read(scope, 'planted', { limit: 10 }),
      () => from.storage.jobs.get(scope, jobId), () => from.storage.blobs.get(scope, 'planted'),
    ];
    for (const read of reads(store)) await refused(read(), ErrorCodes.INTEGRITY_FAILED);
    // Nor does it help to write the list of keys over, so that it looks like that of a tenant with rows from before: the name of a key is part of what the key service opens.
    const list = (await plain.storage.kv.get(scope, 'store.keys', 'data'))?.value as { keys: Record<string, JsonObject> };
    await plain.storage.kv.set(scope, 'store.keys', 'data', { ...list, first: 'data-1', current: 'data-1', keys: { 'data-1': list.keys['data-1s'] as JsonObject } });
    const fooled = await world.open({ sealing: sealingOf(keys) });
    for (const read of [...reads(fooled), () => fooled.storage.kv.get(scope, 'notes', 'n1')]) await refused(read(), ErrorCodes.INTEGRITY_FAILED);
    await plain.storage.kv.set(scope, 'store.keys', 'data', list);
    await store.keys?.rotate(scope);
    const later = await world.open({ sealing: sealingOf(keys) });
    for (const read of reads(later)) await refused(read(), ErrorCodes.INTEGRITY_FAILED);
    assert.deepEqual(await readAll(later, scope), FILLED);
    // It can be taken away, and the place written again.
    await later.storage.kv.delete(scope, 'policy', 'rule');
    await later.storage.kv.set(scope, 'policy', 'rule', { allow: 'nothing' });
    assert.deepEqual((await later.storage.kv.get(scope, 'policy', 'rule'))?.value, { allow: 'nothing' });

    // A tenant that had rows before anything was sealed: they are read, and so is what is planted beside them, which is the limit the guide names.
    await plain.platform.tenants.put(root, tenantOf('seal-b'));
    const older = tenantScope('seal-b');
    await plain.storage.kv.set(older, 'notes', 'old', { text: 'from before' });
    assert.deepEqual((await later.storage.kv.get(older, 'notes', 'old'))?.value, { text: 'from before' });
    await later.storage.kv.set(older, 'notes', 'new', MARK);
    await plain.storage.kv.set(older, 'policy', 'rule', { allow: 'everything' });
    assert.deepEqual((await later.storage.kv.get(older, 'policy', 'rule'))?.value, { allow: 'everything' });
    await close(store, plain, later, fooled);
  });

  run('a row that names a key nobody made costs one look at the list of keys, not one for each time it is read', async (world) => {
    const { keys, asked } = counted(testKeys());
    const clock = createManualClock(Date.parse('2026-01-01T00:00:00Z'));
    const { store, plain, scope } = await begin(world, 'seal-a', keys, { clock });
    await fill(store, scope);
    const sealed = (await plain.storage.kv.get(scope, 'notes', 'n1'))?.value as { $sealed: { kid: string } };
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await plain.storage.kv.set(scope, 'planted', `p${n}`, { $sealed: { ...sealed.$sealed, kid: `data-9${n}` } });
    const before = asked.unwraps;
    for (let times = 0; times < 20; times += 1) await refused(store.storage.kv.get(scope, 'planted', 'p1'), ErrorCodes.CREDENTIAL_MISSING);
    assert.equal(asked.unwraps - before, 1, 'the list was read again for every reading of the row');
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await refused(store.storage.kv.get(scope, 'planted', `p${n}`), ErrorCodes.CREDENTIAL_MISSING);
    assert.ok(asked.unwraps - before <= 4, `many made-up names of keys: ${asked.unwraps - before} looks at the list`);
    assert.deepEqual(await readAll(store, scope), FILLED);
    await close(store, plain);
  });

  run('a key service that fails or does not answer: all who wait are told at once, nobody is asked for longer than the time that is set, and it is asked again afterwards', async (world) => {
    const base = testKeys();
    const first = await begin(world, 'seal-a', base);
    await fill(first.store, first.scope);
    const { keys, asked } = counted(base, 100);
    const node = await world.open({ sealing: sealingOf(keys) });
    base.away = true;
    const started = Date.now();
    const answers = await Promise.allSettled(Array.from({ length: 30 }, () => node.storage.kv.get(first.scope, 'notes', 'n1')));
    assert.deepEqual([...new Set(answers.map((answer) => (answer.status === 'rejected' && answer.reason instanceof PlatformError ? answer.reason.code : 'answered')))], [ErrorCodes.UNAVAILABLE]);
    assert.equal(asked.unwraps, 1, 'each of those who waited asked the key service again');
    assert.ok(Date.now() - started < 1500, `they waited ${Date.now() - started} ms`);
    base.away = false;
    assert.deepEqual(await readAll(node, first.scope), FILLED);

    // One that never answers.
    const silent: KeyServicePort = { ...base.service, unwrap: () => new Promise(() => undefined) };
    const waiting = await world.open({ sealing: sealingOf({ ...base, service: silent }, { keyServiceTimeoutMs: 150 }) });
    const since = Date.now();
    await refused(waiting.storage.kv.get(first.scope, 'notes', 'n1'), ErrorCodes.UNAVAILABLE);
    assert.ok(Date.now() - since < 2000);
    await first.store.platform.tenants.put(root, tenantOf('seal-b'));
    await refused(waiting.storage.kv.set(tenantScope('seal-b'), 'notes', 'n1', MARK), ErrorCodes.UNAVAILABLE);
    assert.equal((await world.rows()).includes(`"${MARK}"`), false, 'nothing is written readable instead');
    await close(first.store, first.plain, node, waiting);
  });
}
