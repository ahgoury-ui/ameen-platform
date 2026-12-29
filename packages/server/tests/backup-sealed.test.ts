/** A backup of sealed data, restored after a tenant in it was erased: the others come back, and the erased one stays closed and is named. */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { ErrorCodes, PlatformError, createLocalKeyService, cryptoRegistry, isoTimestamp, platformScope, systemClock, tenantScope } from '@ameen/kernel';
import { SqliteStore, type SealingOptions } from '@ameen/store';
import { createLocalSigner, createTrust } from '@ameen/trust';
import { makeSigningKeys, restoreBackup, takeBackup } from '../src/index.js';
import { fileKeyVault, parseWrappingKeys } from '../src/keys/file-vault.js';
import { SEALING_PLAN } from '../src/keys/plan.js';
import { RESERVED_TENANT, createPlatformLog } from '../src/platform-log.js';

const directory = mkdtempSync(join(tmpdir(), 'ameen-backup-sealed-'));
after(() => rmSync(directory, { recursive: true, force: true }));
const at = (name: string): string => join(directory, name);
const KEY = cryptoRegistry.randomBytes(32);
const signer = createLocalSigner(makeSigningKeys('test'));
const wrapping = parseWrappingKeys(`w1:${Buffer.from(cryptoRegistry.randomBytes(32)).toString('base64url')}`);
/** As a server does: the keys of the tenants in a directory that no backup holds. */
const sealing = (keys = 'keys'): SealingOptions => ({ keys: createLocalKeyService(fileKeyVault({ directory: at(keys), wrapping }), { name: 'file' }), plan: SEALING_PLAN });
const MARK = 'The desk opens at nine.';
const code = (expected: string) => (error: unknown): boolean => error instanceof PlatformError && error.code === expected;

async function on<T>(path: string, work: (store: SqliteStore) => Promise<T>, keys = 'keys'): Promise<T> {
  const store = new SqliteStore({ path, durable: false, sealing: sealing(keys) });
  try {
    return await work(store);
  } finally {
    await store.platform.close(platformScope());
  }
}
const trustOn = (store: SqliteStore) => createTrust({ storage: store.storage, signer, platformLog: createPlatformLog(store.storage), platformTenant: RESERVED_TENANT, checkpointEvery: 5 });

