/**
 * The acceptance item "purge leaves a verifiable chain", and its other half: records that are gone
 * without a signed purge are still found as deleted.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, canonicalJson, cryptoRegistry, type JsonObject } from '@ameen/kernel';
import { purgeMessage, recordDigest, verifyChain, verifyLedgerExport, type FindingCode, type LedgerRecord, type LedgerVerification, type PurgeStatement } from '../src/index.js';
import { DAY, START, appendEntries, executedReceipt, exportText, fixture, recordsOf, rehash, rejectsWith, type Fixture } from './helpers.js';

const codes = (result: LedgerVerification): FindingCode[] => [...new Set(result.findings.map((finding) => finding.code))].sort();
const iso = (ms: number): string => new Date(ms).toISOString();

/** Five old records (one a receipt), then three written ten days later. */
async function agedLedger(): Promise<Fixture> {
  const f = await fixture();
  await appendEntries(f, f.shop, 4);
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-old'));
  f.clock.advance(10 * DAY);
  await appendEntries(f, f.shop, 2, 5);
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-new'));
  return f;
}

test('purge leaves a verifiable chain: what is left verifies in the store and as an export, and says what was removed', async () => {
  const f = await agedLedger();
  const result = await f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) });
  assert.deepEqual(result, { removed: 5, through: 5 });

  const { records, bounds } = await f.ledger.read(f.shop);
  assert.deepEqual(bounds, { last: 10, firstRetained: 6 });
  assert.deepEqual(records.map((record) => [record.sequence, record.kind]), [[6, 'entry'], [7, 'entry'], [8, 'receipt'], [9, 'purge'], [10, 'checkpoint']]);
  const purge = records[3] as LedgerRecord;
  const statement = purge.body['statement'] as unknown as PurgeStatement;
  assert.deepEqual(statement, { ledger: 'tenant/demo-shop', through: 5, anchor: records[0]?.previous, reason: 'retention', purgedAt: iso(START + 10 * DAY) });
  assert.equal(purgeMessage(statement), `ameen.ledger-purge-v1\n${canonicalJson(statement)}`);

  const stored = await f.ledger.verify(f.shop);
  assert.deepEqual(stored.findings, []);
  assert.deepEqual([stored.firstSequence, stored.lastSequence, stored.purges, stored.checkpointedThrough], [6, 10, 1, 9]);

  const lines = await exportText(f, f.shop);
  const exported = verifyLedgerExport(lines, { trustedKeys: f.keys, expectLedger: 'tenant/demo-shop' });
  assert.deepEqual(exported.findings, []);
  assert.deepEqual([exported.firstSequence, exported.lastSequence, exported.records], [6, 10, 5]);

  // The chain goes on, and a second purge that removes the first purge's own statement still verifies.
  assert.equal((await f.ledger.append(f.shop, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 's' }, subject: 'x', data: {}, occurredAt: iso(START) })).sequence, 11);
  f.clock.advance(30 * DAY);
  await appendEntries(f, f.shop, 1, 20);
  assert.deepEqual(await f.ledger.purge(f.shop, { before: iso(START + 20 * DAY), reason: 'retention' }), { removed: 6, through: 11 });
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  const again = verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: f.keys });
  assert.deepEqual(again.findings, []);
  assert.deepEqual([again.firstSequence, again.purges], [12, 1]);
});

test('a purge removes only what is old enough, from the front, and nothing when nothing is old', async () => {
  const f = await agedLedger();
  assert.deepEqual(await f.ledger.purge(f.shop, { before: iso(START) }), { removed: 0, through: 0 });
  assert.equal(f.stream().last, 8, 'no statement is written for a purge that removed nothing');
  await rejectsWith(() => f.ledger.purge(f.shop, { before: 'yesterday' }), ErrorCodes.VALIDATION_FAILED);
  // Everything is old: the purge's own statement and checkpoint remain, and the ledger still verifies.
  f.clock.advance(100 * DAY);
  assert.deepEqual(await f.ledger.purge(f.shop, { before: iso(START + 50 * DAY) }), { removed: 8, through: 8 });
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.kind), ['purge', 'checkpoint']);
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  assert.deepEqual(verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: f.keys }).findings, []);
});

