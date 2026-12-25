/**
 * Recovery of a damaged ledger: it goes on only by a decision of two people on exactly the damage
 * that is there, the damage stays on show for good, and nothing new hides behind it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, type JsonObject } from '@ameen/kernel';
import { STATE_NAMESPACE, verifyLedgerExport, type LedgerRecord } from '../src/index.js';
import { DAY, SHOP, START, appendEntries, codesOf, entry, exportText, fixture, forgeChain, rejectsWith, replaceStored, secondNode, type Fixture } from './helpers.js';

const LEDGER = `tenant/${SHOP}`;
const iso = (ms: number): string => new Date(ms).toISOString();
const decided = { reason: 'a disk fault, restored from no backup', approvedBy: ['platform:op-1', 'platform:op-2'] };
const recordsIn = (f: Fixture): LedgerRecord[] => f.stream().events.map((event) => event.data as unknown as LedgerRecord);

async function written(): Promise<Fixture> {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  await f.ledger.checkpoint(f.shop);
  await appendEntries(f, f.shop, 3, 6);
  return f;
}

function alter(f: Fixture, sequence: number, subject = 'altered'): void {
  const stream = f.stream();
  stream.events = stream.events.map((event) => {
    if (event.sequence !== sequence) return event;
    const record = event.data as unknown as LedgerRecord;
    return { ...event, data: { ...record, body: { ...record.body, subject } } as unknown as JsonObject };
  });
}

async function recover(f: Fixture): Promise<void> {
  const { damaged, state } = await f.ledger.damage(f.shop);
  assert.equal(damaged, true);
  await f.ledger.recover(f.shop, { ...decided, state });
}

async function worksAgain(f: Fixture, label: string): Promise<void> {
  await f.ledger.append(f.shop, entry(50));
  await f.ledger.checkpoint(f.shop);
  const result = await f.ledger.verify(f.shop);
  assert.deepEqual(result.findings, [], label);
  assert.equal(result.recoveries, 1, label);
  assert.ok(result.notices.some((notice) => /signed recovery at record/.test(notice)), label);
  const offline = verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: f.keys });
  assert.deepEqual([offline.ok, offline.accepted.length, offline.recoveries], [true, result.accepted.length, 1], label);
}

const DAMAGE: Readonly<Record<string, { readonly damage: (f: Fixture) => void; readonly accepted: readonly string[]; readonly notice?: RegExp }>> = {
  'an altered record': { damage: (f) => alter(f, 3), accepted: ['hash_mismatch@3'] },
  'an altered last record': { damage: (f) => alter(f, 9), accepted: ['hash_mismatch@9'] },
  'rows gone from the middle': { damage: (f) => void f.stream().events.splice(2, 2), accepted: ['records_missing@5', 'broken_link@5'] },
  'the front gone': {
    damage: (f) => {
      f.stream().events.splice(0, 2);
      f.stream().firstRetained = 3;
    },
    accepted: ['unauthorised_gap@3'],
  },
  'the end gone': {
    damage: (f) => {
      f.stream().events.splice(4);
      f.stream().last = 4;
    },
    accepted: [],
    notice: /loss of records 5 to 9/,
  },
  'everything gone': {
    damage: (f) => {
      f.stream().events.splice(0);
      Object.assign(f.stream(), { last: 0, firstRetained: 1 });
    },
    accepted: [],
    notice: /loss of records 1 to 9/,
  },
  'all of it rewritten by someone without the key': {
    damage: (f) => replaceStored(f.stream(), forgeChain(LEDGER, Array.from({ length: 9 }, (_, n) => ({ body: { ...entry(n), subject: 'forged' } as never })))),
    accepted: [],
    notice: /witness_mismatch/,
  },
};

for (const [name, { damage, accepted, notice }] of Object.entries(DAMAGE)) {
  test(`recovery from ${name}: every node goes on, and the damage is on show here and in an export`, async () => {
    const f = await written();
    const other = await secondNode(f);
    await other.ledger.append(other.shop, entry(9));
    f.stream().events.splice(9);
    f.stream().last = 9;
    damage(f);
    await recover(f);
    await worksAgain(f, 'this node');
    await other.ledger.append(other.shop, entry(51));
    assert.equal((await other.ledger.verify(other.shop)).ok, true, 'the other node');
    const result = await f.ledger.verify(f.shop);
    assert.deepEqual(result.accepted.map(({ code, sequence }) => `${code}@${sequence}`), accepted);
    if (notice) assert.ok(result.notices.some((text) => notice.test(text)), result.notices.join('\n'));
    const fresh = await secondNode(f);
    await fresh.ledger.append(fresh.shop, entry(52));
  });
}

test('what a recovery accepts is that damage and no other: the same record changed again, its neighbour rewritten, or a record elsewhere is new damage', async () => {
  const f = await written();
  alter(f, 3);
  await recover(f);
  const keep = f.stream().events;
  alter(f, 3, 'altered again');
  assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['hash_mismatch']);
  f.stream().events = keep;
  alter(f, 4);
  assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['hash_mismatch']);

  const g = await written();
  g.stream().events.splice(2, 1);
  await recover(g);
  assert.equal((await g.ledger.verify(g.shop)).ok, true);
  // One more row gone next to the gap: the link at record 4 was broken before, and is broken over other content now.
  g.stream().events.splice(1, 1);
  assert.deepEqual(codesOf(await g.ledger.verify(g.shop)), ['broken_link', 'records_missing']);
});

test('a recovery is refused with one person, on a healthy ledger, on other damage than was decided on, and where records cannot be read', async () => {
  const f = await written();
  const healthy = await f.ledger.damage(f.shop);
  assert.equal(healthy.damaged, false);
  await rejectsWith(() => f.ledger.recover(f.shop, { ...decided, state: healthy.state }), ErrorCodes.CONFLICT);
  alter(f, 3);
  const { state } = await f.ledger.damage(f.shop);
  await rejectsWith(() => f.ledger.recover(f.shop, { ...decided, approvedBy: ['platform:op-1', 'platform:op-1'], state }), ErrorCodes.VALIDATION_FAILED);
  alter(f, 4);
  await rejectsWith(() => f.ledger.recover(f.shop, { ...decided, state }), ErrorCodes.CONFLICT);
  assert.equal(f.stream().last, 9);

  const g = await written();
  g.stream().events[2] = { ...g.stream().events[2]!, data: { nothing: true } };
  const damage = await g.ledger.damage(g.shop);
  assert.match(damage.beyondRecovery ?? '', /cannot be read/);
  await rejectsWith(() => g.ledger.recover(g.shop, { ...decided, state: damage.state }), ErrorCodes.INTEGRITY_FAILED);
  assert.equal(g.stream().last, 9);
});

test('a decision about a ledger whose end is lost or not as it was seen names that end: records without a signature that are rewritten meanwhile make it stale', async () => {
  const forgeAfter = (f: Fixture, from: number, subject: string): void => {
    const stream = f.stream();
    const kept = recordsIn(f).slice(0, from);
    const before = kept.at(-1) as LedgerRecord;
    const forged = forgeChain(LEDGER, stream.events.slice(from).map(() => ({ body: { ...entry(1), subject } as never })), before);
    stream.events = stream.events.map((event, n) => (n < from ? event : { ...event, data: forged[n - from] as unknown as JsonObject }));
  };
  for (const cut of [1, 0]) {
    const f = await written();
    // Records 7 to 9 came after the last checkpoint. The last may be gone; what is left of them is changed.
    f.stream().events.splice(9 - cut);
    f.stream().last = 9 - cut;
    if (cut === 0) forgeAfter(f, 6, 'forged once');
    const { damaged, state } = await f.ledger.damage(f.shop);
    assert.equal(damaged, true);
    forgeAfter(f, 6, 'forged after the decision');
    await rejectsWith(() => f.ledger.recover(f.shop, { ...decided, state }), ErrorCodes.CONFLICT);
    await recover(f);
  }
});

test('records added to a ledger damaged further back do not make the decision stale', async () => {
  const f = await written();
  alter(f, 3);
  const { state } = await f.ledger.damage(f.shop);
  await f.ledger.append(f.shop, entry(10));
  await f.ledger.recover(f.shop, { ...decided, state });
  assert.equal((await f.ledger.verify(f.shop)).ok, true);
});

test('a recovery cut off before the ledger is remembered from there is finished by asking again, and is written once', async () => {
  const f = await written();
  f.stream().events.splice(4);
  f.stream().last = 4;
  const { state } = await f.ledger.damage(f.shop);
  f.storage.intercept = async (name) => {
    if (name === 'kv.set') throw new Error('cut off');
  };
  await assert.rejects(f.ledger.recover(f.shop, { ...decided, state }));
  f.storage.intercept = undefined;
  const fresh = await secondNode(f);
  await rejectsWith(() => fresh.ledger.append(fresh.shop, entry(5)), ErrorCodes.INTEGRITY_FAILED, 'not yet');
  for (let n = 0; n < 2; n += 1) await fresh.ledger.recover(fresh.shop, { ...decided, state });
  assert.equal(recordsIn(f).filter(({ kind }) => kind === 'recovery').length, 1);
  await worksAgain(fresh, 'after the second try');
});

test('a recovery made without the signing key accounts for nothing, and does not make a running node forget what it saw', async () => {
  const f = await written();
  const records = recordsIn(f).slice(0, 4);
  const last = records[3]!;
  const statement = { ledger: LEDGER, sequence: 4, hash: last.hash, accepted: [], noted: [], state: last.hash, reason: 'x', approvedBy: ['a', 'b'], recoveredAt: iso(START) };
  const signature = recordsIn(f)[5]!.body['signature'];
  const forged = forgeChain(LEDGER, [{ kind: 'recovery', body: { statement, signature } as never }], last);
  replaceStored(f.stream(), [...records, ...forged]);
  f.storage.partition(SHOP).kv.set(`${STATE_NAMESPACE}\u0000ledger.checkpoint`, { value: { sequence: 5, hash: forged[0]!.hash, recovery: 5 } as never, version: 9 });
  assert.ok(codesOf(await f.ledger.verify(f.shop)).includes('recovery_invalid'));
  await rejectsWith(() => f.ledger.append(f.shop, entry(6)), ErrorCodes.INTEGRITY_FAILED);
});

test('a purge after a recovery leaves a ledger that verifies, also when it would have ended at the gap', async () => {
  const f = await written();
  f.stream().events.splice(2, 2);
  f.clock.advance(10 * DAY);
  await recover(f);
  // Everything before the recovery is old: records 1 to 9 with 3 and 4 missing.
  await f.ledger.purge(f.shop, { before: iso(START + DAY) });
  const result = await f.ledger.verify(f.shop);
  assert.deepEqual([result.ok, result.firstSequence, result.accepted.length], [true, 10, 0]);

  // The gap lies where the old records end: the cut moves back to a record that the next one continues.
  const g = await fixture();
  await appendEntries(g, g.shop, 3);
  g.clock.advance(5 * DAY);
  await appendEntries(g, g.shop, 4, 4);
  g.stream().events.splice(3, 1);
  await recover(g);
  await g.ledger.purge(g.shop, { before: iso(START + DAY) });
  const after = await g.ledger.verify(g.shop);
  assert.deepEqual([after.ok, after.firstSequence], [true, 3]);
  assert.deepEqual(after.accepted.map(({ sequence }) => sequence), [5, 5]);
});

test('a beginning that was cut off before it was remembered is finished by the next try, also when the ledger went on since; an emptied one is not begun again', async () => {
  const twice = { reason: 'the tenant left', approvedBy: ['platform:op-1', 'platform:op-2'] };
  const place = `${STATE_NAMESPACE}\u0000ledger.checkpoint`;
  for (const later of [0, 3]) {
    const f = await written();
    const other = await secondNode(f);
    await other.ledger.append(other.shop, entry(9));
    const { kv } = f.storage.partition(SHOP);
    replaceStored(f.stream(), []);
    Object.assign(f.stream(), { last: 0, firstRetained: 1 });
    kv.delete(place);
    const { set } = f.storage.kv;
    f.storage.kv.set = async () => {
      throw new Error('the process ended');
    };
    await assert.rejects(f.ledger.begin(f.shop, twice));
    f.storage.kv.set = set;
    if (later > 0) {
      // A node that never knew the ledger before it takes the new one as it is, and remembers a checkpoint of its own.
      const fresh = await secondNode(f);
      await appendEntries(fresh, fresh.shop, later);
      await fresh.ledger.checkpoint(fresh.shop);
    }
    await rejectsWith(() => other.ledger.append(other.shop, entry(1)), ErrorCodes.INTEGRITY_FAILED);
    await f.ledger.begin(f.shop, twice);
    await other.ledger.append(other.shop, entry(1));
    await f.ledger.append(f.shop, entry(2));
    const result = await other.ledger.verify(other.shop);
    assert.deepEqual([result.ok, result.recoveries, recordsIn(f).filter(({ kind }) => kind === 'recovery').length], [true, 1, 1]);
    assert.equal((kv.get(place)?.value as unknown as { sequence: number }).sequence, later > 0 ? 6 : 2, 'the last checkpoint stays the one that is remembered');
    replaceStored(f.stream(), []);
    Object.assign(f.stream(), { last: 0, firstRetained: 1 });
    await f.ledger.begin(f.shop, twice);
    assert.equal(recordsIn(f).length, 0, 'nothing is signed over a ledger that was emptied');
    assert.equal((await f.ledger.damage(f.shop)).damaged, true);
  }
});

test('a tenant made again under the id of an erased one begins a ledger that every running node takes, however often that happens', async () => {
  const f = await written();
  const other = await secondNode(f);
  await other.ledger.append(other.shop, entry(9));
  const erase = (): void => {
    replaceStored(f.stream(), []);
    Object.assign(f.stream(), { last: 0, firstRetained: 1 });
    f.storage.partition(SHOP).kv.delete(`${STATE_NAMESPACE}\u0000ledger.checkpoint`);
  };
  for (const round of [1, 2]) {
    erase();
    // Without the record it is what it looks like: a ledger somebody cut off.
    await rejectsWith(() => other.ledger.append(other.shop, entry(1)), ErrorCodes.INTEGRITY_FAILED);
    await rejectsWith(() => f.ledger.begin(f.shop, { reason: 'erased', approvedBy: ['a', 'a'] }), ErrorCodes.VALIDATION_FAILED);
    f.clock.advance(1000);
    await f.ledger.begin(f.shop, { reason: 'the tenant left', approvedBy: ['platform:op-1', 'platform:op-2'] });
    await f.ledger.begin(f.shop, { reason: 'the tenant left', approvedBy: ['platform:op-1', 'platform:op-2'] });
    await f.ledger.append(f.shop, entry(round));
    await other.ledger.append(other.shop, entry(round + 1));
    const result = await other.ledger.verify(other.shop);
    assert.deepEqual([result.ok, result.recoveries, recordsIn(f).map(({ kind }) => kind)], [true, 1, ['recovery', 'checkpoint', 'entry', 'entry']]);
    assert.ok(result.notices.some((notice) => /begins again.*platform:op-1 and platform:op-2/.test(notice)), result.notices.join());
  }
});