test('a backup from before a tenant was erased: restored, the erased tenant cannot be read and is named, and the others are whole', async () => {
  const live = at('live.db');
  await on(live, async (store) => {
    await store.platform.migrate(platformScope());
    const trust = trustOn(store);
    const now = isoTimestamp(systemClock);
    for (const id of ['demo-shop', 'demo-bank']) {
      const scope = tenantScope(id);
      await store.platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { piiPolicy: 'mask', retentionDays: 30 }, createdAt: now, updatedAt: now } as never);
      for (let n = 0; n < 8; n += 1) await trust.ledger.append(scope, { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: `thing:${n}`, data: { n }, occurredAt: now });
      await store.storage.blobs.put(scope, 'knowledge/hours', new TextEncoder().encode(MARK));
      await store.storage.kv.set(scope, 'notes', 'n1', MARK);
    }
    await trust.ledger.appendPlatform(platformScope(), { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: 'platform', data: {}, occurredAt: now });
  });
  const { file } = await takeBackup({ from: { kind: 'sqlite', path: live }, key: KEY, directory });
  await on(live, (store) => store.platform.tenants.erase(platformScope(), tenantScope('demo-bank').tenantId));
  assert.deepEqual(readdirSync(at('keys')).filter((name) => name.startsWith('demo-bank')), []);

  // What cannot be read is not passed over: whoever restores says that they know.
  const refused = restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: at('refused.db') }, signer, sealing: sealing() });
  await assert.rejects(refused, (error: unknown) => code(ErrorCodes.INTEGRITY_FAILED)(error) && /tenant\/demo-bank: .*key.*--accept-damage tenant\/demo-bank/s.test((error as Error).message) && !/tenant\/demo-shop/.test((error as Error).message));
  assert.deepEqual(readdirSync(directory).filter((name) => name.startsWith('refused.db')), [], 'nothing is left of it');

  const done = await restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: at('restored.db') }, signer, sealing: sealing(), acceptDamage: ['tenant/demo-bank'] });
  assert.deepEqual(done.unreadable, ['demo-bank']);
  assert.deepEqual(done.ledgers.map(({ ledger, records }) => [ledger, records > 0]), [['platform', true], ['tenant/demo-shop', true]]);
  assert.equal(done.documents, 1);
  assert.equal(done.damage.length, 1);
  await on(at('restored.db'), async (store) => {
    const [shop, bank] = [tenantScope('demo-shop'), tenantScope('demo-bank')];
    assert.equal((await store.storage.kv.get(shop, 'notes', 'n1'))?.value, MARK);
    assert.equal((await trustOn(store).ledger.verify(shop)).findings.length, 0);
    await assert.rejects(store.storage.kv.get(bank, 'notes', 'n1'), code(ErrorCodes.CREDENTIAL_MISSING));
    await assert.rejects(store.storage.blobs.get(bank, 'knowledge/hours'), code(ErrorCodes.CREDENTIAL_MISSING));
    assert.deepEqual(readdirSync(at('keys')).filter((name) => name.startsWith('demo-bank')), [], 'looking at it made a key for it');
    // The erasure is made again, and takes the rows that came back.
    await store.platform.tenants.erase(platformScope(), bank.tenantId);
    assert.equal(await store.platform.tenants.get(platformScope(), bank.tenantId), undefined);
  });
  await on(at('restored.db'), async (store) => assert.equal((await store.storage.kv.get(tenantScope('demo-shop'), 'notes', 'n1'))?.value, MARK));
});

