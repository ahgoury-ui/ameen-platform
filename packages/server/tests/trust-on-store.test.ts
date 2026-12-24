/**
 * Trust on the real store adapters. Trust is built against the kernel's storage port and tested in
 * its own package with a fake of it; this is where the two packages of one layer meet (decision 0001).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { createManualClock, cryptoRegistry, platformScope, tenantScope, type ManualClock, type StoragePort } from '@ameen/kernel';
import { MemoryStore, SqliteStore, type StoreAdapter } from '@ameen/store';
import { PURGE_QUEUE, availableSigningAlgorithms, createLocalSigner, createTrust, verifyLedgerExport, type Trust } from '@ameen/trust';

const START = Date.parse('2026-12-24T08:00:00.000Z');
const DAY = 86_400_000;
const STAFF = { kind: 'staff', id: 'staff-1' } as const;
const iso = (ms: number): string => new Date(ms).toISOString();

interface World {
  readonly clock: ManualClock;
  /** Two handles on the same data: two nodes. */
  readonly nodes: readonly [Trust, Trust];
  readonly storage: StoragePort;
  readonly keys: Awaited<ReturnType<ReturnType<typeof createLocalSigner>['publicKeys']>>;
}

type Open = (t: TestContext, clock: ManualClock) => Promise<readonly [StoreAdapter, StoreAdapter]>;

const ADAPTERS: Readonly<Record<string, Open>> = {
  memory: async (_t, clock) => {
    const store = new MemoryStore({ clock });
    return [store, store];
  },
  sqlite: async (t, clock) => {
    const directory = mkdtempSync(join(tmpdir(), 'ameen-trust-'));
    const open = (): SqliteStore => new SqliteStore({ path: join(directory, 'store.db'), clock, durable: false });
    const stores = [open(), open()] as const;
    await stores[0].platform.migrate(platformScope());
    t.after(async () => {
      for (const store of stores) await store.platform.close(platformScope());
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    return stores;
  },
};

async function world(t: TestContext, open: Open): Promise<World> {
  const clock = createManualClock(START);
  const stores = await open(t, clock);
  const signer = createLocalSigner(availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: 'ledger-2026' }).privateKey));
  const node = (store: StoreAdapter): Trust => createTrust({ storage: store.storage, signer, clock, checkpointEvery: 10 });
  return { clock, nodes: [node(stores[0]), node(stores[1])], storage: stores[0].storage, keys: await signer.publicKeys() };
}

async function exportOf(trust: Trust, tenant: string): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of trust.ledger.export(tenantScope(tenant))) lines.push(line);
  return lines;
}

