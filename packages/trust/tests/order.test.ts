/**
 * The order of a ledger across changes of signing keys, on ledgers with hundreds of signatures.
 * The rule: a signature under a key whose validity ended is a finding where a valid signature made
 * five minutes or more after that end stands before it. Only times
 * that are signed for count. These tests say which histories of honest nodes it leaves alone, which
 * it reports although nobody forged anything (and that one recovery ends that for good), and what a
 * holder of a retired key is found doing. See decision 0118.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalSigningService, createManualClock, cryptoRegistry, type HeldSigningKey, type JsonObject, type ManualClock, type SigningKey, type SigningKeyRecord } from '@ameen/kernel';
import { createLocalSigner, createServiceSigner, recordDigest, verifyLedgerExport, type LedgerRecord, type LedgerVerification } from '../src/index.js';
import { statementOf } from '../src/recovery-record.js';
import type { FakeStorage } from './fake-storage.js';
import { DAY, START, entry, executedReceipt, exportText, fixture, rejectsWith, replaceStored, signingKeys, type Fixture } from './helpers.js';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const decided = { reason: 'looked at by two people', approvedBy: ['platform:op-1', 'platform:op-2'] };
const KEYS: readonly SigningKey[][] = ['ledger-a', 'ledger-b', 'ledger-c'].map((kid) => signingKeys(kid));
const open = (keys: readonly SigningKey[], times: { notBefore?: string; notAfter?: string }): SigningKeyRecord[] => keys.map((key) => ({ ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)), ...times }) as SigningKeyRecord);
const told = (result: LedgerVerification): string => result.findings.slice(0, 3).map(({ code, sequence, detail }) => `${code}@${sequence}: ${detail}`).join('\n');
const kidOf = (signature: unknown): string => JSON.stringify(signature).match(/"kid":"([^"]+)"/)?.[1] ?? '';

/** The times of each key after changes at these moments: key n begins at change n and ends an hour after the next. */
function times(changes: readonly number[], n: number): { notBefore?: string; notAfter?: string } {
  const [begins, next] = [changes[n - 1], changes[n]];
  return { ...(n === 0 || begins === undefined ? {} : { notBefore: iso(begins) }), ...(next === undefined ? {} : { notAfter: iso(next + HOUR) }) };
}

/** The key file as it is after these changes: every key that was not taken out, with its times. */
const file = (changes: readonly number[]): HeldSigningKey[] => KEYS.slice(0, changes.length + 1).flatMap((keys, n) => keys.map((key) => ({ key, ...times(changes, n) })));

/** A node that has this key file and this clock, on the storage of another or on its own. */
function node(storage: FakeStorage | undefined, held: readonly HeldSigningKey[], clock: ManualClock, earlier: readonly SigningKeyRecord[] = []): Promise<Fixture> {
  return fixture({ signer: createServiceSigner(createLocalSigningService(held, { earlier }), { clock }), ...(storage ? { storage } : {}), clock, checkpointEvery: 0 });
}

/** `count` receipts, an entry and a checkpoint after every tenth: eleven signatures for ten receipts. Returns the key of the last receipt. */
async function busy(f: Fixture, count: number, from: number): Promise<string> {
  let kid = '';
  for (let n = from; n < from + count; n += 1) {
    kid = kidOf((await f.ledger.writeReceipt(f.shop, executedReceipt(`r-${n}`))).signature);
    if ((n + 1) % 10 !== 0) continue;
    await f.ledger.append(f.shop, entry(n));
    await f.ledger.checkpoint(f.shop);
  }
  return kid;
}

async function healthy(f: Fixture, label: string): Promise<LedgerVerification> {
  const stored = await f.ledger.verify(f.shop);
  assert.deepEqual([stored.ok, told(stored)], [true, ''], label);
  const offline = verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: await f.signer.publicKeys() });
  assert.deepEqual([offline.ok, told(offline)], [true, ''], `${label}, offline`);
  return stored;
}

async function recover(f: Fixture): Promise<void> {
  const damage = await f.ledger.damage(f.shop);
  assert.deepEqual([damage.damaged, damage.beyondRecovery], [true, undefined]);
  await f.ledger.recover(f.shop, { ...decided, state: damage.state });
}

const recordsIn = (f: Fixture): LedgerRecord[] => f.stream().events.map((event) => event.data as unknown as LedgerRecord);