test('a purged receipt can no longer be fetched, a kept one can', async () => {
  const f = await agedLedger();
  assert.equal((await f.ledger.getReceipt(f.shop, 'rcp-old'))?.id, 'rcp-old');
  await f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) });
  assert.equal(await f.ledger.getReceipt(f.shop, 'rcp-old'), undefined);
  assert.equal((await f.ledger.getReceipt(f.shop, 'rcp-new'))?.id, 'rcp-new');
});

test('records gone from the front without a signed purge are found, in the store and in an export', async () => {
  const f = await agedLedger();
  await f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) });
  const lines = await exportText(f, f.shop);

  // One more record than the purge covered is removed, and the store is told it was a trim.
  f.stream().events.splice(0, 1);
  f.stream().firstRetained = 7;
  assert.deepEqual(codes(await f.ledger.verify(f.shop)), ['unauthorised_gap']);

  const short = verifyLedgerExport([lines[0] as string, ...lines.slice(2)], { trustedKeys: f.keys });
  assert.deepEqual(codes(short), ['records_missing', 'unauthorised_gap']);
});

test('a purge statement cannot be made or widened without the signing key', async () => {
  const f = await agedLedger();
  await f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) });
  const lines = await exportText(f, f.shop);
  const records = recordsOf(lines);
  assert.deepEqual(records.map((record) => record.kind), ['entry', 'entry', 'receipt', 'purge', 'checkpoint']);

  // The attacker drops record 6, rewrites the statement to cover it, and hashes everything again.
  const kept = structuredClone(records.slice(1));
  const purge = kept[2] as LedgerRecord;
  const widened = { ...(purge.body['statement'] as unknown as PurgeStatement), through: 6, anchor: (records[0] as LedgerRecord).hash };
  kept[2] = { ...purge, body: { ...purge.body, statement: widened as never } };
  const hidden = rehash(kept, 2);
  const result = verifyLedgerExport([lines[0] as string, ...hidden.map((record) => JSON.stringify(record))], { trustedKeys: f.keys });
  assert.deepEqual(codes(result), ['checkpoint_invalid', 'head_mismatch', 'head_unsigned', 'purge_invalid', 'records_missing', 'unauthorised_gap']);

  // A statement signed with someone else's key is no statement.
  const other = await fixture();
  await appendEntries(other, other.shop, 3);
  other.clock.advance(10 * DAY);
  await appendEntries(other, other.shop, 1, 4);
  await other.ledger.purge(other.shop, { before: iso(START + DAY) });
  assert.deepEqual(codes(verifyLedgerExport(await exportText(other, other.shop), { trustedKeys: f.keys })), ['checkpoint_invalid', 'head_unsigned', 'manifest_invalid', 'purge_invalid', 'unauthorised_gap']);
});

test('truncation is still found after a purge', async () => {
  const f = await agedLedger();
  await f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) });
  await appendEntries(f, f.shop, 2, 30);
  const lines = await exportText(f, f.shop);
  assert.deepEqual(codes(verifyLedgerExport(lines.slice(0, -2), { trustedKeys: f.keys })), ['head_mismatch', 'head_unsigned', 'truncated']);
  f.stream().events.splice(-2, 2);
  f.stream().last -= 2;
  assert.deepEqual(codes(await f.ledger.verify(f.shop)), ['truncated']);
});

test('a ledger that does not verify is not purged: the damage stays where it can be seen', async () => {
  const f = await agedLedger();
  (f.stream().events[1]?.data as { body: { subject: string } }).body.subject = 'rules:other';
  await rejectsWith(() => f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) }), ErrorCodes.INTEGRITY_FAILED);
  assert.deepEqual([f.stream().events.length, f.stream().last, f.stream().firstRetained], [8, 8, 1]);
});

