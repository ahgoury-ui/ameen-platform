/**
 * The acceptance items of WP03 about detection: tamper, reorder, deletion and truncation are each
 * found, in an exported ledger and in a stored one, and one tenant's export verifies alone.
 * The attacker in these tests has everything but the signing key: the database, the export file,
 * the format and the hash functions.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, cryptoRegistry } from '@ameen/kernel';
import { createLocalSigner, recordDigest, verifyLedgerExport, type ExportHeader, type FindingCode, type LedgerRecord, type LedgerVerification } from '../src/index.js';
import { appendEntries, executedReceipt, exportText, fixture, recordsOf, rehash, signingKeys, type Fixture } from './helpers.js';

/** A ledger with entries, a receipt and a checkpoint in the middle; its export has nine records. */
async function ledgerWithHistory(): Promise<{ f: Fixture; lines: string[] }> {
  const f = await fixture();
  await appendEntries(f, f.shop, 3);
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'));
  await f.ledger.checkpoint(f.shop);
  await appendEntries(f, f.shop, 3, 4);
  const lines = await exportText(f, f.shop);
  assert.deepEqual(recordsOf(lines).map((record) => record.kind), ['entry', 'entry', 'entry', 'receipt', 'checkpoint', 'entry', 'entry', 'entry', 'checkpoint']);
  return { f, lines };
}

const codes = (result: LedgerVerification): FindingCode[] => [...new Set(result.findings.map((finding) => finding.code))].sort();
const at = (result: LedgerVerification, code: FindingCode): (number | undefined)[] => result.findings.filter((finding) => finding.code === code).map((finding) => finding.sequence);
const line = (record: LedgerRecord): string => JSON.stringify(record);

test('an untouched export verifies with the published keys and says what it holds', async () => {
  const { f, lines } = await ledgerWithHistory();
  const result = verifyLedgerExport(lines.join('\n'), { trustedKeys: f.keys });
  assert.deepEqual(result.findings, []);
  assert.deepEqual(
    { ...result, notices: [], findings: [] },
    { ok: true, ledger: 'tenant/demo-shop', firstSequence: 1, lastSequence: 9, records: 9, checkpoints: 2, receipts: 1, purges: 0, recoveries: 0, checkpointedThrough: 8, findings: [], accepted: [], notices: [] },
  );
});

test('tamper: a changed record is found, also when the attacker hashes it again, and also when the whole rest is hashed again', async () => {
  const { f, lines } = await ledgerWithHistory();
  const records = recordsOf(lines);
  const header = lines[0] as string;
  const changed = structuredClone(records);
  (changed[1] as unknown as { body: { data: { n: number } } }).body.data.n = 99;

  const plain = verifyLedgerExport([header, ...changed.map(line)], { trustedKeys: f.keys });
  assert.deepEqual(codes(plain), ['hash_mismatch']);
  assert.deepEqual(at(plain, 'hash_mismatch'), [2]);

  const one = structuredClone(changed);
  one[1] = { ...(one[1] as LedgerRecord), hash: recordDigest(cryptoRegistry, 'sha-256', one[1] as LedgerRecord) };
  const rehashedOne = verifyLedgerExport([header, ...one.map(line)], { trustedKeys: f.keys });
  assert.deepEqual(codes(rehashedOne), ['broken_link']);
  assert.deepEqual(at(rehashedOne, 'broken_link'), [3]);

  const all = verifyLedgerExport([header, ...rehash(changed, 1).map(line)], { trustedKeys: f.keys });
  assert.equal(all.ok, false);
  assert.deepEqual(codes(all), ['checkpoint_invalid', 'head_mismatch', 'head_unsigned']);
  assert.deepEqual(at(all, 'checkpoint_invalid'), [5, 9], 'no checkpoint after the change can be made to fit without the key');

  for (const field of ['recordedAt', 'kind', 'sequence', 'ledger'] as const) {
    const other = structuredClone(records);
    Object.assign(other[2] as object, { [field]: { recordedAt: '2020-01-01T00:00:00.000Z', kind: 'purge', sequence: 3.5, ledger: 'tenant/demo-shop ' }[field] });
    assert.equal(verifyLedgerExport([header, ...other.map(line)], { trustedKeys: f.keys }).ok, false, field);
  }
  const extra = structuredClone(records);
  Object.assign(extra[2] as object, { note: 'not covered by the hash' });
  assert.deepEqual(codes(verifyLedgerExport([header, ...extra.map(line)], { trustedKeys: f.keys })), ['broken_link', 'malformed', 'records_missing']);
});

test('reorder: records in another order are found', async () => {
  const { f, lines } = await ledgerWithHistory();
  const swapped = [...lines];
  [swapped[2], swapped[3]] = [swapped[3] as string, swapped[2] as string];
  const result = verifyLedgerExport(swapped, { trustedKeys: f.keys });
  assert.deepEqual(codes(result), ['broken_link', 'out_of_order', 'records_missing']);
  assert.deepEqual(at(result, 'out_of_order'), [2]);

  // Renumbered to look in order, and hashed again: the signed checkpoints still do not fit.
  const records = recordsOf(lines);
  const renumbered = structuredClone(records);
  [renumbered[1], renumbered[2]] = [{ ...(records[2] as LedgerRecord), sequence: 2 }, { ...(records[1] as LedgerRecord), sequence: 3 }];
  const hidden = verifyLedgerExport([lines[0] as string, ...rehash(renumbered, 1).map(line)], { trustedKeys: f.keys });
  assert.deepEqual(codes(hidden), ['checkpoint_invalid', 'head_mismatch', 'head_unsigned']);
});