test('a clock that ran far ahead once, away from any change of keys, costs a busy ledger nothing at the changes that follow: two in a row, a purge, a copy that was put back', async () => {
  const [change, next] = [START + 10 * DAY, START + 20 * DAY];
  const clock = createManualClock(START);
  const a = await node(undefined, file([]), clock);
  await busy(a, 20, 0);
  // The clock of the node says a year from now for one record, which no checkpoint follows; then it is put right.
  clock.set(START + 400 * DAY);
  await a.ledger.append(a.shop, entry(1));
  clock.set(START + HOUR);
  assert.equal(await busy(a, 240, 20), 'ledger-a');
  // A planned change: the new file is on the node a day before, the old key signs until the hour of the change, the new one after it.
  clock.set(change - DAY);
  const b = await node(a.storage, file([change]), clock);
  assert.equal(await busy(b, 10, 260), 'ledger-a');
  clock.set(change + 2 * HOUR);
  assert.equal(await busy(b, 10, 270), 'ledger-b');
  assert.equal((await healthy(b, 'after the first change')).receipts, 280);
  // A copy of the ledger as it is now, for later.
  const copy = structuredClone(recordsIn(b));
  clock.set(next - HOUR);
  const c = await node(a.storage, file([change, next]), clock);
  assert.equal(await busy(c, 10, 280), 'ledger-b');
  clock.set(next + 2 * HOUR);
  assert.equal(await busy(c, 10, 290), 'ledger-c');
  await healthy(c, 'after the second change');
  // A purge goes as far as the record that says it is from next year, which is the rule of a purge and not of keys.
  assert.equal((await c.ledger.purge(c.shop, { before: iso(change) })).removed, 24);
  await healthy(c, 'after the purge');
  // The copy is put back on other storage and written to under the keys of today.
  const restored = await node(undefined, file([change, next]), clock);
  replaceStored(restored.stream(), copy);
  assert.equal(await busy(restored, 10, 300), 'ledger-c');
  await healthy(restored, 'the copy that was put back');
});

test('a signature that was itself made at a wrong time is one finding when its key gets an end before that time: a recovery accepts it, and it does not come back at the next change', async () => {
  const [change, next] = [START + 10 * DAY, START + 20 * DAY];
  const clock = createManualClock(START);
  const a = await node(undefined, file([]), clock);
  await busy(a, 20, 0);
  clock.set(START + 400 * DAY);
  await a.ledger.append(a.shop, entry(1));
  await a.ledger.checkpoint(a.shop);
  clock.set(START + HOUR);
  await busy(a, 240, 20);
  await healthy(a, 'while the key has no end');
  clock.set(change + 2 * HOUR);
  const b = await node(a.storage, file([change]), clock);
  await busy(b, 10, 260);
  const found = await b.ledger.verify(b.shop);
  assert.deepEqual(found.findings.map(({ code }) => code), ['checkpoint_invalid'], told(found));
  assert.match(told(found), /the ed25519 key ledger-a was no longer valid at 2028-01-28T08:00:00.000Z, the time its signature is held against/);
  await recover(b);
  assert.equal((await healthy(b, 'after the recovery')).accepted.length, 1);
  clock.set(next + 2 * HOUR);
  const c = await node(a.storage, file([change, next]), clock);
  await busy(c, 10, 270);
  assert.equal((await healthy(c, 'after the next change')).accepted.length, 1);
});

test('damage that two people accepted does not come back at a change of keys, however many signatures follow, and neither does the next damage', async () => {
  const [change, next] = [START + 10 * DAY, START + 20 * DAY];
  const clock = createManualClock(START);
  const a = await node(undefined, file([]), clock);
  await busy(a, 20, 0);
  /** A record with another time of writing than it was written at: far in the future. */
  const alter = (f: Fixture, sequence: number): void => {
    const stream = f.stream();
    stream.events = stream.events.map((event) => (event.sequence === sequence ? { ...event, data: { ...event.data, recordedAt: '2099-01-01T00:00:00.000Z' } as JsonObject } : event));
  };
  alter(a, 5);
  assert.deepEqual((await a.ledger.verify(a.shop)).findings.map(({ code, sequence }) => `${code}@${sequence}`), ['hash_mismatch@5']);
  await recover(a);
  clock.set(START + HOUR);
  await busy(a, 230, 20);
  clock.set(change + 2 * HOUR);
  const b = await node(a.storage, file([change]), clock);
  await busy(b, 10, 250);
  assert.equal((await healthy(b, 'after the first change')).accepted.length, 1);
  // A second damage and a second recovery, and a second change.
  alter(b, 40);
  await recover(b);
  clock.set(next + 2 * HOUR);
  const c = await node(a.storage, file([change, next]), clock);
  await busy(c, 10, 260);
  const end = await healthy(c, 'after the second change');
  assert.deepEqual([end.accepted.length, end.recoveries], [2, 2]);
  assert.ok((await c.ledger.purge(c.shop, { before: iso(START + 30 * MINUTE) })).removed > 0);
  await healthy(c, 'after the purge');
});

