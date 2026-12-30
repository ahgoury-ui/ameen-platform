/**
 * A restore goes by the verdict of each ledger, not by an empty list of findings: damage that is
 * stated only as a run, because the list was full of what a recovery accepts, stops the restore
 * and is named. See decision 0059.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { createLocalSigningService, createManualClock, cryptoRegistry, isPlatformError, platformScope, tenantScope, type Tenant } from '@ameen/kernel';
import { SqliteStore } from '@ameen/store';
import { createServiceSigner, createTrust, type LedgerSigner } from '@ameen/trust';
import { restoreBackup, takeBackup } from '../src/index.js';
import { RESERVED_TENANT, createPlatformLog } from '../src/platform-log.js';

const directory = mkdtempSync(join(tmpdir(), 'ameen-restore-runs-'));
after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
const at = (name: string): string => join(directory, name);
const KEY = cryptoRegistry.randomBytes(32);
const [HOUR, DAY] = [3_600_000, 86_400_000];
const iso = (ms: number): string => new Date(ms).toISOString();
const shop = tenantScope('demo-shop');

async function on<T>(path: string, work: (store: SqliteStore) => Promise<T>): Promise<T> {
  const store = new SqliteStore({ path, durable: false });
  try {
    return await work(store);
  } finally {
    await store.platform.close(platformScope());
  }
}

/**
 * A ledger as the guide for a stolen key leaves it: the key signed 210 checkpoints after the theft,
 * was taken out, and two people accepted what it signed since. Returns the signer of today.
 */
async function recovered(path: string): Promise<LedgerSigner> {
  const theft = Date.now() - 5 * DAY;
  const clock = createManualClock(theft - DAY);
  const [stolen, next] = ['ledger-a', 'ledger-b'].map((kid) => cryptoRegistry.generateSigningKeyPair('ed25519', { kid }).privateKey) as [ReturnType<typeof cryptoRegistry.generateSigningKeyPair>['privateKey'], ReturnType<typeof cryptoRegistry.generateSigningKeyPair>['privateKey']];
  const earlier = [{ ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(stolen)), notAfter: iso(theft) }];
  const today = createServiceSigner(createLocalSigningService([{ key: next, notBefore: iso(theft + DAY) }], { earlier: earlier as never }), { clock });
  await on(path, async (store) => {
    await store.platform.migrate(platformScope());
    const trustOf = (signer: LedgerSigner) => createTrust({ storage: store.storage, signer, clock, platformLog: createPlatformLog(store.storage), platformTenant: RESERVED_TENANT, checkpointEvery: 0 });
    const created = iso(clock.now());
    await store.platform.tenants.put(platformScope(), { id: shop.tenantId, displayName: 'demo-shop', mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: created, updatedAt: created } as Tenant);
    const write = async ({ ledger }: ReturnType<typeof trustOf>, n: number): Promise<void> => {
      await ledger.append(shop, { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: `thing:${n}`, data: { n }, occurredAt: iso(clock.now()) });
      await ledger.checkpoint(shop);
    };
    const before = trustOf(createServiceSigner(createLocalSigningService([{ key: stolen }]), { clock }));
    await write(before, 0);
    clock.set(theft + HOUR);
    for (let n = 1; n <= 210; n += 1) await write(before, n);
    clock.set(theft + DAY + HOUR);
    const now = trustOf(today);
    await write(now, 900);
    const damage = await now.ledger.damage(shop);
    assert.deepEqual([damage.damaged, damage.beyondRecovery, damage.verification.runs?.map(({ code, count }) => [code, count])], [true, undefined, [['checkpoint_invalid', 210]]]);
    await now.ledger.recover(shop, { state: damage.state, reason: 'the key was stolen', approvedBy: ['platform:op-1', 'platform:op-2'] });
    await write(now, 901);
    await now.ledger.appendPlatform(platformScope(), { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: 'platform', data: {}, occurredAt: iso(clock.now()) });
    assert.equal((await now.ledger.verify(shop)).ok, true);
  });
  return today;
}

test('a ledger of which only a run says what is wrong is not restored unseen: the restore names the run, and counts the ledger among the damaged ones', async () => {
  const signer = await recovered(at('live.db'));
  const whole = (await takeBackup({ from: { kind: 'sqlite', path: at('live.db') }, key: KEY, directory })).file;
  const fine = await restoreBackup({ file: whole, key: KEY, into: { kind: 'sqlite', path: at('fine.db') }, signer });
  assert.deepEqual(fine.damage, []);
  // The entry that stands behind the 200th accepted finding and before the recovery is changed by hand.
  const db = new DatabaseSync(at('fine.db'));
  db.exec(`UPDATE events SET data = replace(data, '"n":900', '"n":90') WHERE tenant_id = 'demo-shop' AND stream = 'trust.ledger' AND data LIKE '%"n":900%'`);
  db.close();
  const changed = (await takeBackup({ from: { kind: 'sqlite', path: at('fine.db') }, key: KEY, directory, now: () => new Date(Date.now() + 5000) })).file;
  const said = /tenant\/demo-shop: hash_mismatch at record 423: 1 finding that is not listed one by one: the content does not match its hash: the record was changed/;
  await assert.rejects(restoreBackup({ file: changed, key: KEY, into: { kind: 'sqlite', path: at('refused.db') }, signer }), (error) => isPlatformError(error) && error.code === 'integrity_failed' && said.test(error.message) ? true : assert.fail(String(error)));
  // Accepted by the name of its ledger, it is restored, and what is wrong stays said.
  const accepted = await restoreBackup({ file: changed, key: KEY, into: { kind: 'sqlite', path: at('accepted.db') }, signer, acceptDamage: ['tenant/demo-shop'] });
  assert.equal(accepted.damage.length, 1);
  assert.match(accepted.damage[0] ?? '', said);
});