test('a backup from before a tenant was erased and made again under its id: the others come back, the tenant is named as one whose key is another, and nobody is told to erase it without hearing what that destroys', async () => {
  const [live, keys] = [at('again.db'), 'keys-again'];
  const tenant = (id: string, now: string) => ({ id: tenantScope(id).tenantId, displayName: id, mode: 'demo' as const, status: 'active' as const, residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3' as const, defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { piiPolicy: 'mask' as const, retentionDays: 30 }, createdAt: now, updatedAt: now }) as never;
  await on(live, async (store) => {
    await store.platform.migrate(platformScope());
    const trust = trustOn(store);
    const now = isoTimestamp(systemClock);
    for (const id of ['demo-shop', 'demo-bank']) {
      const scope = tenantScope(id);
      await store.platform.tenants.put(platformScope(), tenant(id, now));
      for (let n = 0; n < 3; n += 1) await trust.ledger.append(scope, { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: `thing:${n}`, data: { n }, occurredAt: now });
      await store.storage.kv.set(scope, 'notes', 'n1', MARK);
    }
    await trust.ledger.appendPlatform(platformScope(), { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: 'platform', data: {}, occurredAt: now });
  }, keys);
  const { file } = await takeBackup({ from: { kind: 'sqlite', path: live }, key: KEY, directory });
  // Erased, and made again under the same id, as a tenant is whose configuration is put in force again from its bundle.
  await on(live, async (store) => {
    const bank = tenantScope('demo-bank');
    await store.platform.tenants.erase(platformScope(), bank.tenantId);
    await store.platform.tenants.put(platformScope(), tenant('demo-bank', isoTimestamp(systemClock)));
    await store.storage.kv.set(bank, 'notes', 'n1', 'of the later tenant');
  }, keys);
  const keyOfLater = readdirSync(at(keys)).filter((name) => name.startsWith('demo-bank'));
  assert.equal(keyOfLater.length, 1);

  const refused = restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: at('again-refused.db') }, signer, sealing: sealing(keys) });
  await assert.rejects(refused, (error: unknown) => code(ErrorCodes.INTEGRITY_FAILED)(error)
    && /tenant\/demo-bank: a key of this tenant is there and does not open .*made again under the same id.*--accept-damage tenant\/demo-bank.*DESTROYS THE KEY THAT IS THERE/s.test((error as Error).message)
    && !/tenant\/demo-shop/.test((error as Error).message));
  // Nobody is told that the later tenant can be brought back from an archive: the platform reads none back in.
  await assert.rejects(restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: at('again-refused.db') }, signer, sealing: sealing(keys) }),
    (error: unknown) => /only when the later tenant is not wanted any more\. .*cannot read an archive back in: only its configuration comes back, from a bundle/.test((error as Error).message) && !/from its archive/.test((error as Error).message));
  // Accepting another tenant's damage does not pass this one.
  await assert.rejects(restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: at('again-refused.db') }, signer, sealing: sealing(keys), acceptDamage: ['tenant/demo-shop'] }), code(ErrorCodes.INTEGRITY_FAILED));

  const done = await restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: at('again-restored.db') }, signer, sealing: sealing(keys), acceptDamage: ['tenant/demo-bank'] });
  assert.deepEqual([done.unreadable, done.replaced], [['demo-bank'], ['demo-bank']]);
  assert.deepEqual(done.ledgers.map(({ ledger, records }) => [ledger, records > 0]), [['platform', true], ['tenant/demo-shop', true]]);
  await on(at('again-restored.db'), async (store) => {
    const [shop, bank] = [tenantScope('demo-shop'), tenantScope('demo-bank')];
    assert.equal((await store.storage.kv.get(shop, 'notes', 'n1'))?.value, MARK);
    assert.equal((await trustOn(store).ledger.verify(shop)).findings.length, 0);
    // What came back of the tenant stays closed: nothing is read, and nothing is written beside it under the key of the later one.
    await assert.rejects(store.storage.kv.get(bank, 'notes', 'n1'), code(ErrorCodes.INTEGRITY_FAILED));
    await assert.rejects(store.storage.kv.set(bank, 'notes', 'n2', 'new'), code(ErrorCodes.INTEGRITY_FAILED));
  }, keys);
  assert.deepEqual(readdirSync(at(keys)).filter((name) => name.startsWith('demo-bank')), keyOfLater, 'restoring and looking changed the key of the later tenant');
  // The database the later tenant lives in still opens it.
  await on(live, async (store) => assert.equal((await store.storage.kv.get(tenantScope('demo-bank'), 'notes', 'n1'))?.value, 'of the later tenant'), keys);
});

/** What somebody who can write the database does to one record of a ledger. */
const DAMAGE: Readonly<Record<string, (sealed: string) => string>> = {
  'one sealed record of its ledger was changed': (sealed) => {
    const row = JSON.parse(sealed) as { $sealed: { ciphertext: string } };
    const [first, rest] = [row.$sealed.ciphertext.slice(0, 1), row.$sealed.ciphertext.slice(1)];
    return JSON.stringify({ $sealed: { ...row.$sealed, ciphertext: `${first === 'A' ? 'B' : 'A'}${rest}` } });
  },
  'a readable record was planted in its ledger': () => JSON.stringify({ sequence: 2, type: 'test.happened', planted: true }),
};