test('two nodes during a change, one with the file of before and a clock four minutes behind: what each signs is taken, in whatever order', async () => {
  const change = START + DAY;
  const [ahead, behind] = [createManualClock(change + 10 * MINUTE), createManualClock(change + 6 * MINUTE)];
  const x = await node(undefined, file([change]), ahead);
  const y = await node(x.storage, file([]), behind);
  for (let round = 0; round < 12; round += 1) {
    assert.equal(await busy(x, 10, round * 20), 'ledger-b');
    assert.equal(await busy(y, 10, round * 20 + 10), 'ledger-a');
    ahead.advance(4 * MINUTE);
    behind.advance(4 * MINUTE);
  }
  assert.equal((await healthy(x, 'both nodes')).receipts, 240);
});

/** A planned change lies ahead, and the clock of the node runs two days ahead for a moment: it signs with the next key, and with the old one again when the clock is right. */
async function ranAhead(): Promise<{ f: Fixture; clock: ManualClock; change: number }> {
  const change = START + DAY;
  const clock = createManualClock(START);
  const f = await node(undefined, file([change]), clock);
  await busy(f, 10, 0);
  clock.set(change + 2 * DAY);
  assert.equal(await busy(f, 10, 10), 'ledger-b');
  clock.set(START + HOUR);
  assert.equal(await busy(f, 250, 20), 'ledger-a');
  clock.set(change + 3 * DAY);
  assert.equal(await busy(f, 10, 270), 'ledger-b');
  return { f, clock, change };
}

test('what the order reports although nobody forged anything: a clock that ran ahead past a change of keys and was put back. More than 200 findings are stated as runs, one recovery accepts them, and they stay accepted', async () => {
  const { f, clock, change } = await ranAhead();
  const found = await f.ledger.verify(f.shop);
  assert.deepEqual([found.ok, found.findings.length], [false, 200]);
  assert.match(told(found), /receipt_invalid@\d+: receipt: signature_invalid: it is signed with a key whose validity ended at 2026-12-25T09:00:00.000Z, and stands behind record \d+, which was signed at 2026-12-27T08:00:00.000Z: a key signs nothing after its time/);
  // What two people are shown: each kind once, with the records it is on, how many, and the first in full.
  assert.deepEqual(found.runs?.map(({ code, count, unlisted }) => [code, count, unlisted]), [['receipt_invalid', 250, 68], ['checkpoint_invalid', 25, 7]]);
  assert.match(found.runs?.[0]?.detail ?? '', /a key signs nothing after its time/);
  assert.ok(found.notices.includes('75 further findings are not listed; 75 of them are in the runs, which say on which records'), found.notices.join('\n'));
  const before = await f.ledger.damage(f.shop);
  assert.deepEqual(before.verification.runs, found.runs);
  await rejectsWith(f.ledger.purge(f.shop, { before: iso(START + 30 * MINUTE) }), 'integrity_failed');
  await recover(f);
  const after = await healthy(f, 'after the recovery');
  assert.deepEqual([after.accepted.length, after.runs], [200, undefined]);
  assert.ok(after.notices.some((notice) => /a signed recovery at record \d+ accepts 275 findings/.test(notice)), after.notices.join('\n'));
  await f.ledger.damage(f.shop).then((damage) => assert.equal(damage.damaged, false));
  // The next change, more signatures, a purge: nothing of it comes back.
  const next = change + 10 * DAY;
  clock.set(next + 2 * HOUR);
  const c = await node(f.storage, file([change, next]), clock);
  assert.equal(await busy(c, 10, 280), 'ledger-c');
  await healthy(c, 'after the next change');
  assert.ok((await c.ledger.purge(c.shop, { before: iso(START + 30 * MINUTE) })).removed > 0);
  await healthy(c, 'after the purge');
});

