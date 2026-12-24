/**
 * Damage to a stored ledger must stay visible. Each test damages the store the way someone with the
 * database can, then lets the ledger go on working (append, checkpoint, export, purge), and checks
 * that the damage is still found afterwards and that nothing was signed over it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, platformScope, type PlatformError } from '@ameen/kernel';
import { STATE_NAMESPACE, verifyLedgerExport } from '../src/index.js';
import { DAY, SHOP, STAFF, START, appendEntries, codesOf, entry, executedReceipt, exportText, fixture, forgeChain, rejectsWith, replaceStored, secondNode, type Fixture } from './helpers.js';

const iso = (ms: number): string => new Date(ms).toISOString();
const LEDGER = `tenant/${SHOP}`;
const witnessOf = (f: Fixture): unknown => f.storage.partition(SHOP).kv.get(`${STATE_NAMESPACE}\u0000ledger.checkpoint`)?.value;
const forgedEntries = (count: number, recordedAt?: string) => Array.from({ length: count }, (_, n) => ({ body: { ...entry(n), subject: 'forged' } as never, ...(recordedAt ? { recordedAt } : {}) }));

/** The ordinary work that follows damage. Each must refuse and leave the store as it was. */
const WORK: Readonly<Record<string, (f: Fixture) => Promise<unknown>>> = {
  append: (f) => f.ledger.append(f.shop, entry(99)),
  checkpoint: (f) => f.ledger.checkpoint(f.shop),
  export: (f) => exportText(f, f.shop),
  purge: (f) => f.ledger.purge(f.shop, { before: iso(START + 100 * DAY) }),
  receipt: (f) => f.ledger.writeReceipt(f.shop, executedReceipt('rcp-9')),
};

test('a ledger cut short below its remembered checkpoint is refused by every write, in the same process and after a restart, and stays truncated', async () => {
  for (const restart of [false, true]) {
    for (const [name, work] of Object.entries(WORK)) {
      const reported: [string, PlatformError][] = [];
      let f = await fixture({ onIntegrityFailure: (ledger, error) => void reported.push([ledger, error]) });
      await appendEntries(f, f.shop, 5);
      await f.ledger.checkpoint(f.shop);
      await appendEntries(f, f.shop, 3, 6);
      await f.ledger.checkpoint(f.shop);
      const witness = witnessOf(f);
      const stream = f.stream();
      stream.events.splice(3);
      stream.last = 3;
      assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['truncated'], `${name}: found before`);
      if (restart) f = await secondNode(f, { onIntegrityFailure: (ledger, error) => void reported.push([ledger, error]) });

      const label = `${name}, ${restart ? 'after a restart' : 'same process'}`;
      const refusal = await rejectsWith(() => work(f), ErrorCodes.INTEGRITY_FAILED, label);
      if (name !== 'purge') assert.match(refusal.message, /ends at record 3, but it reached record 10/, `${label}: the refusal says what is wrong`);
      assert.equal(f.stream().last, 3, `${label}: nothing was written`);
      assert.deepEqual(witnessOf(f), witness, `${label}: the remembered checkpoint was not lowered`);
      assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['truncated'], `${label}: still found`);
      assert.ok(reported.length > 0 && reported.every(([ledger, error]) => ledger === LEDGER && error.code === ErrorCodes.INTEGRITY_FAILED), `${label}: reported`);
    }
  }
});

test('a process that has seen the end of a ledger does not continue from an earlier or another end, also where no checkpoint is remembered', async () => {
  // A tenant ledger that never had a checkpoint: there is no witness, only what this process saw.
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  const stream = f.stream();
  const kept = stream.events.slice(0, 3);
  stream.events = [...kept];
  stream.last = 3;
  await rejectsWith(() => f.ledger.append(f.shop, entry(6)), ErrorCodes.INTEGRITY_FAILED, 'cut');
  await rejectsWith(() => exportText(f, f.shop), ErrorCodes.INTEGRITY_FAILED, 'cut, export');
  assert.equal(f.stream().last, 3);

  // Records 4 and 5 rewritten and a sixth added: the end this process wrote is no longer there.
  const g = await fixture();
  await appendEntries(g, g.shop, 5);
  const records = (await g.ledger.read(g.shop)).records;
  replaceStored(g.stream(), [...records.slice(0, 3), ...forgeChain(LEDGER, forgedEntries(3), records[2])]);
  await rejectsWith(() => g.ledger.append(g.shop, entry(7)), ErrorCodes.INTEGRITY_FAILED, 'rewritten');
  assert.equal(g.stream().last, 6);

  // The platform's ledger has no witness at all.
  const p = await fixture();
  for (let n = 1; n <= 4; n += 1) await p.ledger.appendPlatform(platformScope(), entry(n));
  p.platformLog.stream.events.splice(2);
  p.platformLog.stream.last = 2;
  await rejectsWith(() => p.ledger.appendPlatform(platformScope(), entry(5)), ErrorCodes.INTEGRITY_FAILED, 'platform');
  assert.equal(p.platformLog.stream.last, 2);
});