test('deletion: a removed record is found, in the middle and at the start', async () => {
  const { f, lines } = await ledgerWithHistory();
  const middle = verifyLedgerExport(lines.filter((_, index) => index !== 3), { trustedKeys: f.keys });
  assert.deepEqual(codes(middle), ['broken_link', 'records_missing']);
  assert.deepEqual(at(middle, 'records_missing'), [4]);

  const start = verifyLedgerExport(lines.filter((_, index) => index !== 1), { trustedKeys: f.keys });
  assert.deepEqual(codes(start), ['records_missing', 'unauthorised_gap']);

  // The attacker also edits the header to say the ledger starts later: the header is signed.
  const header = JSON.parse(lines[0] as string) as ExportHeader;
  const edited = JSON.stringify({ ...header, manifest: { ...header.manifest, firstSequence: 2 } });
  const claimed = verifyLedgerExport([edited, ...lines.slice(2)], { trustedKeys: f.keys });
  assert.deepEqual(codes(claimed), ['manifest_invalid', 'unauthorised_gap']);

  // Removed and the rest renumbered and hashed again.
  const records = recordsOf(lines).filter((record) => record.sequence !== 2).map((record) => (record.sequence > 2 ? { ...record, sequence: record.sequence - 1 } : record));
  const closed = verifyLedgerExport([lines[0] as string, ...rehash(records, 1).map(line)], { trustedKeys: f.keys });
  assert.deepEqual(codes(closed), ['checkpoint_invalid', 'head_mismatch', 'head_unsigned', 'truncated']);
});

test('truncation: an export cut short is found, also when it is cut at an earlier checkpoint', async () => {
  const { f, lines } = await ledgerWithHistory();
  const cut = verifyLedgerExport(lines.slice(0, -2), { trustedKeys: f.keys });
  assert.deepEqual(codes(cut), ['head_mismatch', 'head_unsigned', 'truncated']);
  assert.deepEqual(at(cut, 'truncated'), [7]);

  // Cut exactly after the checkpoint in the middle: every remaining record and signature is genuine.
  const atCheckpoint = lines.slice(0, 6);
  const early = verifyLedgerExport(atCheckpoint, { trustedKeys: f.keys });
  assert.deepEqual(codes(early), ['head_mismatch', 'truncated']);

  // With the header rewritten to match, the header's signature fails.
  const header = JSON.parse(lines[0] as string) as ExportHeader;
  const records = recordsOf(atCheckpoint);
  const edited = JSON.stringify({ ...header, manifest: { ...header.manifest, lastSequence: 5, head: records[4]?.hash } });
  assert.deepEqual(codes(verifyLedgerExport([edited, ...atCheckpoint.slice(1)], { trustedKeys: f.keys })), ['manifest_invalid']);

  // A genuine but older export is caught by saying how far the ledger must reach.
  assert.deepEqual(codes(verifyLedgerExport(lines, { trustedKeys: f.keys, minSequence: 12 })), ['truncated']);
  assert.equal(verifyLedgerExport(lines, { trustedKeys: f.keys, minSequence: 9 }).ok, true);
  assert.deepEqual(codes(verifyLedgerExport([], { trustedKeys: f.keys })), ['manifest_invalid']);
  assert.deepEqual(codes(verifyLedgerExport([lines[0] as string], { trustedKeys: f.keys })), ['truncated']);
});

test('the stored ledger is checked the same way: tamper, reorder, deletion and truncation in the database are found', async () => {
  const damage: Record<string, { act: (f: Fixture) => void; expect: FindingCode[] }> = {
    tamper: { act: (f) => void ((f.stream().events[1]?.data as { body: { subject: string } }).body.subject = 'rules:other'), expect: ['hash_mismatch'] },
    reorder: {
      act: (f) => {
        const { events } = f.stream();
        const [second, third] = [events[1], events[2]] as [(typeof events)[number], (typeof events)[number]];
        events[1] = { ...third, sequence: 2 };
        events[2] = { ...second, sequence: 3 };
      },
      expect: ['broken_link', 'out_of_order', 'records_missing'],
    },
    deletion: { act: (f) => void f.stream().events.splice(2, 1), expect: ['broken_link', 'records_missing'] },
    'deletion at the start': { act: (f) => void f.stream().events.splice(0, 1), expect: ['records_missing', 'unauthorised_gap'] },
    'deletion at the start, with the store told it was a trim': {
      act: (f) => {
        f.stream().events.splice(0, 2);
        f.stream().firstRetained = 3;
      },
      expect: ['unauthorised_gap'],
    },
    truncation: { act: (f) => void f.stream().events.splice(-2, 2), expect: ['truncated'] },
    'truncation, with the store told it never had more': {
      act: (f) => {
        f.stream().events.splice(-4, 4);
        f.stream().last = 5;
      },
      expect: ['truncated'],
    },
  };
  for (const [name, { act, expect }] of Object.entries(damage)) {
    const { f } = await ledgerWithHistory();
    assert.deepEqual((await f.ledger.verify(f.shop)).findings, [], `${name}: intact before`);
    act(f);
    const result = await f.ledger.verify(f.shop);
    assert.deepEqual(codes(result), expect, name);
  }
});

