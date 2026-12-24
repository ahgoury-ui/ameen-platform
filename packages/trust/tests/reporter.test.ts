/**
 * The reporter of integrity failures, wired as decision 0014 says: it records the refusal on the
 * platform ledger. Whatever the reporter does, the ledger it is told about goes on answering.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, isPlatformError, platformScope, withTenant, type AuditEntry, type Tenant, type TenantId } from '@ameen/kernel';
import type { AuditLedger, LedgerRecord } from '../src/index.js';
import { SHOP, START, appendEntries, entry, fixture, rejectsWith, turns, within, type Fixture } from './helpers.js';

const tenant = (id: string): Tenant => ({ id: id as TenantId, displayName: id, mode: 'demo', status: 'active' }) as Tenant;

const refused = (ledger: string, code: string): AuditEntry => ({
  type: 'trust.ledger.refused',
  actor: { kind: 'system', id: 'trust' },
  subject: `ledger:${ledger}`,
  data: { error: code },
  occurredAt: new Date(START).toISOString(),
});

/** A fixture whose reporter appends to the platform ledger and notes how that went. */
async function wired(): Promise<{ f: Fixture; told: string[]; outcomes: string[] }> {
  const told: string[] = [];
  const outcomes: string[] = [];
  const own: { ledger?: AuditLedger } = {};
  const f = await fixture({
    onIntegrityFailure: async (ledger, error) => {
      told.push(ledger);
      await (own.ledger as AuditLedger).appendPlatform(platformScope(), refused(ledger, error.code)).then(
        () => outcomes.push('recorded'),
        (failure: unknown) => outcomes.push(isPlatformError(failure) ? failure.code : 'other'),
      );
    },
  });
  own.ledger = f.ledger;
  return { f, told, outcomes };
}

function cut(stream: { events: unknown[]; last: number }, to: number): void {
  stream.events.splice(to);
  stream.last = to;
}

test('a refusal of a damaged tenant ledger is recorded on the platform ledger by the reporter, and the refusal does not wait for it', async () => {
  const { f, told, outcomes } = await wired();
  await appendEntries(f, f.shop, 4);
  cut(f.stream(), 2);
  await rejectsWith(within(f.ledger.append(f.shop, entry(5))), ErrorCodes.INTEGRITY_FAILED);
  await turns();
  assert.deepEqual([told, outcomes], [['tenant/demo-shop'], ['recorded']]);
  const platform = f.platformLog.stream.events.map((event) => (event.data as unknown as LedgerRecord).body);
  assert.deepEqual(platform.map((body) => [body['type'], body['subject']]), [['trust.ledger.refused', 'ledger:tenant/demo-shop']]);
});

test('when the platform ledger itself is damaged, the reporter that appends to it is refused too: nothing hangs and reporting ends', async () => {
  const { f, told, outcomes } = await wired();
  for (let n = 1; n <= 4; n += 1) await f.ledger.appendPlatform(platformScope(), entry(n));
  cut(f.platformLog.stream, 2);
  await rejectsWith(within(f.ledger.appendPlatform(platformScope(), entry(5)), 'the refused append'), ErrorCodes.INTEGRITY_FAILED);
  await turns();
  // The reporter was told once; its own append was refused and came back to it, and was not reported to it again.
  assert.deepEqual([told, outcomes], [['platform'], [ErrorCodes.INTEGRITY_FAILED]]);
  await rejectsWith(within(f.ledger.appendPlatform(platformScope(), entry(6)), 'the next append'), ErrorCodes.INTEGRITY_FAILED);
  await turns();
  assert.deepEqual([told, outcomes], [['platform', 'platform'], [ErrorCodes.INTEGRITY_FAILED, ErrorCodes.INTEGRITY_FAILED]]);
  assert.equal(f.platformLog.stream.events.length, 2, 'nothing was written to the damaged ledger');
  // A tenant's ledger is not held up by any of it.
  await within(f.ledger.append(f.shop, entry(1)));
});