test('a ledger rewritten to the same length does not verify, and nothing is exported or added: the record where the checkpoint stood must be that checkpoint', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  await f.ledger.checkpoint(f.shop);
  replaceStored(f.stream(), forgeChain(LEDGER, forgedEntries(6)));

  const result = await f.ledger.verify(f.shop);
  assert.equal(result.ok, false);
  assert.deepEqual(codesOf(result), ['witness_mismatch']);
  for (const node of [f, await secondNode(f)]) {
    await rejectsWith(() => exportText(node, node.shop), ErrorCodes.INTEGRITY_FAILED, 'export');
    await rejectsWith(() => node.ledger.append(node.shop, entry(7)), ErrorCodes.INTEGRITY_FAILED, 'append');
    await rejectsWith(() => node.ledger.purge(node.shop, { before: iso(START + DAY) }), ErrorCodes.INTEGRITY_FAILED, 'purge');
  }
  assert.equal(f.stream().last, 6);
  assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['witness_mismatch']);

  // The same with one record more: the forgery is longer than the ledger was.
  const g = await fixture();
  await appendEntries(g, g.shop, 5);
  await g.ledger.checkpoint(g.shop);
  replaceStored(g.stream(), forgeChain(LEDGER, forgedEntries(9)));
  assert.deepEqual(codesOf(await g.ledger.verify(g.shop)), ['witness_mismatch']);
  await rejectsWith(() => (async () => (await secondNode(g)).ledger.append(g.shop, entry(10)))(), ErrorCodes.INTEGRITY_FAILED);

  // Something else stored in the place of the remembered checkpoint is damage too, not "no checkpoint".
  const h = await fixture();
  await appendEntries(h, h.shop, 2);
  await h.ledger.checkpoint(h.shop);
  h.storage.partition(SHOP).kv.set(`${STATE_NAMESPACE}\u0000ledger.checkpoint`, { value: { sequence: 'three' }, version: 9 });
  assert.deepEqual(codesOf(await h.ledger.verify(h.shop)), ['witness_mismatch']);
  await rejectsWith(() => (async () => (await secondNode(h)).ledger.append(h.shop, entry(3)))(), ErrorCodes.INTEGRITY_FAILED);
});

test('a purge does not carry damage away: records gone from the front, or a rewritten and backdated ledger, are not purged and still fail afterwards', async () => {
  // Records 1 to 3 deleted without a purge statement, then an ordinary purge.
  const f = await fixture();
  await appendEntries(f, f.shop, 6);
  f.clock.advance(10 * DAY);
  await appendEntries(f, f.shop, 2, 7);
  const stream = f.stream();
  stream.events.splice(0, 3);
  stream.firstRetained = 4;
  assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['unauthorised_gap']);
  await rejectsWith(() => f.ledger.purge(f.shop, { before: iso(START + DAY) }), ErrorCodes.INTEGRITY_FAILED);
  assert.deepEqual([f.stream().firstRetained, f.stream().events.length], [4, 5], 'nothing was removed and no statement was added');
  assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['unauthorised_gap']);

  // The whole ledger rewritten with times long past, so that the retention run would take all of it.
  const g = await fixture();
  await g.retention.setSchedule(g.shop, { ledger: 365 }, STAFF);
  await appendEntries(g, g.shop, 5);
  await g.ledger.checkpoint(g.shop);
  const genuine = (await g.ledger.read(g.shop)).records;
  const backdated = genuine.map((record) => ({ kind: record.kind, body: record.kind === 'entry' ? ({ ...record.body, subject: 'forged' } as never) : record.body, recordedAt: '2020-01-01T00:00:00.000Z' }));
  replaceStored(g.stream(), forgeChain(LEDGER, backdated));
  const restarted = await secondNode(g);
  const before = await restarted.ledger.verify(g.shop);
  assert.equal(before.ok, false);
  const run = await restarted.retention.run(g.shop).catch((error: PlatformError) => error.code);
  assert.ok(run === ErrorCodes.INTEGRITY_FAILED || (typeof run === 'object' && run.failed['ledger'] === ErrorCodes.INTEGRITY_FAILED && run.removed['ledger'] === undefined), 'the run reports the ledger as failed');
  assert.deepEqual([g.stream().firstRetained, g.stream().events.length], [1, 7], 'nothing was removed');
  assert.deepEqual(codesOf(await restarted.ledger.verify(g.shop)), codesOf(before));
  await rejectsWith(() => exportText(restarted, g.shop), ErrorCodes.INTEGRITY_FAILED);
});