test("one tenant's export verifies alone, and a record of another tenant does not pass as its own", async () => {
  const f = await fixture();
  for (let n = 1; n <= 4; n += 1) {
    await f.ledger.append(f.shop, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 's' }, subject: `shop:${n}`, data: { n }, occurredAt: '2026-12-24T08:00:00.000Z' });
    await f.ledger.append(f.hotel, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 'h' }, subject: `other:${n}`, data: { n }, occurredAt: '2026-12-24T08:00:00.000Z' });
  }
  const before = f.storage.calls.length;
  const shop = await exportText(f, f.shop);
  const hotel = await exportText(f, f.hotel);
  // Nothing but the export and the public keys: no storage call is made while verifying.
  const calls = f.storage.calls.length;
  assert.ok(calls > before);
  const alone = verifyLedgerExport(shop, { trustedKeys: f.keys, expectLedger: 'tenant/demo-shop' });
  assert.deepEqual(alone.findings, []);
  assert.equal(alone.records, 5);
  assert.equal(f.storage.calls.length, calls);
  assert.ok(recordsOf(shop).every((record) => record.ledger === 'tenant/demo-shop' && !JSON.stringify(record).includes('other:')));

  assert.deepEqual(codes(verifyLedgerExport(shop, { trustedKeys: f.keys, expectLedger: 'tenant/demo-hotel' })), ['wrong_ledger']);
  // A genuine record of the other tenant, at the same sequence, put in place of this tenant's.
  const mixed = [...shop];
  mixed[2] = hotel[2] as string;
  const result = verifyLedgerExport(mixed, { trustedKeys: f.keys });
  assert.deepEqual(codes(result), ['broken_link', 'wrong_ledger']);
  assert.deepEqual(at(result, 'wrong_ledger'), [2]);
  // The other tenant's whole export under this tenant's signed header.
  assert.equal(verifyLedgerExport([shop[0] as string, ...hotel.slice(1)], { trustedKeys: f.keys }).ok, false);
});

test('signatures are checked against keys the verifier was given, not against keys that came with the export', async () => {
  const { f, lines } = await ledgerWithHistory();
  const stranger = await createLocalSigner(signingKeys('test-2026')).publicKeys();
  const wrongKey = verifyLedgerExport(lines, { trustedKeys: stranger });
  assert.deepEqual(codes(wrongKey), ['checkpoint_invalid', 'head_unsigned', 'manifest_invalid', 'receipt_invalid']);
  assert.throws(() => verifyLedgerExport(lines, {}), { code: ErrorCodes.VALIDATION_FAILED });
  assert.throws(() => verifyLedgerExport(lines, { trustedKeys: [] }), { code: ErrorCodes.VALIDATION_FAILED });
  const embedded = verifyLedgerExport(lines, { trustEmbeddedKeys: true });
  assert.equal(embedded.ok, true);
  assert.match(embedded.notices.join('\n'), /keys inside the export/);
  assert.deepEqual(verifyLedgerExport(lines, { trustedKeys: f.keys }).notices, []);

  // An attacker who writes a whole ledger with a key of their own passes only the check that trusts the export itself.
  const forger = await fixture();
  await appendEntries(forger, forger.shop, 2);
  const forged = await exportText(forger, forger.shop);
  assert.equal(verifyLedgerExport(forged, { trustEmbeddedKeys: true }).ok, true);
  assert.equal(verifyLedgerExport(forged, { trustedKeys: f.keys }).ok, false);
});

test('a required signature algorithm that is missing fails the check', async () => {
  const classical = createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'only-classical' }).privateKey]);
  const f = await fixture({ signer: classical });
  await appendEntries(f, f.shop, 1);
  const lines = await exportText(f, f.shop);
  assert.equal(verifyLedgerExport(lines, { trustedKeys: f.keys }).ok, true);
  if (!cryptoRegistry.isAvailable('ml-dsa-65')) return;
  const demanding = verifyLedgerExport(lines, { trustedKeys: f.keys, requireAlgorithms: ['ed25519', 'ml-dsa-65'] });
  assert.deepEqual(codes(demanding), ['checkpoint_invalid', 'head_unsigned', 'manifest_invalid']);
  const both = await fixture();
  await appendEntries(both, both.shop, 1);
  assert.equal(verifyLedgerExport(await exportText(both, both.shop), { trustedKeys: both.keys, requireAlgorithms: ['ed25519', 'ml-dsa-65'] }).ok, true);
});
