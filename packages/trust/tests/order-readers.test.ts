/**
 * Damage on a ledger of which more than 200 accepted findings are left: whoever reads a
 * verification goes by `ok`, and what is wrong is said also where no finding of its own is listed.
 * See decisions 0059 and 0118.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createManualClock, cryptoRegistry, type JsonObject, type SigningKey } from '@ameen/kernel';
import { createLocalSigner, recordDigest, verifyLedgerExport, wrongIn, type LedgerRecord, type LedgerVerification, type PurgeStatement } from '../src/index.js';
import { DAY, entry, executedReceipt, exportText, fixture, interleave, rejectsWith, type Fixture } from './helpers.js';
import { HOUR, KEYS, busy, decided, healthy, iso, recordsIn, recover, takenOut, told } from './order-kit.js';

const offline = async (f: Fixture, lines: readonly string[]): Promise<LedgerVerification> => verifyLedgerExport(lines, { trustedKeys: await f.signer.publicKeys() });
const codes = (result: LedgerVerification): string[] => result.findings.map(({ code, sequence }) => `${code}@${sequence}`);
/** The stored record with something in its body that was not there when it was hashed. */
function alter(f: Fixture, sequence: number): void {
  f.stream().events = f.stream().events.map((event) => (event.sequence === sequence ? { ...event, data: { ...event.data, body: { ...(event.data as unknown as LedgerRecord).body, subject: 'rules:another' } } as JsonObject } : event));
}
const alterLine = (lines: readonly string[], sequence: number): string[] => lines.map((line) => (line.includes(`"sequence":${sequence},`) && line.includes('"subject":"rules:') ? line.replace(/"subject":"rules:\d+"/, '"subject":"rules:another"') : line));
const entryBefore = (f: Fixture, kind: string): number => {
  const records = recordsIn(f);
  const at = records.findIndex((record) => record.kind === kind);
  return records.slice(0, at).findLast((record) => record.kind === 'entry')?.sequence ?? 0;
};

/** A key was stolen, 250 receipts went on, two people recovered, and a purge removed the front of what they accepted: more than 200 accepted findings are left. */
async function purgedBehindTheft(): Promise<{ f: Fixture; theft: number }> {
  const { f, clock, theft } = await takenOut(250);
  await recover(f);
  clock.advance(DAY);
  assert.ok((await f.ledger.purge(f.shop, { before: iso(theft + 2 * HOUR) })).removed > 30);
  const rest = await healthy(f, 'after the purge');
  assert.equal(rest.accepted.length, 200, 'more is accepted than is listed one by one');
  return { f, theft };
}

test('a record that is changed behind a purge which left more than 200 accepted findings is a finding of its own, on the platform and in the offline check', async () => {
  const { f } = await purgedBehindTheft();
  await f.ledger.append(f.shop, entry(3));
  await f.ledger.checkpoint(f.shop);
  const changed = recordsIn(f).findLast((record) => record.kind === 'entry')?.sequence ?? 0;
  const lines = await exportText(f, f.shop);
  assert.equal((await offline(f, lines)).ok, true);
  const exported = await offline(f, alterLine(lines, changed));
  assert.deepEqual([exported.ok, codes(exported)], [false, [`hash_mismatch@${changed}`]]);
  alter(f, changed);
  const stored = await f.ledger.verify(f.shop);
  assert.deepEqual([stored.ok, codes(stored)], [false, [`hash_mismatch@${changed}`]], told(stored));
  assert.equal(stored.accepted.length, 200);
});

test('damage that has no finding of its own, because the list was full of what a purge accepts later, fails every check and is said as a run', async () => {
  const { f } = await purgedBehindTheft();
  // An entry that stands behind the 200th accepted finding and before the purge that says they are accepted.
  const changed = entryBefore(f, 'recovery');
  const lines = await exportText(f, f.shop);
  const exported = await offline(f, alterLine(lines, changed));
  assert.equal(exported.ok, false, 'the offline check goes by what the chain found, not by an empty list');
  assert.deepEqual(wrongIn(exported), [`hash_mismatch at record ${changed}: 1 finding that is not listed one by one: the content does not match its hash: the record was changed`]);
  // Where neither a finding nor a run says it, a verdict that is not ok still has a line.
  assert.deepEqual([wrongIn({ ok: false, findings: [] }), wrongIn({ ok: true, findings: [] })], [['more is wrong than is listed one by one'], []]);
  alter(f, changed);
  const stored = await f.ledger.verify(f.shop);
  // Nothing is listed, and the ledger does not verify: `ok` counts what is in the runs.
  assert.deepEqual([stored.ok, codes(stored), stored.runs?.map(({ code, from, unlisted }) => [code, from, unlisted])], [false, [], [['hash_mismatch', changed, 1]]]);
  const refused = await rejectsWith(f.ledger.purge(f.shop, { before: iso(Date.parse('2030-01-01T00:00:00.000Z')) }), 'integrity_failed');
  assert.match(refused.message, new RegExp(`the ledger does not verify \\(hash_mismatch at record ${changed}: 1 finding that is not listed one by one`));
  const damage = await f.ledger.damage(f.shop);
  assert.deepEqual([damage.damaged, damage.beyondRecovery], [true, undefined]);
  await recover(f);
  await healthy(f, 'after two people accepted it');
});