for (const [what, damaged] of Object.entries(DAMAGE)) {
  test(`a backup in which the keys of a tenant open and ${what}: the tenant and the record are named, it is accepted by name, and the others come back and work`, async () => {
    const name = what.includes('planted') ? 'planted' : 'changed';
    const [live, keys] = [at(`${name}.db`), `keys-${name}`];
    const event = (n: number, now: string) => ({ type: 'test.happened', actor: { kind: 'system' as const, id: 'test' }, subject: `thing:${n}`, data: { n }, occurredAt: now });
    await on(live, async (store) => {
      await store.platform.migrate(platformScope());
      const trust = trustOn(store);
      const now = isoTimestamp(systemClock);
      for (const id of ['demo-shop', 'demo-bank', 'demo-hotel']) {
        const scope = tenantScope(id);
        await store.platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { piiPolicy: 'mask', retentionDays: 30 }, createdAt: now, updatedAt: now } as never);
        for (let n = 0; n < 4; n += 1) await trust.ledger.append(scope, event(n, now));
        await store.storage.kv.set(scope, 'notes', 'n1', MARK);
        await store.storage.blobs.put(scope, 'knowledge/hours', new TextEncoder().encode(MARK));
      }
      await trust.ledger.appendPlatform(platformScope(), { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: 'platform', data: {}, occurredAt: now });
    }, keys);
    const database = new DatabaseSync(live);
    const row = database.prepare("SELECT data FROM events WHERE tenant_id = 'demo-bank' AND stream = 'trust.ledger' AND sequence = 2").get() as { data: string };
    assert.match(row.data, /^\{"\$sealed":/);
    database.prepare("UPDATE events SET data = ? WHERE tenant_id = 'demo-bank' AND stream = 'trust.ledger' AND sequence = 2").run(damaged(row.data));
    database.close();
    const { file } = await takeBackup({ from: { kind: 'sqlite', path: live }, key: KEY, directory });

    const into = (path: string, acceptDamage: string[] = []) => restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: at(path) }, signer, sealing: sealing(keys), acceptDamage });
    await assert.rejects(into(`${name}-refused.db`), (error: unknown) => code(ErrorCodes.INTEGRITY_FAILED)(error)
      && /what the backup holds is damaged; nothing was restored:\ntenant\/demo-bank: .*record 2\b.*does not open/.test((error as Error).message)
      && !/tenant\/demo-shop|tenant\/demo-hotel|platform:/.test((error as Error).message));
    await assert.rejects(into(`${name}-refused.db`, ['tenant/demo-shop']), code(ErrorCodes.INTEGRITY_FAILED));
    assert.deepEqual(readdirSync(directory).filter((entry) => entry.startsWith(`${name}-refused.db`)), [], 'nothing is left of it');

    const done = await into(`${name}-restored.db`, ['tenant/demo-bank']);
    assert.deepEqual(done.ledgers.map(({ ledger, records }) => [ledger, records > 0]), [['platform', true], ['tenant/demo-hotel', true], ['tenant/demo-shop', true]]);
    assert.deepEqual([done.damage.length, done.documents, done.unreadable], [1, 3, []]);
    // As a server that starts on it: the others work, and the ledger of the damaged tenant takes nothing and says why.
    await on(at(`${name}-restored.db`), async (store) => {
      const trust = trustOn(store);
      for (const id of ['demo-shop', 'demo-hotel']) {
        const scope = tenantScope(id);
        assert.equal((await store.storage.kv.get(scope, 'notes', 'n1'))?.value, MARK);
        const before = (await trust.ledger.verify(scope)).records;
        await trust.ledger.append(scope, event(9, isoTimestamp(systemClock)));
        const verified = await trust.ledger.verify(scope);
        assert.deepEqual([verified.findings.length, verified.records > before], [0, true]);
      }
      const bank = tenantScope('demo-bank');
      await assert.rejects(trust.ledger.verify(bank), code(ErrorCodes.INTEGRITY_FAILED));
      await assert.rejects(trust.ledger.append(bank, event(9, isoTimestamp(systemClock))), code(ErrorCodes.INTEGRITY_FAILED));
      assert.equal((await store.storage.kv.get(bank, 'notes', 'n1'))?.value, MARK, 'what is not damaged of it is as it was');
      const restored = (await trust.ledger.verify(platformScope())).records;
      assert.ok(restored > 0);
    }, keys);
  });
}
