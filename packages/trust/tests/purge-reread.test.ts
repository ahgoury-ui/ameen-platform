/**
 * A purge signs for nothing it did not verify: what somebody with the database and no key changes
 * between the verification of the ledger and the moment the purge reads it again, with the ledger
 * held, stops the purge. See decision 0059.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, type JsonObject, type PlatformError } from '@ameen/kernel';
import { recordDigest, verifyChain, type LedgerRecord, type LedgerVerification } from '../src/index.js';
import { DAY, START, appendEntries, fixture, interleave, rejectsWith, secondNode, type Fixture } from './helpers.js';
import { HOUR, busy, healthy, iso, recordsIn, recover, takenOut } from './order-kit.js';

type Stored = Fixture extends { stream(): infer S } ? S : never;
type Change = (stream: Stored, records: readonly LedgerRecord[]) => void;

const replace = (stream: Stored, sequence: number, to: (record: LedgerRecord) => unknown): void => {
  stream.events = stream.events.map((event) => (event.sequence === sequence ? { ...event, data: to(event.data as unknown as LedgerRecord) as JsonObject } : event));
};
const rehashed = (record: LedgerRecord): LedgerRecord => {
  const { hash: _hash, ...rest } = record;
  return { ...rest, hash: recordDigest(cryptoRegistry, 'sha-256', rest) } as LedgerRecord;
};
const lastOf = (records: readonly LedgerRecord[], kind: string): LedgerRecord => records.findLast((record) => record.kind === kind) as LedgerRecord;
const subject = (record: LedgerRecord): LedgerRecord => ({ ...record, body: { ...record.body, subject: 'rules:another' } });

/** What is done to a record that the purge retains, after the purge verified the ledger. */
const CHANGES: Record<string, Change> = {
  'an entry is changed': (stream, records) => replace(stream, lastOf(records, 'entry').sequence, subject),
  'an entry is changed and hashed again': (stream, records) => replace(stream, lastOf(records, 'entry').sequence, (record) => rehashed(subject(record))),
  'a genuine receipt under the new key is turned from executed to failed': (stream, records) => replace(stream, lastOf(records, 'receipt').sequence, (record) => ({ ...record, body: { ...record.body, outcome: 'failed' } })),
  'an entry is removed': (stream, records) => void (stream.events = stream.events.filter((event) => event.sequence !== lastOf(records, 'entry').sequence)),
};

/** A key was stolen, 250 receipts went on, two people recovered, and 30 more receipts followed. */
async function recovered(reported: PlatformError[]): Promise<{ f: Fixture; theft: number }> {
  const { f, clock, theft } = await takenOut(250);
  await recover(f);
  await busy(f, 30, 400);
  clock.advance(DAY);
  await healthy(f, 'before the purge');
  // The same node, with a place where damage is reported.
  const node = await fixture({ signer: f.signer, storage: f.storage, clock, checkpointEvery: 0, onIntegrityFailure: (_ledger, error) => void reported.push(error) });
  return { f: node, theft };
}

const offline = async (f: Fixture): Promise<LedgerVerification> => {
  const records = recordsIn(f);
  return verifyChain(records, { ledger: (records[0] as LedgerRecord).ledger, firstSequence: (records[0] as LedgerRecord).sequence, lastSequence: f.stream().last }, { trustedKeys: await f.signer.publicKeys() });
};

for (const [name, change] of Object.entries(CHANGES)) {
  test(`a purge that cuts an accepted run signs for nothing it did not verify: ${name} between its verification and its second read, and the purge is refused`, async () => {
    const reported: PlatformError[] = [];
    const { f, theft } = await recovered(reported);
    const before = recordsIn(f);
    const done = interleave(f.storage, 2, async () => change(f.stream(), before), 'kv.get');
    const refused = await rejectsWith(f.ledger.purge(f.shop, { before: iso(theft + 2 * HOUR) }), 'integrity_failed');
    assert.equal(done(), true);
    assert.match(refused.message, /the stored ledger is not what was verified a moment ago[^]*nothing was purged/);
    assert.deepEqual(reported.map((error) => error.message), [refused.message], 'it is reported');
    const after = recordsIn(f);
    assert.deepEqual([after.some((record) => record.kind === 'purge'), after[0]?.sequence, after.length], [false, 1, before.length - (name === 'an entry is removed' ? 1 : 0)], 'nothing was signed and nothing removed');
    // Nobody accepted it: the platform and a check of the records as they are stored both say so.
    assert.equal((await f.ledger.verify(f.shop)).ok, false);
    assert.equal((await offline(f)).ok, false);
  });
}

