/** A backup of sealed data, restored after a tenant in it was erased: the others come back, and the erased one stays closed and is named. */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const sealing = (): SealingOptions => ({ keys: createLocalKeyService(fileKeyVault({ directory: at('keys'), wrapping }), { name: 'file' }), plan: SEALING_PLAN });
const MARK = 'The desk opens at nine.';
const code = (expected: string) => (error: unknown): boolean => error instanceof PlatformError && error.code === expected;

async function on<T>(path: string, work: (store: SqliteStore) => Promise<T>): Promise<T> {
  const store = new SqliteStore({ path, durable: false, sealing: sealing() });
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