test('while the key that is reported still signs, a recovery is signed with it and is refused with the rest: such a ledger is recovered after the change, as the guide says', async () => {
  const change = START + DAY;
  const clock = createManualClock(START);
  const f = await node(undefined, file([change]), clock);
  clock.set(change + 2 * DAY);
  assert.equal(await busy(f, 10, 0), 'ledger-b');
  clock.set(START + HOUR);
  assert.equal(await busy(f, 20, 10), 'ledger-a');
  await recover(f);
  const early = await f.ledger.verify(f.shop);
  assert.equal(early.ok, false);
  assert.ok(early.findings.some(({ code, detail }) => code === 'recovery_invalid' && /a key signs nothing after its time/.test(detail)), told(early));
  // After the change the next key signs, and one recovery accepts all of it, the refused recovery included.
  clock.set(change + 3 * DAY);
  assert.equal(await busy(f, 10, 30), 'ledger-b');
  await recover(f);
  const end = await healthy(f, 'after the change');
  assert.equal(end.recoveries, 1);
  assert.ok(end.accepted.some(({ code }) => code === 'recovery_invalid'));
});

test('a recovery that accepted runs accepted those findings on those records and nothing else: one of them changed, one more of the kind, or one taken away is damage again', async () => {
  const { f } = await ranAhead();
  await recover(f);
  const keep = f.stream().events;
  const receipts = keep.filter((event) => (event.data as unknown as LedgerRecord).kind === 'receipt');
  // One accepted receipt is changed: its run is no longer the one that was decided on.
  const target = receipts[150]?.sequence ?? 0;
  f.stream().events = keep.map((event) => (event.sequence === target ? { ...event, data: { ...event.data, body: { ...(event.data as unknown as LedgerRecord).body, sessionId: 'another' } } as JsonObject } : event));
  const changed = await f.ledger.verify(f.shop);
  assert.equal(changed.ok, false);
  assert.ok(changed.runs?.some(({ code, count }) => code === 'receipt_invalid' && count === 249), JSON.stringify(changed.runs));
  f.stream().events = keep;
  assert.equal((await f.ledger.verify(f.shop)).ok, true);
  // The record of the same receipt with another time of writing, hashed again, so that it is the same finding on another content: all 250 are there, and they are not the run that was accepted.
  f.stream().events = keep.map((event) => {
    if (event.sequence !== target) return event;
    const { hash: _hash, ...record } = event.data as unknown as LedgerRecord;
    const other = { ...record, recordedAt: '2026-12-24T08:59:59.000Z' };
    return { ...event, data: { ...other, hash: recordDigest(cryptoRegistry, 'sha-256', other) } as unknown as JsonObject };
  });
  const rehashed = await f.ledger.verify(f.shop);
  assert.equal(rehashed.ok, false);
  assert.ok(rehashed.runs?.some(({ code, count }) => code === 'receipt_invalid' && count === 250), JSON.stringify(rehashed.runs));
  f.stream().events = keep;
  // What a recovery may state as runs: each of a kind that can be accepted, on records before it, as many as fit between its ends, tied to a digest.
  const recovery = recordsIn(f).find(({ kind }) => kind === 'recovery') as LedgerRecord;
  const statement = recovery.body['statement'] as unknown as { runs: { code: string; from: number; through: number; count: number; found: unknown }[] };
  assert.equal(statement.runs.length, 2);
  const withRuns = (runs: unknown): LedgerRecord => ({ ...recovery, body: { ...recovery.body, statement: { ...(statement as object), runs } as unknown as JsonObject } });
  assert.ok(statementOf(recovery));
  const [run] = statement.runs as [typeof statement.runs[0]];
  for (const wrong of [{ ...run, through: recovery.sequence }, { ...run, count: run.through - run.from + 2 }, { ...run, count: 0 }, { ...run, from: run.through + 1 }, { ...run, code: 'malformed' }, { ...run, found: 'a digest' }, 'a run']) {
    assert.equal(statementOf(withRuns([wrong])), undefined, JSON.stringify(wrong));
  }
  assert.equal(statementOf(withRuns('runs')), undefined);
  // Somebody with the old key adds one more receipt of the same kind behind the recovery: it is found alone.
  const back = createManualClock(START + 2 * HOUR);
  const holder = await fixture({ signer: createLocalSigner(KEYS[0] as SigningKey[], { clock: back }), storage: f.storage, clock: back, checkpointEvery: 0 });
  await holder.ledger.writeReceipt(holder.shop, executedReceipt('r-forged'));
  const added = await f.ledger.verify(f.shop);
  assert.deepEqual([added.findings.length, added.accepted.length, added.runs], [1, 200, undefined], told(added));
  assert.match(told(added), /receipt_invalid@\d+: receipt: signature_invalid: it is signed with a key whose validity ended .* a key signs nothing after its time/);
});

