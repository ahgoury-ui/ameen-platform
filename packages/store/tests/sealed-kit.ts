/** What sealing must do on every backend: the same cases for memory, SQLite and PostgreSQL. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import {
  ErrorCodes, PlatformError, createLocalKeyService, createManualClock, memoryKeyVault, platformScope, tenantScope,
  type KeyServicePort, type KeyVault, type Tenant, type TenantScope,
} from '@ameen/kernel';
import { refused } from '../src/conformance/harness.js';
import { openCopySource, type CopyPlace, type SealingOptions, type StoreAdapter, type StoreOptions } from '../src/index.js';

export const root = platformScope();
/** Text that must never be found in a row. */
export const MARK = 'Zx9-readable-Qq7';
const PLAN = { indexed: (collection: string): readonly string[] => (collection === 'people' ? ['status', 'order'] : []) };
const at = new Date(0).toISOString();
export const tenantOf = (id: string): Tenant => ({ id, displayName: 'A tenant', mode: 'live', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at }) as unknown as Tenant;

export interface World {
  /** A store on the same data: without `sealing` it shows the rows as they are kept. */
  open(options?: StoreOptions): Promise<StoreAdapter>;
  /** Every row there is, as text: what somebody reads who has the database and nothing else. */
  rows(): Promise<string>;
  /** Takes a copy as a backup does. `restore` puts it into an empty place and makes that the data of this world. */
  backup(): Promise<{ restore(): Promise<void> }>;
  end(): Promise<void>;
}

export interface Keys {
  readonly service: KeyServicePort;
  readonly vault: KeyVault;
  /** Every key the service was ever given to wrap, as it would look if it were printed. */
  readonly seen: string[];
  away: boolean;
}

export function testKeys(): Keys {
  const vault = memoryKeyVault();
  const local = createLocalKeyService(vault);
  const keys: Keys = { vault, seen: [], away: false, service: undefined as never };
  const there = (): void => {
    if (keys.away) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the key service does not answer');
  };
  const service: KeyServicePort = {
    wrap: async (scope, use, key) => (there(), keys.seen.push(Buffer.from(key).toString('base64url'), Buffer.from(key).toString('hex'), Buffer.from(key).toString('base64')), local.wrap(scope, use, key)),
    unwrap: async (scope, use, wrapped) => (there(), local.unwrap(scope, use, wrapped)),
    current: async (scope) => (there(), local.current(scope)),
    rotate: async (scope, tenantId) => (there(), local.rotate(scope, tenantId)),
    destroy: async (scope, tenantId) => (there(), local.destroy(scope, tenantId)),
  };
  return Object.assign(keys, { service });
}

export const sealingOf = (keys: Keys, more: Partial<SealingOptions> = {}): SealingOptions => ({ keys: keys.service, plan: PLAN, ...more });

/** Something of every kind that is sealed, each with the mark in it. */
async function fill({ storage }: StoreAdapter, scope: TenantScope): Promise<void> {
  await storage.kv.set(scope, 'notes', 'n1', { text: MARK });
  await storage.kv.increment(scope, 'counts', 'c1', 41);
  await storage.documents.put(scope, 'people', 'p1', { name: MARK, status: 'open', order: 1 });
  await storage.events.append(scope, 'talk', [{ type: 'said', data: { text: MARK } }]);
  await storage.jobs.enqueue(scope, { queue: 'mail', payload: { to: MARK } });
  await storage.blobs.put(scope, 'scan', Buffer.from(`%PDF ${MARK}`), { contentType: 'application/pdf' });
}

async function readAll({ storage }: StoreAdapter, scope: TenantScope): Promise<unknown[]> {
  const blob = await storage.blobs.get(scope, 'scan');
  return [
    (await storage.kv.get(scope, 'notes', 'n1'))?.value, (await storage.kv.get(scope, 'counts', 'c1'))?.value, (await storage.documents.get(scope, 'people', 'p1'))?.value,
    (await storage.events.read(scope, 'talk', { limit: 10 })).map((event) => event.data), blob && Buffer.from(blob.bytes).toString(), blob?.info.size,
  ];
}
const FILLED = [{ text: MARK }, 41, { name: MARK, status: 'open', order: 1 }, [{ text: MARK }], `%PDF ${MARK}`, 5 + MARK.length];