test('a ledger that nobody changed is purged as before: ten purges in a row, each cutting further into what was accepted, and it verifies after each', async () => {
  const reported: PlatformError[] = [];
  const { f, theft } = await recovered(reported);
  const moved: number[] = [];
  for (let n = 1; n <= 10; n += 1) {
    // The receipts of each hour after the theft bear one time: every second purge finds something old enough.
    const purged = await f.ledger.purge(f.shop, { before: iso(theft + HOUR + n * 30 * 60_000) });
    if (purged.removed > 0) moved.push(n);
    assert.equal(recordsIn(f)[0]?.sequence, purged.through > 0 ? purged.through + 1 : recordsIn(f)[0]?.sequence);
    f.clock.advance(HOUR);
    await healthy(f, `after purge ${n}`);
  }
  assert.deepEqual(moved, [1, 3, 5, 7, 9]);
  assert.equal(recordsIn(f).filter((record) => record.kind === 'purge').length, 5);
  assert.deepEqual(reported, []);
});

test('records that are given an older time after the purge verified the ledger are not removed by it, whether they are hashed again or not: where a purge cuts is taken from what was verified', async () => {
  for (const again of [false, true]) {
    const reported: PlatformError[] = [];
    const f = await fixture({ onIntegrityFailure: (_ledger, error) => void reported.push(error) });
    await appendEntries(f, f.shop, 5);
    await f.ledger.checkpoint(f.shop);
    f.clock.advance(10 * DAY);
    await appendEntries(f, f.shop, 5, 6);
    await f.ledger.checkpoint(f.shop);
    const before = recordsIn(f);
    // Records 7 to 9 are a moment old. Somebody with the database dates them like the first ones, so that the purge takes them for old.
    const old = (record: LedgerRecord): LedgerRecord => ({ ...record, recordedAt: iso(START) });
    const done = interleave(f.storage, 2, async () => {
      let previous: LedgerRecord | undefined;
      for (const sequence of [7, 8, 9, 10]) {
        replace(f.stream(), sequence, (record) => {
          const dated = sequence < 10 ? old(record) : record;
          previous = again ? rehashed({ ...dated, ...(previous ? { previous: previous.hash } : {}) }) : dated;
          return previous;
        });
      }
    }, 'kv.get');
    const refused = await rejectsWith(f.ledger.purge(f.shop, { before: iso(START + DAY) }), 'integrity_failed', `hashed again: ${again}`);
    assert.equal(done(), true);
    assert.match(refused.message, /the stored ledger is not what was verified a moment ago/);
    assert.deepEqual([recordsIn(f).length, recordsIn(f).some((record) => record.kind === 'purge'), reported.length], [before.length, false, 1], `hashed again: ${again}`);
  }
});

/** Runs each action just before the read of the ledger with that number, counted from now on. Returns the calls that were made. */
function beforeRead(f: Fixture, actions: Readonly<Record<number, () => void | Promise<void>>> = {}): string[] {
  const calls: string[] = [];
  let reads = 0;
  f.storage.intercept = async (name) => {
    calls.push(name);
    if (name === 'events.read') await actions[(reads += 1)]?.();
  };
  return calls;
}
/** The number of the last read a purge makes before it writes its statement: found on a ledger that is made the same way and purged unchanged. */
async function lastRead(make: () => Promise<Fixture>, cutoff: (f: Fixture) => string): Promise<number> {
  const f = await make();
  const calls = beforeRead(f);
  assert.ok((await f.ledger.purge(f.shop, { before: cutoff(f) })).removed > 0);
  f.storage.intercept = undefined;
  return calls.slice(0, calls.indexOf('events.append')).filter((name) => name === 'events.read').length;
}