test('a ledger whose records are relinked but not signed again is not purged: a broken link between old records is damage', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 4);
  await f.ledger.checkpoint(f.shop);
  f.clock.advance(10 * DAY);
  await appendEntries(f, f.shop, 1, 5);
  await f.ledger.checkpoint(f.shop);
  // Record 2 replaced by one that hashes correctly on its own; record 3 still names the old record 2.
  const stream = f.stream();
  const [second] = forgeChain(LEDGER, [{ body: { ...entry(2), subject: 'forged' } as never }], { sequence: 1, hash: (stream.events[0]?.data as { hash: never }).hash });
  (stream.events[1] as { data: unknown }).data = second;
  assert.deepEqual(codesOf(await f.ledger.verify(f.shop)), ['broken_link']);
  await rejectsWith(() => f.ledger.purge(f.shop, { before: iso(START + DAY) }), ErrorCodes.INTEGRITY_FAILED);
  assert.equal(f.stream().events.length, 7);
});

test('more records after the last checkpoint than any writer allows is a finding, more than this node allows a notice; an untouched ledger has neither', async () => {
  const f = await fixture({ checkpointEvery: 3 });
  for (let n = 1; n <= 20; n += 1) {
    await f.ledger.append(f.shop, entry(n));
    const untouched = await f.ledger.verify(f.shop);
    assert.deepEqual([untouched.findings, untouched.notices], [[], []], `an untouched ledger of ${n} entries`);
  }
  // The checkpoints stripped and the witness deleted: all that is left to see is that nothing is signed.
  const entries = (await f.ledger.read(f.shop)).records.filter((record) => record.kind === 'entry');
  replaceStored(f.stream(), forgeChain(LEDGER, entries.map((record) => ({ body: record.body }))));
  f.storage.partition(SHOP).kv.delete(`${STATE_NAMESPACE}\u0000ledger.checkpoint`);
  // Twenty unsigned records: a node with a larger limit could have written them, so it is pointed out and no more.
  const stripped = await (await secondNode(f, { checkpointEvery: 3 })).ledger.verify(f.shop);
  assert.deepEqual([stripped.ok, stripped.findings], [true, []]);
  assert.match(stripped.notices.join(), /20 records follow the last valid checkpoint, more than the 6 this node allows/);
  // No limit lets a writer go beyond a thousand.
  for (const [count, codes] of [[1000, []], [1001, ['unsigned_tail']]] as const) {
    replaceStored(f.stream(), forgeChain(LEDGER, forgedEntries(count)));
    assert.deepEqual(codesOf(await (await secondNode(f, { checkpointEvery: 3 })).ledger.verify(f.shop)), codes, `${count} unsigned records`);
  }
});

test('a node with a lower limit than the one that wrote the ledger raises no alarm: it can check it, purge it and go on writing', async () => {
  for (const [wrote, count] of [[100, 50], [0, 30]] as const) {
    const f = await fixture({ checkpointEvery: wrote });
    await appendEntries(f, f.shop, count);
    const g = await secondNode(f, { checkpointEvery: 10 });
    const seen = await g.ledger.verify(f.shop);
    assert.deepEqual([seen.ok, seen.findings], [true, []], `written with ${wrote}`);
    assert.match(seen.notices.join(), new RegExp(`${count} records follow the last valid checkpoint, more than the 20 this node allows`));
    f.clock.advance(2 * DAY);
    assert.deepEqual(await g.ledger.purge(f.shop, { before: iso(START + DAY) }), { removed: count, through: count });
    // The next record written here comes with a checkpoint, and then there is nothing left to point out.
    await g.ledger.append(f.shop, entry(99));
    const after = await g.ledger.verify(f.shop);
    assert.deepEqual([after.ok, after.findings, after.notices], [true, [], []]);
  }
});