test('a ledger that lost its end and holds more than 200 findings can be recovered: what is found on its two ends has a place of its own', async () => {
  const { f } = await takenOut(250);
  const whole = f.stream().last;
  f.stream().events.splice(-2, 2);
  f.stream().last = whole - 2;
  const found = await f.ledger.verify(f.shop);
  assert.equal(found.findings.length, 201);
  assert.deepEqual(codes(found).at(-1), `truncated@${recordsIn(f).at(-1)?.sequence}`);
  const damage = await f.ledger.damage(f.shop);
  assert.deepEqual([damage.damaged, damage.beyondRecovery, damage.lostThrough], [true, undefined, whole]);
  await f.ledger.recover(f.shop, { ...decided, state: damage.state });
  assert.equal((await f.ledger.verify(f.shop)).ok, true);
});

test('a purge that cuts a run restates all that a verifier behind it finds of accepted damage, also what was accepted one by one and is no longer listed there', async () => {
  const { f, clock, theft } = await takenOut(250);
  await recover(f);
  // The holder of the key adds three receipts dated inside its time: another cause of the same kind, which a second recovery accepts one by one.
  const back = createManualClock(theft - HOUR);
  const holder = await fixture({ signer: createLocalSigner(KEYS[0] as SigningKey[], { clock: back }), storage: f.storage, clock: back, checkpointEvery: 0 });
  for (const id of ['r-x', 'r-y', 'r-z']) await holder.ledger.writeReceipt(holder.shop, executedReceipt(id));
  assert.equal((await f.ledger.verify(f.shop)).findings.length, 3);
  await recover(f);
  await busy(f, 10, 600);
  clock.advance(DAY);
  assert.ok((await f.ledger.purge(f.shop, { before: iso(theft + 2 * HOUR) })).removed > 30);
  const purge = recordsIn(f).findLast((record) => record.kind === 'purge') as LedgerRecord;
  const { runs } = purge.body['statement'] as unknown as PurgeStatement;
  const first = recordsIn(f)[0]?.sequence ?? 0;
  assert.deepEqual(runs?.map(({ code, count }) => [code, count]), [['receipt_invalid', 200], ['checkpoint_invalid', 20], ['receipt_invalid', 3]]);
  assert.ok(runs?.every(({ from, through }) => from >= first && through < purge.sequence - 10));
  await healthy(f, 'after the purge');
});

test('what the holder of the key adds while a purge is prepared is not signed for by it: the purge states the runs up to the last record that was verified', async () => {
  const { f, clock, theft } = await takenOut(250);
  await recover(f);
  clock.advance(DAY);
  const back = createManualClock(theft + 90 * 60_000);
  const holder = await fixture({ signer: createLocalSigner(KEYS[0] as SigningKey[], { clock: back }), storage: f.storage, clock: back, checkpointEvery: 0 });
  // After the purge verified the ledger, one more receipt of the kind that was accepted is added.
  const added = interleave(f.storage, 2, () => holder.ledger.writeReceipt(holder.shop, executedReceipt('r-late')), 'kv.get');
  assert.ok((await f.ledger.purge(f.shop, { before: iso(theft + 2 * HOUR) })).removed > 30);
  assert.equal(added(), true);
  const purge = recordsIn(f).findLast((record) => record.kind === 'purge') as LedgerRecord;
  const { runs } = purge.body['statement'] as unknown as PurgeStatement;
  assert.deepEqual(runs?.map(({ code, count }) => [code, count]), [['receipt_invalid', 200], ['checkpoint_invalid', 20]]);
  const after = await f.ledger.verify(f.shop);
  assert.equal(after.ok, false, 'the receipt that nobody looked at is not among what was accepted');
  assert.match(wrongIn(after).join('\n'), /^receipt_invalid at record \d+: 1 finding that is not listed one by one: receipt: signature_invalid: the ed25519 key ledger-a was no longer valid at [^\n]*$/);
});

test('findings that are not listed and that no recovery can be tied to are beyond recovery', async () => {
  const { f } = await takenOut(250);
  // The last receipt signed with the stolen key, which is not among the 200 listed, is given another tenant and hashed again: two findings of one kind on one record.
  const target = recordsIn(f).findLast((record) => record.kind === 'receipt' && JSON.stringify(record.body['signature']).includes('"kid":"ledger-a"')) as LedgerRecord;
  f.stream().events = f.stream().events.map((event) => {
    if (event.sequence !== target.sequence) return event;
    const { hash: _hash, ...record } = target;
    const other = { ...record, body: { ...record.body, tenantId: 'demo-hotel' } };
    return { ...event, data: { ...other, hash: recordDigest(cryptoRegistry, 'sha-256', other) } as unknown as JsonObject };
  });
  const found = await f.ledger.verify(f.shop);
  assert.ok(found.runs?.some(({ detail, unlisted }) => unlisted === 1 && detail === 'the receipt names another tenant than its ledger'), JSON.stringify(found.runs));
  const damage = await f.ledger.damage(f.shop);
  assert.match(damage.beyondRecovery ?? '', /more is wrong than one recovery can state/);
});