test('a node whose clock falls back behind the end of a key after the change signs with that key again: what it signs then is reported, and one recovery ends it', async () => {
  const change = START + DAY;
  const clock = createManualClock(change + 3 * HOUR);
  const f = await node(undefined, file([change]), clock);
  assert.equal(await busy(f, 220, 0), 'ledger-b');
  const back = createManualClock(change - 2 * HOUR);
  const other = await node(f.storage, file([change]), back);
  assert.equal(await busy(other, 10, 220), 'ledger-a');
  assert.equal(await busy(f, 10, 230), 'ledger-b');
  const found = await f.ledger.verify(f.shop);
  assert.deepEqual([found.ok, found.findings.map(({ code }) => code).sort().join()], [false, [...Array.from({ length: 1 }, () => 'checkpoint_invalid'), ...Array.from({ length: 10 }, () => 'receipt_invalid')].join()]);
  await recover(f);
  await healthy(f, 'after the recovery');
});

/** A key that was stolen at `theft` and taken out a day later, as the guide says: the next key begins then, the stolen one ends at the theft. */
async function takenOut(signedSince: number): Promise<{ f: Fixture; clock: ManualClock; theft: number; earlier: SigningKeyRecord[] }> {
  const theft = START + 5 * DAY;
  const clock = createManualClock(START);
  const a = await node(undefined, file([]), clock);
  await busy(a, 20, 0);
  // Until the theft is noticed the platform goes on signing with the key.
  for (let part = 0; part < signedSince; part += 50) {
    clock.set(theft + HOUR + part * (HOUR / 50));
    await busy(a, 50, 20 + part);
  }
  clock.set(theft + DAY);
  const earlier = open(KEYS[0] as SigningKey[], { notAfter: iso(theft) });
  const today = (KEYS[1] as SigningKey[]).map((key) => ({ key, notBefore: iso(theft + DAY) }));
  const f = await node(a.storage, today, clock, earlier);
  assert.equal(await busy(f, 10, 20 + signedSince), 'ledger-b');
  return { f, clock, theft, earlier };
}

test('the way of the guide for a stolen key, on a ledger that went on for 250 receipts before the theft was noticed: what was signed since is stated as runs and accepted by one recovery, and the ledger purges and exports', async () => {
  const { f, clock, theft } = await takenOut(250);
  const found = await f.ledger.verify(f.shop);
  assert.deepEqual([found.ok, found.findings.length], [false, 200]);
  assert.deepEqual(found.runs?.map(({ code, count }) => [code, count]), [['receipt_invalid', 250], ['checkpoint_invalid', 25]]);
  assert.match(found.runs?.[0]?.detail ?? '', /the ed25519 key ledger-a was no longer valid at 2026-12-29T09:00:00.000Z, the time its signature is held against/);
  await recover(f);
  await healthy(f, 'after the recovery');
  clock.advance(DAY);
  assert.ok((await f.ledger.purge(f.shop, { before: iso(START + HOUR) })).removed > 0);
  await healthy(f, 'after the purge');
  // What the guide says of it: a receipt that was accepted with the others is on record, and is not given out as a valid one.
  await rejectsWith(f.ledger.getReceipt(f.shop, 'r-150'), 'integrity_failed');
  assert.equal((await f.ledger.getReceipt(f.shop, 'r-275'))?.id, 'r-275');
  // A purge that removes the front of what was accepted says what is left of it, and so does the next one.
  for (const [hours, left] of [[2, 200], [4, 100]] as const) {
    clock.advance(DAY);
    const purged = await f.ledger.purge(f.shop, { before: iso(theft + hours * HOUR) });
    assert.ok(purged.removed > 30, `${purged.removed} records removed`);
    const rest = await healthy(f, `after the purge of what was written before hour ${hours}`);
    assert.ok(rest.receipts > left && rest.receipts < left + 60, `${rest.receipts} receipts are left`);
  }
  // What is left stays tied to its records: one of them changed is damage again.
  const target = f.stream().events.find((event) => (event.data as unknown as LedgerRecord).kind === 'receipt')?.sequence ?? 0;
  f.stream().events = f.stream().events.map((event) => (event.sequence === target ? { ...event, data: { ...event.data, body: { ...(event.data as unknown as LedgerRecord).body, sessionId: 'another' } } as JsonObject } : event));
  assert.equal((await f.ledger.verify(f.shop)).ok, false);
});