async function begin(world: World, id: string, keys: Keys, more: Partial<SealingOptions> & Pick<StoreOptions, 'clock'> = {}): Promise<{ store: StoreAdapter; plain: StoreAdapter; scope: TenantScope }> {
  const { clock, ...sealing } = more;
  const [store, plain] = [await world.open({ sealing: sealingOf(keys, sealing), ...(clock ? { clock } : {}) }), await world.open()];
  await store.platform.tenants.put(root, tenantOf(id));
  return { store, plain, scope: tenantScope(id) };
}
const close = async (...stores: StoreAdapter[]): Promise<void> => void (await Promise.all(stores.map((store) => store.platform.close(root).catch(() => undefined))));

export function sealedCases(name: string, makeWorld: () => Promise<World>): void {
  const run = (title: string, body: (world: World) => Promise<void>): void => void test(`${name}, sealed: ${title}`, { timeout: 180_000 }, async () => {
    const world = await makeWorld();
    try {
      await body(world);
    } finally {
      await world.end();
    }
  });

  run('no row holds what was stored, and everything comes back as it was', async (world) => {
    const keys = testKeys();
    const { store, plain, scope } = await begin(world, 'seal-a', keys);
    await fill(store, scope);
    assert.deepEqual(await readAll(store, scope), FILLED);
    const rows = await world.rows();
    assert.equal(rows.includes(MARK), false, 'a row holds readable text');
    assert.match(rows, /\$sealed/);
    // The counter too, and it still counts; what is compared and listed is as before.
    assert.equal(typeof (await plain.storage.kv.get(scope, 'counts', 'c1'))?.value, 'object');
    assert.equal(await store.storage.kv.increment(scope, 'counts', 'c1', 1), 42);
    await refused(store.storage.kv.set(scope, 'notes', 'n1', 'x', { ifVersion: 7 }), ErrorCodes.CONFLICT);
    assert.deepEqual((await store.storage.kv.list(scope, 'notes', { prefix: 'n' })).items.map((entry) => entry.value), [{ text: MARK }]);
    const [job] = await store.storage.jobs.lease(scope, 'mail', { workerId: 'w', leaseMs: 60_000 });
    assert.deepEqual(job?.payload, { to: MARK });
    await close(store, plain);
  });

  run('documents are found by the fields the plan names and by no other, and only those are readable', async (world) => {
    const keys = testKeys();
    const { store, plain, scope } = await begin(world, 'seal-a', keys);
    await store.storage.documents.put(scope, 'people', 'p1', { name: MARK, status: 'open', order: 2 });
    await store.storage.documents.put(scope, 'people', 'p2', { name: 'other', status: 'open', order: 1 });
    const found = await store.storage.documents.query(scope, 'people', { where: { status: 'open' }, orderBy: { field: 'order', direction: 'asc' } });
    assert.deepEqual(found.items.map((item) => item.id), ['p2', 'p1']);
    await refused(store.storage.documents.query(scope, 'people', { where: { name: MARK } }), ErrorCodes.VALIDATION_FAILED);
    await refused(store.storage.documents.query(scope, 'other', { orderBy: { field: 'order', direction: 'asc' } }), ErrorCodes.VALIDATION_FAILED);
    assert.deepEqual((await plain.storage.documents.query(scope, 'people', { where: { name: MARK } })).items, [], 'a sealed field is in the index');
    assert.equal((await world.rows()).includes(MARK), false);
    await close(store, plain);
  });

  run('what was stored before is readable, and is sealed when it is written again', async (world) => {
    const keys = testKeys();
    const { store, plain, scope } = await begin(world, 'seal-a', keys);
    await fill(plain, scope);
    assert.equal((await world.rows()).includes(MARK), true);
    assert.deepEqual(await readAll(store, scope), FILLED);
    assert.equal(await store.storage.kv.increment(scope, 'counts', 'c1', 1), 42);
    await store.storage.kv.set(scope, 'notes', 'n1', { text: MARK });
    assert.equal(JSON.stringify((await plain.storage.kv.get(scope, 'notes', 'n1'))?.value).includes(MARK), false);
    await close(store, plain);
  });

  run('a row put in another place does not open: another key, another group, another tenant', async (world) => {
    const keys = testKeys();
    const { store, plain, scope } = await begin(world, 'seal-a', keys);
    await store.platform.tenants.put(root, tenantOf('seal-b'));
    const other = tenantScope('seal-b');
    await fill(store, scope);
    await store.storage.kv.set(other, 'notes', 'own', 'theirs');
    const row = (await plain.storage.kv.get(scope, 'notes', 'n1'))?.value as never;
    const moved = async (to: TenantScope, namespace: string, key: string): Promise<void> => {
      await plain.storage.kv.set(to, namespace, key, row);
      await assert.rejects(store.storage.kv.get(to, namespace, key), (error: PlatformError) => error.code === ErrorCodes.INTEGRITY_FAILED || error.code === ErrorCodes.CREDENTIAL_MISSING);
    };
    await moved(scope, 'notes', 'n2');
    await moved(scope, 'elsewhere', 'n1');
    await moved(other, 'notes', 'n1');
    const document = (await plain.storage.documents.get(scope, 'people', 'p1'))?.value as never;
    await plain.storage.documents.put(scope, 'people', 'p9', document);
    await refused(store.storage.documents.get(scope, 'people', 'p9'), ErrorCodes.INTEGRITY_FAILED);
    // A sealed row that was changed is an error, never an empty answer.
    await plain.storage.kv.set(scope, 'notes', 'n1', { $sealed: { ...(row as { $sealed: object }).$sealed, tag: 'AAAAAAAAAAAAAAAAAAAAAA' } });
    await refused(store.storage.kv.get(scope, 'notes', 'n1'), ErrorCodes.INTEGRITY_FAILED);
    await refused(store.storage.kv.list(scope, 'notes'), ErrorCodes.INTEGRITY_FAILED);
    await close(store, plain);
  });

  run('without the key service nothing is read and nothing is written readable; no key is in an error or in what is printed', async (world) => {
    const keys = testKeys();
    const clock = createManualClock(Date.parse('2026-01-01T00:00:00Z'));
    const { store, plain, scope } = await begin(world, 'seal-a', keys, { clock });
    await fill(store, scope);
    keys.away = true;
    clock.advance(31_000);
    const errors: unknown[] = [];
    const failing = async (call: Promise<unknown>): Promise<void> => void (await refused(call.catch((error: unknown) => (errors.push(error), Promise.reject(error))), ErrorCodes.UNAVAILABLE));
    await failing(store.storage.kv.get(scope, 'notes', 'n1'));
    await failing(store.storage.kv.set(scope, 'notes', 'n3', { text: MARK }));
    await failing(store.storage.documents.put(scope, 'people', 'p3', { name: MARK }));
    await failing(store.storage.events.append(scope, 'talk', [{ type: 'said', data: { text: MARK } }]));
    await failing(store.storage.blobs.put(scope, 'scan2', Buffer.from(MARK)));
    await failing(store.storage.jobs.enqueue(scope, { queue: 'mail', payload: { to: MARK } }));
    assert.equal(await plain.storage.kv.get(scope, 'notes', 'n3'), undefined);
    assert.equal((await world.rows()).includes(MARK), false);
    // A key service that is another one: its keys do not open what is there.
    // Its clock is of today, so it finds the key old as well, and must not add one of its own to the list.
    const list = JSON.stringify(await plain.storage.kv.get(scope, 'store.keys', 'data'));
    const stranger = await world.open({ sealing: sealingOf(testKeys()), clock: createManualClock(clock.now() + 400 * 86_400_000) });
    await assert.rejects(stranger.storage.kv.get(scope, 'notes', 'n1'), (error: PlatformError) => (errors.push(error), error.code === ErrorCodes.CREDENTIAL_MISSING || error.code === ErrorCodes.INTEGRITY_FAILED));
    await assert.rejects(stranger.storage.kv.set(scope, 'notes', 'n4', { text: MARK }), PlatformError);
    assert.equal(await plain.storage.kv.get(scope, 'notes', 'n4'), undefined);
    assert.equal(JSON.stringify(await plain.storage.kv.get(scope, 'store.keys', 'data')), list, 'a node that cannot open the keys changed their list');
    keys.away = false;
    await store.storage.kv.get(scope, 'notes', 'n1');
    const printed = [inspect(store, { depth: 12, showHidden: true }), inspect(errors, { depth: 12 }), JSON.stringify(errors), errors.map((error) => `${String(error)} ${(error as Error).stack}`).join(), await world.rows()].join('\n');
    assert.ok(keys.seen.length >= 3);
    for (const key of keys.seen) assert.equal(printed.includes(key), false, 'a key was printed or stored');
    // The wrapped keys are not reached through the port.
    await refused(store.storage.kv.get(scope, 'store.keys', 'data'), ErrorCodes.FORBIDDEN);
    await refused(store.storage.kv.set(scope, 'store.keys', 'data', {}), ErrorCodes.FORBIDDEN);
    await refused(store.storage.kv.delete(scope, 'store.keys', 'data'), ErrorCodes.FORBIDDEN);
    await refused(store.storage.kv.list(scope, 'store.keys'), ErrorCodes.FORBIDDEN);
    await close(store, plain, stranger);
  });

  run('a tenant that is erased cannot be read: not in what is left, and not in an earlier backup that is put back', async (world) => {
    const keys = testKeys();
    const first = await begin(world, 'seal-a', keys);
    await first.store.platform.tenants.put(root, tenantOf('seal-b'));
    const other = tenantScope('seal-b');
    await fill(first.store, first.scope);
    await fill(first.store, other);
    const backup = await world.backup();
    await first.store.platform.tenants.erase(root, first.scope.tenantId);
    assert.deepEqual(await keys.vault.read(first.scope.tenantId), [], 'the key of the tenant is still there');
    assert.equal((await keys.vault.read(other.tenantId)).length, 1);
    await close(first.store, first.plain);
    await backup.restore();
    const [store, plain] = [await world.open({ sealing: sealingOf(keys) }), await world.open()];
    // The backup has every row of the tenant, sealed, and its wrapped key.
    assert.notEqual(await plain.storage.kv.get(first.scope, 'notes', 'n1'), undefined);
    assert.notEqual(await plain.storage.kv.get(first.scope, 'store.keys', 'data'), undefined);
    assert.equal((await world.rows()).includes(MARK), false);
    const scope = first.scope;
    for (const call of [
      () => store.storage.kv.get(scope, 'notes', 'n1'), () => store.storage.kv.list(scope, 'notes'), () => store.storage.documents.get(scope, 'people', 'p1'), () => store.storage.documents.query(scope, 'people'),
      () => store.storage.events.read(scope, 'talk', { limit: 10 }), () => store.storage.blobs.get(scope, 'scan'), () => store.storage.jobs.lease(scope, 'mail', { workerId: 'w', leaseMs: 1000 }),
      () => store.storage.kv.set(scope, 'notes', 'n5', 'new'),
    ]) await refused(call, ErrorCodes.CREDENTIAL_MISSING);
    // The tenant beside it is as it was.
    assert.deepEqual(await readAll(store, other), FILLED);
    await close(store, plain);
  });

  run('an erasure that stops after the key leaves nothing readable, and is finished when it is asked for again', async (world) => {
    const keys = testKeys();
    const { store, plain, scope } = await begin(world, 'seal-a', keys);
    await fill(store, scope);
    const destroy = keys.service.destroy;
    let calls = 0;
    (keys.service as { destroy: KeyServicePort['destroy'] }).destroy = async (...args) => {
      await destroy(...args);
      if ((calls += 1) === 1) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'stopped');
    };
    await refused(store.platform.tenants.erase(root, scope.tenantId), ErrorCodes.UNAVAILABLE);
    assert.notEqual(await plain.storage.kv.get(scope, 'notes', 'n1'), undefined, 'the rows were to be still there');
    await refused(store.storage.kv.get(scope, 'notes', 'n1'), ErrorCodes.CREDENTIAL_MISSING);
    await store.platform.tenants.erase(root, scope.tenantId);
    assert.equal(await plain.storage.kv.get(scope, 'notes', 'n1'), undefined);
    assert.equal(await store.platform.tenants.get(root, scope.tenantId), undefined);
    // Made again under the same id, it begins with keys of its own.
    await store.platform.tenants.put(root, tenantOf('seal-a'));
    await store.storage.kv.set(scope, 'notes', 'n1', 'again');
    assert.equal((await store.storage.kv.get(scope, 'notes', 'n1'))?.value, 'again');
    await close(store, plain);
  });

  rotationCases(run);
}