test('on a damaged ledger nothing is deleted without a record: retention and erasure refuse before they remove anything', async () => {
  let left = 3;
  const orders = { name: 'orders', collect: async () => [], erase: async () => { const erased = left; left = 0; return erased; } };
  const f = await fixture({ sources: [orders] });
  await f.retention.setSchedule(f.shop, { requests: 1 }, STAFF);
  const closed = await f.requests.open(f.shop, { subjectId: 'cust-7', type: 'access', channel: 'web', actor: STAFF });
  await f.requests.fulfil(f.shop, closed.id, { actor: STAFF });
  const erasure = await f.requests.open(f.shop, { subjectId: 'cust-8', type: 'erasure', channel: 'web', actor: STAFF });
  await f.ledger.checkpoint(f.shop);
  f.clock.advance(3 * DAY);
  const stream = f.stream();
  stream.events.splice(2);
  stream.last = 2;
  const restarted = await secondNode(f, { sources: [orders] });
  await rejectsWith(() => restarted.retention.run(f.shop), ErrorCodes.INTEGRITY_FAILED, 'retention');
  assert.ok(await restarted.requests.get(f.shop, closed.id), 'the closed request is still there');
  await rejectsWith(() => restarted.requests.fulfil(f.shop, erasure.id, { actor: STAFF }), ErrorCodes.INTEGRITY_FAILED, 'erasure');
  assert.equal(left, 3, 'nothing was erased');
  assert.equal(stream.events.length, 2);

  // On a sound ledger the same work is on record before it is done.
  const sound = await fixture({ sources: [orders] });
  await sound.retention.setSchedule(sound.shop, { requests: 1 }, STAFF);
  const asked = await sound.requests.open(sound.shop, { subjectId: 'cust-8', type: 'erasure', channel: 'web', actor: STAFF });
  await sound.requests.fulfil(sound.shop, asked.id, { actor: STAFF });
  await sound.retention.run(sound.shop);
  const types = (await sound.ledger.read(sound.shop)).records.map((record) => record.body['type']);
  assert.deepEqual(types, ['retention.schedule.changed', 'dsr.opened', 'dsr.fulfilment_started', 'dsr.completed', 'retention.started', 'retention.purged']);
});

test('a signer that stops is not silent: failures are reported, and after the limit of unsigned records appends are refused until it signs again', async () => {
  let alive = true;
  const good = await fixture();
  const signer = { sign: (message: string) => (alive ? good.signer.sign(message) : Promise.reject(new Error('the key service is down'))), publicKeys: () => good.signer.publicKeys() };
  const failures: string[] = [];
  const f = await fixture({ signer, checkpointEvery: 2, maxUnsigned: 4, onCheckpointFailure: (ledger) => void failures.push(ledger) });
  alive = false;
  await appendEntries(f, f.shop, 4);
  assert.equal(f.stream().last, 4, 'up to the limit, entries are still recorded');
  assert.ok(failures.length >= 2 && failures.every((ledger) => ledger === LEDGER), 'each checkpoint that was due and failed is reported');
  const refused = await rejectsWith(() => f.ledger.append(f.shop, entry(5)), ErrorCodes.UNAVAILABLE);
  assert.match(refused.message, /no checkpoint signs for/);
  assert.equal(f.stream().last, 4, 'nothing is recorded past the limit');
  // Without a reporter the refusal is the same: the default does not hide a dead signer.
  const quiet = await fixture({ signer, checkpointEvery: 2 });
  await appendEntries(quiet, quiet.hotel, 4);
  await rejectsWith(() => quiet.ledger.append(quiet.hotel, entry(5)), ErrorCodes.UNAVAILABLE);

  alive = true;
  await f.ledger.append(f.shop, entry(5));
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.kind).slice(4), ['checkpoint', 'entry'], 'the checkpoint comes first, in the same write');
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  assert.equal(verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: f.keys }).ok, true);
});

test('settings that could leave a ledger without checkpoints are refused', async () => {
  await rejectsWith(() => fixture({ checkpointEvery: 1001 }), ErrorCodes.VALIDATION_FAILED, 'a writer looks back 1000 records at most');
  await rejectsWith(() => fixture({ checkpointEvery: 10, maxUnsigned: 5 }), ErrorCodes.VALIDATION_FAILED, 'below the checkpoint interval');
  await rejectsWith(() => fixture({ checkpointEvery: 10, maxUnsigned: 0 }), ErrorCodes.VALIDATION_FAILED, 'the limit cannot be switched off');
  await rejectsWith(() => fixture({ checkpointEvery: 10, maxUnsigned: 1001 }), ErrorCodes.VALIDATION_FAILED);
  await fixture({ checkpointEvery: 1000 });
});