test('the holder of a key that was taken out dates what they add inside its time: more than 200 signatures of theirs are found, a recovery of their own is refused with the rest, and what they add behind a genuine one is found again', async () => {
  const { f, theft } = await takenOut(0);
  await healthy(f, 'before');
  const back = createManualClock(theft - HOUR);
  const holder = await fixture({ signer: createLocalSigner(KEYS[0] as SigningKey[], { clock: back }), storage: f.storage, clock: back, checkpointEvery: 0 });
  await busy(holder, 210, 100);
  const found = await f.ledger.verify(f.shop);
  assert.equal(found.ok, false);
  assert.deepEqual(found.runs?.map(({ code, count }) => [code, count]), [['receipt_invalid', 210], ['checkpoint_invalid', 21]]);
  assert.match(found.runs?.[0]?.detail ?? '', /it is signed with a key whose validity ended at 2026-12-29T08:00:00.000Z, and stands behind record \d+, which was signed at 2026-12-30T08:00:00.000Z: a key signs nothing after its time/);
  // What the platform itself signed with the key after the theft is another cause than what the holder adds, and is shown apart from it.
  const mixed = await takenOut(50);
  const other = await fixture({ signer: createLocalSigner(KEYS[0] as SigningKey[], { clock: back }), storage: mixed.f.storage, clock: back, checkpointEvery: 0 });
  await busy(other, 210, 100);
  const both = await mixed.f.ledger.verify(mixed.f.shop);
  assert.deepEqual(both.runs?.map(({ code, count, detail }) => [code, count, /no longer valid at/.test(detail) ? 'outside its time' : /a key signs nothing after its time/.test(detail) ? 'behind a later signature' : detail]), [
    ['receipt_invalid', 50, 'outside its time'], ['checkpoint_invalid', 5, 'outside its time'], ['receipt_invalid', 210, 'behind a later signature'], ['checkpoint_invalid', 21, 'behind a later signature'],
  ]);
  // The holder lets the ledger "go on" with a recovery signed with the stolen key, and adds more behind it.
  const theirs = await holder.ledger.damage(holder.shop);
  assert.equal(theirs.damaged, true, 'to the holder, who lacks the key of today, the genuine signatures are the damage');
  await holder.ledger.recover(holder.shop, { ...decided, state: theirs.state });
  await busy(holder, 10, 400);
  const still = await f.ledger.verify(f.shop);
  assert.equal(still.ok, false);
  assert.ok(still.runs?.some(({ code, count, detail }) => code === 'recovery_invalid' && count === 1 && /recovery: signature_invalid: .* a key signs nothing after its time/.test(detail)), JSON.stringify(still.runs));
  assert.deepEqual(still.runs?.filter(({ code }) => code === 'receipt_invalid').map(({ count }) => count), [220]);
  assert.equal(still.recoveries, 0);
  // Two people of the operator accept all of it. What the holder adds after that is found again.
  await recover(f);
  await healthy(f, 'after the genuine recovery');
  await holder.ledger.writeReceipt(holder.shop, executedReceipt('r-later'));
  const later = await f.ledger.verify(f.shop);
  assert.deepEqual([later.ok, later.findings.length], [false, 1], told(later));
  assert.match(told(later), /receipt_invalid@\d+: .* a key signs nothing after its time/);
  assert.equal(kidOf(recordsIn(f).at(-1)?.body['signature']), 'ledger-a');
});