/** Ten entries, the second five ten days after the first, and two more that no checkpoint signs for yet. */
async function plain(): Promise<Fixture> {
  const f = await fixture({ onIntegrityFailure: () => undefined });
  await appendEntries(f, f.shop, 5);
  await f.ledger.checkpoint(f.shop);
  f.clock.advance(10 * DAY);
  await appendEntries(f, f.shop, 5, 6);
  await f.ledger.checkpoint(f.shop);
  await appendEntries(f, f.shop, 2, 11);
  return f;
}
const early = (): string => iso(START + DAY);
const refusedAsChanged = async (f: Fixture, cutoff: string, label: string): Promise<void> => {
  const before = recordsIn(f).length;
  const refused = await rejectsWith(f.ledger.purge(f.shop, { before: cutoff }), 'integrity_failed', label);
  f.storage.intercept = undefined;
  assert.match(refused.message, /the stored ledger is not what was verified a moment ago/, label);
  assert.deepEqual([recordsIn(f).length, recordsIn(f).some((record) => record.kind === 'purge')], [before, false], label);
};

test('a record that no checkpoint signs for yet and that is rewritten at the last moment stops the purge: the ledger it reads must end where the verified one ended, in the read that only hashes and in the one that verifies', async () => {
  const rewrite = (f: Fixture) => (): void => replace(f.stream(), f.stream().last, (record) => rehashed(subject(record)));
  // Without accepted damage: the one read with the ledger held.
  const read = await lastRead(plain, early);
  const f = await plain();
  beforeRead(f, { [read]: rewrite(f) });
  await refusedAsChanged(f, early(), 'the read that hashes');
  // With a run of accepted findings that the purge cuts: the second read, which is verified.
  const reported: PlatformError[] = [];
  let theft = 0;
  const cut = async (): Promise<Fixture> => {
    const made = await recovered(reported);
    theft = made.theft;
    await appendEntries(made.f, made.f.shop, 2, 900);
    return made.f;
  };
  const second = await lastRead(cut, () => iso(theft + 2 * HOUR));
  const g = await cut();
  beforeRead(g, { [second]: rewrite(g) });
  await refusedAsChanged(g, iso(theft + 2 * HOUR), 'the read that verifies');
});

test('young records that are given an old time for the first read of the purge and their own again for the second are not removed: both reads must cut at the same record', async () => {
  const read = await lastRead(plain, early);
  const f = await plain();
  const kept = f.stream().events;
  const dated = (): void => [7, 8, 9].forEach((sequence) => replace(f.stream(), sequence, (record) => ({ ...record, recordedAt: iso(START) })));
  beforeRead(f, { [read]: dated, [read + 1]: () => void (f.stream().events = kept) });
  await refusedAsChanged(f, early(), 'changed and put back');
  assert.equal((await f.ledger.verify(f.shop)).ok, true, 'the ledger is as it was');
});

test('another node that purges while this one reads the ledger again is no damage: the purge verifies once more and goes on', async () => {
  const reported: PlatformError[] = [];
  const make = async (): Promise<Fixture> => {
    const f = await fixture({ onIntegrityFailure: (_ledger, error) => void reported.push(error) });
    for (const from of [1, 6, 11]) {
      await appendEntries(f, f.shop, 5, from);
      await f.ledger.checkpoint(f.shop);
      f.clock.advance(10 * DAY);
    }
    return f;
  };
  const later = (): string => iso(START + 11 * DAY);
  const read = await lastRead(make, later);
  const f = await make();
  const other = await secondNode(f);
  beforeRead(f, {
    [read]: async () => {
      f.storage.intercept = undefined;
      assert.ok((await other.ledger.purge(f.shop, { before: early() })).removed > 0);
    },
  });
  const purged = await f.ledger.purge(f.shop, { before: later() });
  assert.ok(purged.removed > 0);
  assert.deepEqual(reported, []);
  assert.equal(recordsIn(f).filter((record) => record.kind === 'purge').length, 2);
  await healthy(f, 'after both purges');
});