type Run = (title: string, body: (world: World) => Promise<void>) => void;

function rotationCases(run: Run): void {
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
    assert.equal(await keyOf(plain, scope, 'notes', 'early'), 'data-1');
    clock.advance(DAY);
    await store.storage.kv.set(scope, 'notes', 'late', 'x');
    assert.equal(await keyOf(plain, scope, 'notes', 'late'), 'data-2');
    assert.equal(await keyOf(plain, scope, 'notes', 'n1'), 'data-1', 'everything was written again at once');
    assert.deepEqual(await readAll(store, scope), FILLED);
    await store.storage.kv.set(scope, 'notes', 'n1', { text: MARK });
    assert.equal(await keyOf(plain, scope, 'notes', 'n1'), 'data-2');
    await store.keys?.rotate(scope);
    await store.storage.kv.set(scope, 'notes', 'asked', 'x');
    assert.equal(await keyOf(plain, scope, 'notes', 'asked'), 'data-3');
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
    assert.equal((await listOf(plain, scope)).keys['data-1']?.wrapped.by, 'local:1');
    clock.advance(31_000);
    assert.deepEqual(await Promise.all([readAll(store, scope), readAll(second, scope)]), [FILLED, FILLED]);
    assert.equal((await listOf(plain, scope)).keys['data-1']?.wrapped.by, 'local:2');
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
    assert.deepEqual(Object.keys((await listOf(plain, scope)).keys), ['data-1']);
    // And the next one, when both find the key too old at the same moment.
    clock.advance(91 * DAY);
    await Promise.all([store.storage.kv.set(scope, 'notes', 'three', 3), second.storage.kv.set(scope, 'notes', 'four', 4)]);
    assert.deepEqual([(await second.storage.kv.get(scope, 'notes', 'three'))?.value, (await store.storage.kv.get(scope, 'notes', 'four'))?.value, (await store.storage.kv.get(scope, 'notes', 'one'))?.value], [3, 4, 1]);
    assert.deepEqual(Object.keys((await listOf(plain, scope)).keys), ['data-1', 'data-2']);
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
    assert.equal(await keyOf(plain, scope, 'notes', 'meanwhile'), 'data-1');
    assert.deepEqual([failures.length, (await listOf(plain, scope)).current], [1, 'data-1']);
    await refused(async () => (stopped.keys as NonNullable<StoreAdapter['keys']>).rotate(scope), ErrorCodes.UNAVAILABLE);
    (keys.service as { wrap: KeyServicePort['wrap'] }).wrap = wrap;
    clock.advance(31_000);
    await stopped.storage.kv.set(scope, 'notes', 'then', 'x');
    assert.equal(await keyOf(plain, scope, 'notes', 'then'), 'data-2');
    assert.deepEqual(await readAll(stopped, scope), FILLED);
    await close(store, plain, stopped);
  });
}

/** Every row of a database as text: what a backup reads. */
export async function dump(place: CopyPlace): Promise<string> {
  const source = await openCopySource(place);
  const parts: string[] = [];
  try {
    for (const table of source.shape.tables) for await (const rows of source.rows(table)) for (const row of rows) parts.push(row.map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : String(value))).join('\u0000'));
  } finally {
    await source.close();
  }
  return parts.join('\n');
}