for (const [name, open] of Object.entries(ADAPTERS)) {
  test(`${name}: two nodes append at once to two tenants, and each ledger is one chain that verifies alone`, async (t) => {
    const { nodes, keys } = await world(t, open);
    const writes: Promise<{ sequence: number }>[] = [];
    for (let n = 0; n < 30; n += 1) {
      const tenant = n % 3 === 0 ? 'demo-hotel' : 'demo-shop';
      writes.push((nodes[n % 2] as Trust).ledger.append(tenantScope(tenant), { type: 'orders.rule.changed', actor: STAFF, subject: `rule:${n}`, data: { n }, occurredAt: iso(START) }));
    }
    await Promise.all(writes);
    for (const [tenant, entries] of [['demo-shop', 20], ['demo-hotel', 10]] as const) {
      const stored = await nodes[1].ledger.verify(tenantScope(tenant));
      assert.deepEqual(stored.findings, [], tenant);
      const result = verifyLedgerExport(await exportOf(nodes[0], tenant), { trustedKeys: keys, expectLedger: `tenant/${tenant}` });
      assert.deepEqual(result.findings, [], tenant);
      assert.equal(result.records - result.checkpoints, entries, tenant);
      assert.equal(result.lastSequence, result.records, 'no sequence was skipped or used twice');
    }
  });

  test(`${name}: consent, a data-subject request and a retention run work on the store, and the purged ledger verifies`, async (t) => {
    const { nodes: [trust], clock, storage, keys } = await world(t, open);
    const shop = tenantScope('demo-shop');
    await trust.consent.draftVersion(shop, { purpose: 'support', version: 'v1', texts: { en: 'Text.' }, actor: STAFF });
    await trust.consent.activateVersion(shop, { purpose: 'support', version: 'v1', actor: STAFF });
    await trust.consent.grant(shop, { subjectId: 'cust-7', purpose: 'support', version: 'v1', locale: 'en', channel: 'web' });
    assert.equal((await trust.consent.check(shop, { subjectId: 'cust-7', purpose: 'support' })).granted, true);
    assert.equal((await trust.consent.check(tenantScope('demo-hotel'), { subjectId: 'cust-7', purpose: 'support' })).granted, false);

    const first = await trust.requests.open(shop, { subjectId: 'cust-7', type: 'access', channel: 'web', actor: STAFF });
    clock.advance(DAY);
    const second = await trust.requests.open(shop, { subjectId: 'cust-8', type: 'erasure', channel: 'web', actor: STAFF });
    assert.deepEqual((await trust.requests.list(shop, { status: 'open' })).items.map((request) => request.id), [first.id, second.id]);
    const { data } = await trust.requests.fulfil(shop, first.id, { actor: STAFF });
    assert.equal((data?.['consent'] as unknown[]).length, 1);
    clock.advance(30 * DAY + 1);
    assert.deepEqual((await trust.requests.sweepOverdue(shop)).map((request) => request.id), [second.id]);

    await trust.retention.setSchedule(shop, { ledger: 10, jobs: 10, requests: 10 }, STAFF);
    const stale = await storage.jobs.enqueue(shop, { queue: 'mail', payload: {} });
    const [mail] = await storage.jobs.lease(shop, 'mail', { workerId: 'w', leaseMs: 60_000 });
    assert.ok(mail);
    await storage.jobs.complete(shop, mail);
    clock.advance(20 * DAY);
    await trust.retention.schedulePurge(shop);
    const [job] = await storage.jobs.lease(shop, PURGE_QUEUE, { workerId: 'w', leaseMs: 60_000 });
    assert.ok(job);
    const run = await trust.retention.handlePurgeJob(shop, job);
    assert.deepEqual(run.failed, {});
    assert.deepEqual([run.removed['jobs'], run.removed['requests']], [1, 1]);
    assert.ok((run.removed['ledger'] ?? 0) >= 6);
    assert.equal(await storage.jobs.get(shop, stale), undefined);
    assert.equal(await trust.requests.get(shop, first.id), undefined);
    assert.equal((await trust.requests.get(shop, second.id))?.status, 'open');

    const stored = await trust.ledger.verify(shop);
    assert.deepEqual(stored.findings, []);
    assert.ok(stored.firstSequence > 1);
    const exported = verifyLedgerExport(await exportOf(trust, 'demo-shop'), { trustedKeys: keys });
    assert.deepEqual(exported.findings, []);
    assert.equal(exported.purges, 1);
  });
}

test('sqlite: a ledger cut short in the database is not continued, exported or purged, and still fails to verify afterwards', async (t) => {
  const clock = createManualClock(START);
  const directory = mkdtempSync(join(tmpdir(), 'ameen-trust-'));
  const path = join(directory, 'store.db');
  const store = new SqliteStore({ path, clock, durable: false });
  await store.platform.migrate(platformScope());
  t.after(async () => {
    await store.platform.close(platformScope());
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const signer = createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-2026' }).privateKey]);
  const reported: string[] = [];
  const open = (): Trust => createTrust({ storage: store.storage, signer, clock, checkpointEvery: 5, onIntegrityFailure: (ledger) => void reported.push(ledger) });
  const scope = tenantScope('demo-shop');
  const add = (trust: Trust, n: number) => trust.ledger.append(scope, { type: 'orders.rule.changed', actor: STAFF, subject: `rule:${n}`, data: { n }, occurredAt: iso(START) });
  const running = open();
  for (let n = 1; n <= 12; n += 1) await add(running, n);
  assert.deepEqual((await running.ledger.verify(scope)).findings, []);

  // Someone with the database removes everything after record 3 and tells the store that this is the end.
  const database = new DatabaseSync(path);
  database.exec("DELETE FROM events WHERE stream = 'trust.ledger' AND sequence > 3; UPDATE event_streams SET last_sequence = 3 WHERE stream = 'trust.ledger';");
  database.close();

  const codes = async (trust: Trust): Promise<string[]> => (await trust.ledger.verify(scope)).findings.map((finding) => finding.code);
  for (const trust of [running, open()]) {
    assert.deepEqual(await codes(trust), ['truncated']);
    // Two ordinary appends would reach the next automatic checkpoint.
    for (const n of [13, 14]) await assert.rejects(add(trust, n), { code: 'integrity_failed' });
    await assert.rejects(exportOf(trust, 'demo-shop'), { code: 'integrity_failed' });
    await assert.rejects(trust.ledger.purge(scope, { before: iso(START + DAY) }), { code: 'integrity_failed' });
    const after = await trust.ledger.verify(scope);
    assert.deepEqual([after.ok, after.lastSequence, after.findings.map((finding) => finding.code)], [false, 3, ['truncated']]);
  }
  assert.ok(reported.length >= 8 && reported.every((ledger) => ledger === 'tenant/demo-shop'));
});
