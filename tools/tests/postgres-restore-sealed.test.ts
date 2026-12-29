/** A backup of sealed rows on PostgreSQL in which one record of one tenant's ledger does not open: the restore names it, takes it by name, and the others come back. Run with `npm run test:postgres`. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, createLocalKeyService, cryptoRegistry, isoTimestamp, memoryKeyVault, platformScope, systemClock, tenantScope } from '@ameen/kernel';
import { RESERVED_TENANT, makeSigningKeys, restoreBackup, takeBackup } from '@ameen/server';
import { PostgresStore, type SealingOptions } from '@ameen/store';
import { createLocalSigner, createTrust } from '@ameen/trust';
import { createPlatformLog } from '../../packages/server/src/platform-log.js';
import { backupUrl, createDatabase, query, withPostgres, type TestDatabase } from '../../packages/store/tests/postgres-admin.js';

const MARK = 'The desk opens at nine.';
const code = (expected: string) => (error: unknown): boolean => error instanceof PlatformError && error.code === expected;

await withPostgres('PostgreSQL: a restore of sealed rows with one record that does not open', async () => {
  test('on PostgreSQL a changed record of one sealed ledger is damage of that tenant: named with its record, accepted by name, and the others come back and work', { timeout: 5 * 60_000 }, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'ameen-restore-sealed-'));
    const made: TestDatabase[] = [];
    const database = async (name: string, migrated: boolean): Promise<TestDatabase> => (made.push(await createDatabase(name, { pgvector: false, rowLevelSecurity: true, migrated })), made.at(-1) as TestDatabase);
    t.after(async () => {
      for (const one of made) await one.drop();
      rmSync(directory, { recursive: true, force: true });
    });
    const sealing: SealingOptions = { keys: createLocalKeyService(memoryKeyVault()), plan: { indexed: () => [] } };
    const signer = createLocalSigner(makeSigningKeys('test'));
    const key = cryptoRegistry.randomBytes(32);
    const on = async <T>(url: string, work: (store: PostgresStore) => Promise<T>): Promise<T> => {
      const store = new PostgresStore({ url, poolSize: 3, sealing });
      try {
        return await work(store);
      } finally {
        await store.platform.close(platformScope());
      }
    };
    const trustOn = (store: PostgresStore) => createTrust({ storage: store.storage, signer, platformLog: createPlatformLog(store.storage), platformTenant: RESERVED_TENANT, checkpointEvery: 5 });
    const event = (n: number, now: string) => ({ type: 'test.happened', actor: { kind: 'system' as const, id: 'test' }, subject: `thing:${n}`, data: { n }, occurredAt: now });

    const live = await database('restore_sealed_live', true);
    await on(live.service, async (store) => {
      const trust = trustOn(store);
      const now = isoTimestamp(systemClock);
      for (const id of ['demo-shop', 'demo-bank']) {
        const scope = tenantScope(id);
        await store.platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { piiPolicy: 'mask', retentionDays: 30 }, createdAt: now, updatedAt: now } as never);
        for (let n = 0; n < 4; n += 1) await trust.ledger.append(scope, event(n, now));
        await store.storage.kv.set(scope, 'notes', 'n1', MARK);
      }
      await trust.ledger.appendPlatform(platformScope(), { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: 'platform', data: {}, occurredAt: now });
    });
    // Whoever can write the database changes one sealed record.
    const place = "tenant_id = 'demo-bank' AND stream = 'trust.ledger' AND sequence = 2";
    const [row] = await query<{ data: string }>(live.admin, `SELECT data FROM ameen.events WHERE ${place}`);
    const sealed = JSON.parse(row?.data ?? '') as { $sealed: { ciphertext: string } };
    const changed = `${sealed.$sealed.ciphertext.startsWith('A') ? 'B' : 'A'}${sealed.$sealed.ciphertext.slice(1)}`;
    await query(live.admin, [`UPDATE ameen.events SET data = $1 WHERE ${place}`, [JSON.stringify({ $sealed: { ...sealed.$sealed, ciphertext: changed } })]]);
    const { file } = await takeBackup({ from: { kind: 'postgres', url: backupUrl(live) }, key, directory });

    const into = async (name: string, acceptDamage: string[]) => {
      const target = await database(name, false);
      return { target, done: restoreBackup({ file, key, into: { kind: 'postgres', url: target.owner }, serviceUrl: target.service, signer, sealing, acceptDamage }) };
    };
    await assert.rejects((await into('restore_sealed_refused', [])).done, (error: unknown) => code(ErrorCodes.INTEGRITY_FAILED)(error)
      && /nothing was restored:\ntenant\/demo-bank: .*record 2\b.*does not open/.test((error as Error).message) && !/tenant\/demo-shop|platform:/.test((error as Error).message));
    await assert.rejects((await into('restore_sealed_other', ['tenant/demo-shop'])).done, code(ErrorCodes.INTEGRITY_FAILED));

    const { target, done } = await into('restore_sealed_taken', ['tenant/demo-bank']);
    assert.deepEqual((await done).ledgers.map(({ ledger, records }) => [ledger, records > 0]), [['platform', true], ['tenant/demo-shop', true]]);
    await on(target.service, async (store) => {
      const trust = trustOn(store);
      const [shop, bank] = [tenantScope('demo-shop'), tenantScope('demo-bank')];
      assert.equal((await store.storage.kv.get(shop, 'notes', 'n1'))?.value, MARK);
      const before = (await trust.ledger.verify(shop)).records;
      await trust.ledger.append(shop, event(9, isoTimestamp(systemClock)));
      const verified = await trust.ledger.verify(shop);
      assert.deepEqual([verified.findings.length, verified.records > before], [0, true]);
      await assert.rejects(trust.ledger.verify(bank), code(ErrorCodes.INTEGRITY_FAILED));
      await assert.rejects(trust.ledger.append(bank, event(9, isoTimestamp(systemClock))), code(ErrorCodes.INTEGRITY_FAILED));
    });
  });
});