test('a reporter that throws, or never answers, changes nothing for the ledger: the refusal comes back and other ledgers go on', async () => {
  let calls = 0;
  const f = await fixture({
    onIntegrityFailure: () => {
      calls += 1;
      if (calls === 1) throw new Error('the reporter is broken');
      return new Promise<void>(() => undefined);
    },
  });
  await appendEntries(f, f.shop, 4);
  cut(f.stream(), 2);
  for (const attempt of [1, 2, 3]) {
    await rejectsWith(within(f.ledger.append(f.shop, entry(5)), `refusal ${attempt}`), ErrorCodes.INTEGRITY_FAILED);
    await turns(20);
    assert.equal(calls, attempt, 'each refusal is reported, though an earlier report never ended');
  }
  await rejectsWith(within(f.ledger.checkpoint(f.shop)), ErrorCodes.INTEGRITY_FAILED);
  await within(f.ledger.append(f.hotel, entry(1)));
});

test('the reporter is called when the ledger is free again: it can read the very ledger it is told about', async () => {
  const seen: number[] = [];
  const own: { f?: Fixture } = {};
  const f = await fixture({
    onIntegrityFailure: async () => {
      const g = own.f as Fixture;
      // Waits for the ledger like any other work on it would.
      await g.ledger.checkpoint(g.shop).catch(() => undefined);
      seen.push((await g.ledger.read(g.shop)).bounds.last);
    },
  });
  own.f = f;
  await appendEntries(f, f.shop, 4);
  cut(f.stream(), 2);
  await rejectsWith(within(f.ledger.purge(f.shop, { before: new Date(START).toISOString() })), ErrorCodes.INTEGRITY_FAILED);
  await turns();
  assert.deepEqual(seen, [2]);
});

test('a refusal inside a tenant\'s flow reaches the platform ledger: the reporter runs where the ledger was made, not in that tenant\'s flow', async () => {
  const { f, told, outcomes } = await wired();
  await appendEntries(f, f.shop, 4);
  cut(f.stream(), 2);
  // The work of a turn: everything runs for the tenant, and the platform scope is refused there.
  await withTenant(tenant(SHOP), async () => {
    assert.throws(() => platformScope());
    await rejectsWith(within(f.ledger.append(f.shop, entry(5))), ErrorCodes.INTEGRITY_FAILED);
    await turns();
  });
  assert.deepEqual([told, outcomes], [['tenant/demo-shop'], ['recorded']]);
  assert.equal(f.platformLog.stream.events.length, 1, 'the refusal is on the platform ledger');
  assert.equal(f.ledger.unreportedRefusals(), 0);
});

test('a reporter that fails does not vanish: the ledger counts the refusals it did not take', async () => {
  let broken = true;
  const f = await fixture({
    onIntegrityFailure: async () => {
      if (broken) throw new Error('the alert channel is away');
    },
  });
  await appendEntries(f, f.shop, 4);
  cut(f.stream(), 2);
  assert.equal(f.ledger.unreportedRefusals(), 0);
  for (const expected of [1, 2]) {
    await rejectsWith(within(f.ledger.append(f.shop, entry(5))), ErrorCodes.INTEGRITY_FAILED);
    await turns(20);
    assert.equal(f.ledger.unreportedRefusals(), expected);
  }
  broken = false;
  await rejectsWith(within(f.ledger.append(f.shop, entry(5))), ErrorCodes.INTEGRITY_FAILED);
  await turns(20);
  assert.equal(f.ledger.unreportedRefusals(), 2, 'a report that was taken is not counted');
});

test('what the ledger was given and calls later runs where the ledger was made: the checkpoint reporter and the signer, inside a tenant\'s flow', async () => {
  const good = await fixture();
  let alive = true;
  const scopes: string[] = [];
  // A signer and a reporter that need the platform scope, as a key service or a platform alert would.
  const signer = {
    sign: async (message: string) => {
      scopes.push(`sign:${typeof platformScope()}`);
      if (!alive) throw new Error('the key service is down');
      return good.signer.sign(message);
    },
    publicKeys: async () => (scopes.push(`keys:${typeof platformScope()}`), good.signer.publicKeys()),
  };
  const f = await fixture({ signer, checkpointEvery: 2, onCheckpointFailure: () => void scopes.push(`failure:${typeof platformScope()}`) });
  scopes.length = 0;
  await withTenant(tenant(SHOP), async () => {
    await appendEntries(f, f.shop, 2);
    assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
    alive = false;
    await appendEntries(f, f.shop, 2, 3);
  });
  assert.deepEqual([...new Set(scopes)], ['sign:object', 'keys:object', 'failure:object']);
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.kind), ['entry', 'entry', 'checkpoint', 'entry', 'entry']);
});