test('if the signer fails, nothing is removed', async () => {
  const f = await agedLedger();
  const failing = await fixture({ storage: f.storage, clock: f.clock, signer: { sign: () => Promise.reject(new Error('no key')), publicKeys: () => f.signer.publicKeys() } });
  await assert.rejects(failing.ledger.purge(f.shop, { before: iso(START + 5 * DAY) }), /no key/);
  assert.deepEqual([f.stream().events.length, f.stream().firstRetained], [8, 1]);
});

test('nothing is removed before the signed statement is stored and remembered', async () => {
  // Storing the statement fails, then remembering its checkpoint fails: in both cases every record is still there.
  for (const call of ['events.append', 'kv.set']) {
    const f = await agedLedger();
    f.storage.failNext = { call, error: new Error('the database is down') };
    await assert.rejects(f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) }), /database is down/);
    assert.deepEqual([f.stream().firstRetained, f.stream().events.filter((event) => event.sequence <= 5).length], [1, 5], `after ${call} failed`);
    assert.equal(f.storage.calls.includes('events.trim'), false);
    assert.deepEqual((await f.ledger.verify(f.shop)).findings, [], 'and the ledger still verifies');
    // Repeating the purge completes it.
    assert.equal((await f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) })).removed, 5);
    assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  }
  const f = await agedLedger();
  await f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) });
  assert.ok(f.storage.calls.lastIndexOf('events.append') < f.storage.calls.indexOf('events.trim'), 'the statement is stored first');
  assert.ok(f.storage.calls.lastIndexOf('kv.set') < f.storage.calls.indexOf('events.trim'), 'and its checkpoint is remembered first');
});

test('an export during which a purge removes records fails instead of stating what is no longer true', async () => {
  const f = await agedLedger();
  const lines = f.ledger.export(f.shop)[Symbol.asyncIterator]();
  assert.match((await lines.next()).value as string, /"firstSequence":1/);
  await f.ledger.purge(f.shop, { before: iso(START + 5 * DAY) });
  await rejectsWith(async () => {
    for (;;) if ((await lines.next()).done) break;
  }, ErrorCodes.CONFLICT);
});

test('a signed purge accounts only for the record it names: a chain that continues from another record is a gap', async () => {
  const f = await fixture();
  const ledger = `tenant/${f.shop.tenantId}`;
  const at = iso(START);
  const digest = (text: string) => cryptoRegistry.hash('sha-256', text);
  const record = (sequence: number, previous: LedgerRecord['previous'], kind: LedgerRecord['kind'], body: JsonObject): LedgerRecord => {
    const unhashed = { ledger, sequence, previous, recordedAt: at, kind, body };
    return { ...unhashed, hash: recordDigest(cryptoRegistry, 'sha-256', unhashed) };
  };
  // Records 1 and 2 are gone. Record 3 continues from one record; the purge, signed with the real key, names `anchor`.
  const chain = async (anchor: LedgerRecord['previous']): Promise<LedgerRecord[]> => {
    const third = record(3, digest('the record that was really there'), 'entry', { type: 'policy.rules.changed' });
    const statement: PurgeStatement = { ledger, through: 2, anchor, reason: 'retention', purgedAt: at };
    const signature = await f.signer.sign(purgeMessage(statement));
    return [third, record(4, third.hash, 'purge', { statement, signature } as unknown as JsonObject)];
  };
  const expect = { ledger, firstSequence: 3, lastSequence: 4 };
  assert.deepEqual(codes(verifyChain(await chain(digest('the record that was really there')), expect, { trustedKeys: f.keys })), []);
  assert.deepEqual(codes(verifyChain(await chain(digest('another record')), expect, { trustedKeys: f.keys })), ['unauthorised_gap']);
});
