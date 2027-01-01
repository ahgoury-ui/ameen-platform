/**
 * Two processes on one store. The second one acts at an exact point inside an operation of the
 * first: before each of its storage calls in turn. No timing is involved.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, cryptoRegistry, isPlatformError } from '@ameen/kernel';
import { LEDGER_STREAM, STATE_NAMESPACE, genesisDigest, verifyLedgerExport, type LedgerRecord } from '../src/index.js';
import { DAY, SHOP, START, appendEntries, entry, executedReceipt, exportText, fixture, forgeChain, interleave, rejectsWith, secondNode, type Fixture } from './helpers.js';

const iso = (ms: number): string => new Date(ms).toISOString();
const witnessOf = (f: Fixture): { sequence: number } | undefined => f.storage.partition(SHOP).kv.get(`${STATE_NAMESPACE}\u0000ledger.checkpoint`)?.value as never;

/** Five old entries, two newer ones and a checkpoint: a ledger that a purge has something to take from. */
async function aged(): Promise<Fixture> {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  f.clock.advance(5 * DAY);
  await appendEntries(f, f.shop, 2, 6);
  await f.ledger.checkpoint(f.shop);
  return f;
}

/** Five old entries and a checkpoint, then two newer entries: a purge takes the remembered checkpoint with it. */
async function agedCheckpoint(): Promise<Fixture> {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  await f.ledger.checkpoint(f.shop);
  f.clock.advance(5 * DAY);
  await appendEntries(f, f.shop, 2, 6);
  return f;
}

/** How many storage calls `work` makes when nobody else is active. */
async function callsOf(work: (f: Fixture) => Promise<unknown>, make: () => Promise<Fixture> = aged): Promise<number> {
  const f = await make();
  const before = f.storage.calls.length;
  await work(f);
  return f.storage.calls.length - before;
}

const OTHERS: Readonly<Record<string, (other: Fixture) => Promise<unknown>>> = {
  'an append and a checkpoint': async (other) => {
    await other.ledger.append(other.shop, entry(50));
    await other.ledger.checkpoint(other.shop);
  },
  'a purge': (other) => other.ledger.purge(other.shop, { before: iso(START + DAY) }),
};

test('checking a ledger while another process writes or purges gives no false alarm, at whichever point the other acts', async () => {
  const calls = await callsOf((f) => f.ledger.verify(f.shop));
  assert.ok(calls >= 4);
  for (const [name, act] of Object.entries(OTHERS)) {
    for (let nth = 1; nth <= calls; nth += 1) {
      const f = await aged();
      const other = await secondNode(f);
      const ran = interleave(f.storage, nth, () => act(other));
      const result = await f.ledger.verify(f.shop);
      assert.ok(ran(), `${name} ran before call ${nth}`);
      assert.deepEqual(result.findings, [], `${name} before call ${nth} of the check`);
      assert.deepEqual((await f.ledger.verify(f.shop)).findings, [], `${name}: and the ledger is sound`);
    }
  }
});

test('a purge by another process that takes the remembered checkpoint with it is no damage, to a check or to a writer that is reading', async () => {
  const purge = (other: Fixture) => other.ledger.purge(other.shop, { before: iso(START + DAY) });
  const works: Readonly<Record<string, (f: Fixture) => Promise<unknown>>> = {
    check: async (f) => assert.deepEqual((await f.ledger.verify(f.shop)).findings, []),
    append: async (f) => void (await (await secondNode(f)).ledger.append(f.shop, entry(60))),
    export: async (f) => {
      const lines = await exportText(await secondNode(f), f.shop).catch((error: unknown) => (isPlatformError(error) && error.code === ErrorCodes.CONFLICT ? undefined : Promise.reject(error)));
      if (lines) assert.deepEqual(verifyLedgerExport(lines, { trustedKeys: f.keys }).findings, []);
    },
  };
  for (const [name, work] of Object.entries(works)) {
    const calls = await callsOf(work, agedCheckpoint);
    for (let nth = 1; nth <= calls; nth += 1) {
      const f = await agedCheckpoint();
      const other = await secondNode(f);
      const ran = interleave(f.storage, nth, () => purge(other));
      await work(f).catch((error: unknown) => assert.fail(`${name}, a purge before call ${nth}: ${String(error)}`));
      assert.ok(ran());
      assert.equal(f.stream().firstRetained, 7, 'the purge took records 1 to 6, the old checkpoint among them');
      assert.deepEqual((await f.ledger.verify(f.shop)).findings, [], `${name}: the ledger is sound`);
    }
  }
});

test('an export made while another process purges either verifies or is refused as a conflict; it is never signed and wrong', async () => {
  const calls = await callsOf((f) => exportText(f, f.shop));
  const outcomes = new Set<string>();
  for (let nth = 1; nth <= calls; nth += 1) {
    const f = await aged();
    const other = await secondNode(f);
    const ran = interleave(f.storage, nth, () => other.ledger.purge(f.shop, { before: iso(START + DAY) }));
    let lines: string[] | undefined;
    try {
      lines = await exportText(f, f.shop);
    } catch (error) {
      assert.ok(isPlatformError(error) && error.code === ErrorCodes.CONFLICT, `a purge before call ${nth}: refused with ${String(error)}`);
    }
    assert.ok(ran());
    if (lines) assert.deepEqual(verifyLedgerExport(lines, { trustedKeys: f.keys }).findings, [], `a purge before call ${nth} of the export`);
    outcomes.add(lines ? 'verified' : 'conflict');
    assert.deepEqual(verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: f.keys }).findings, [], 'the next export verifies');
  }
  assert.ok(outcomes.has('verified'));
});

test('the remembered checkpoint never goes back: of two processes the later checkpoint stays, whichever writes last', async () => {
  for (const point of ['kv.get', 'kv.set']) {
    const f = await fixture();
    await appendEntries(f, f.shop, 5);
    const other = await secondNode(f);
    // The first process has stored its checkpoint (record 6) and is about to remember it; the other gets in with records 7 and 8.
    const ran = interleave(f.storage, 1, async () => {
      await other.ledger.append(other.shop, entry(6));
      await other.ledger.checkpoint(other.shop);
    }, point);
    await f.ledger.checkpoint(f.shop);
    assert.ok(ran());
    assert.equal(witnessOf(f)?.sequence, 8, `interleaved before ${point}`);
    assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
    // Had it gone back to 6, cutting the ledger to 6 records would pass.
    const stream = f.stream();
    stream.events.splice(6);
    stream.last = 6;
    assert.equal((await f.ledger.verify(f.shop)).ok, false);
  }
});

test('an entry that is to be there once is written once: by two processes in every order, after a stop that nobody heard of, and beyond what one look reads', async () => {
  const note = { ...entry(1), type: 'test.notice' };
  const once = (f: Pick<Fixture, 'ledger'>, scope: Fixture['shop'], after: number) => f.ledger.appendOnce(scope, note, { after, isSame: ({ body }) => body['type'] === 'test.notice' });
  const count = async (f: Fixture): Promise<number> => (await f.ledger.read(f.shop, { limit: 1000 })).records.filter(({ body }) => body['type'] === 'test.notice').length;
  const make = async (): Promise<Fixture> => {
    const f = await fixture();
    await appendEntries(f, f.shop, 3);
    return f;
  };
  const calls = await callsOf((f) => once(f, f.shop, 0), make);
  assert.ok(calls >= 2, `${calls} calls`);
  for (let at = 1; at <= calls; at += 1) {
    const f = await make();
    const other = await secondNode(f);
    const ran = interleave(f.storage, at, async () => {
      await appendEntries(other, f.shop, 1, 9);
      assert.equal(await once(other, f.shop, 0), true);
    });
    const wrote = await once(f, f.shop, 0);
    assert.deepEqual([ran(), await count(f), wrote], [true, 1, false], `before call ${at}`);
    assert.equal((await f.ledger.verify(f.shop)).ok, true);
  }
  const long = await fixture({ checkpointEvery: 100 });
  await once(long, long.shop, 0);
  await appendEntries(long, long.shop, 1200);
  assert.equal(await once(long, long.shop, 0), false);
  assert.equal(await once(long, long.shop, 1), true, 'whoever knows of the first may write the next');
});

test('two processes that write turn by turn keep one chain and still write checkpoints', async () => {
  const f = await fixture({ checkpointEvery: 4 });
  const other = await secondNode(f, { checkpointEvery: 4 });
  for (let n = 1; n <= 12; n += 1) await (n % 2 ? f : other).ledger.append(f.shop, entry(n));
  const result = await f.ledger.verify(f.shop);
  assert.deepEqual(result.findings, []);
  assert.ok(result.checkpoints >= 2, 'checkpoints are written although every writer keeps finding the other got in first');
});

test('looking up a receipt while another process purges it gives the receipt or none, never an alarm', async () => {
  const make = async (): Promise<Fixture> => {
    const f = await fixture();
    await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-old'));
    f.clock.advance(5 * DAY);
    await appendEntries(f, f.shop, 2);
    return f;
  };
  const calls = await callsOf((f) => f.ledger.getReceipt(f.shop, 'rcp-old'), make);
  assert.ok(calls >= 2);
  for (let nth = 1; nth <= calls; nth += 1) {
    const f = await make();
    const other = await secondNode(f);
    const ran = interleave(f.storage, nth, () => other.ledger.purge(f.shop, { before: iso(START + DAY) }));
    // The purge comes before the record is read, so the answer is "none": not an integrity failure, although the index still named a record.
    assert.equal(await f.ledger.getReceipt(f.shop, 'rcp-old'), undefined, `a purge before call ${nth}`);
    assert.ok(ran());
    assert.equal(await f.ledger.getReceipt(f.shop, 'rcp-old'), undefined, 'afterwards it is gone');
  }
});

test('an append does not wait for a purge to verify the ledger: it is written first, and the purge leaves it alone', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  await f.ledger.checkpoint(f.shop);
  let appended: Promise<{ sequence: number }> | undefined;
  // The purge reads the ledger to verify it. An append that arrives then is not queued behind that reading.
  interleave(f.storage, 1, async () => void (appended = f.ledger.append(f.shop, entry(6))), 'events.read');
  const purged = await f.ledger.purge(f.shop, { before: iso(START + DAY) });
  assert.equal((await (appended as Promise<{ sequence: number }>)).sequence, 7, 'the append went in before the purge wrote anything');
  // Everything is old enough, but only what was verified is removed: the record that came meanwhile stays.
  assert.deepEqual(purged, { removed: 6, through: 6 });
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => [record.sequence, record.kind]), [[7, 'entry'], [8, 'purge'], [9, 'checkpoint']]);
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
});

test('what was stored while a purge verified the ledger is checked before the purge signs: a record that does not link is refused', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  await f.ledger.checkpoint(f.shop);
  const stream = f.stream();
  // After the verification, someone with the database adds a record that is hashed correctly and continues from nowhere.
  const added = interleave(f.storage, 2, async () => {
    const [forged] = forgeChain(`tenant/${SHOP}`, [{ body: { ...entry(7), subject: 'forged' } as never }], { sequence: 6, hash: genesisDigest(cryptoRegistry, 'sha-256', 'elsewhere') }) as [LedgerRecord];
    stream.events.push({ stream: LEDGER_STREAM, type: 'ledger.entry', sequence: 7, recordedAt: forged.recordedAt, data: forged as never });
    stream.last = 7;
  }, 'kv.get');
  const error = await rejectsWith(() => f.ledger.purge(f.shop, { before: iso(START + DAY) }), ErrorCodes.INTEGRITY_FAILED);
  assert.equal(added(), true);
  assert.match(error.message, /record 7, stored while the ledger was being verified, does not continue the chain/);
  assert.deepEqual([stream.events.length, stream.firstRetained], [7, 1], 'nothing was signed and nothing removed');
});

test('a writer that lost to another waits before it tries again, a random time taken from the kernel registry', async () => {
  const waits: number[] = [];
  const f = await fixture({ pause: async (attempt) => void waits.push(attempt) });
  const other = await secondNode(f);
  await f.ledger.append(f.shop, entry(1));
  await other.ledger.append(f.shop, entry(2));
  // This node still believes the ledger ends at record 1: its append is refused by the store, and it comes back.
  assert.equal((await f.ledger.append(f.shop, entry(3))).sequence, 3);
  assert.deepEqual(waits, [1]);

  // Without an injected wait, the length of the wait comes from the registry's random bytes.
  const asked: number[] = [];
  const crypto = { ...cryptoRegistry, randomBytes: (length: number) => (asked.push(length), new Uint8Array(length)) };
  const g = await fixture({ crypto, pause: undefined as never });
  const peer = await secondNode(g);
  await g.ledger.append(g.shop, entry(1));
  await peer.ledger.append(g.shop, entry(2));
  assert.equal((await g.ledger.append(g.shop, entry(3))).sequence, 3);
  assert.deepEqual(asked, [2]);
});

test('records taken from the front while a purge verified the ledger send the purge back to verify: it does not sign for a start nobody checked', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  await f.ledger.checkpoint(f.shop);
  const stream = f.stream();
  // After the verification, someone with the database removes the first two records and says the store trimmed them.
  const removed = interleave(f.storage, 2, async () => {
    stream.events.splice(0, 2);
    stream.firstRetained = 3;
  }, 'kv.get');
  const error = await rejectsWith(() => f.ledger.purge(f.shop, { before: iso(START + DAY) }), ErrorCodes.INTEGRITY_FAILED);
  assert.equal(removed(), true);
  assert.match(error.message, /unauthorised_gap/);
  assert.deepEqual(stream.events.map((event) => event.sequence), [3, 4, 5, 6], 'nothing was signed and nothing more removed');
});

test('a record stored while a purge verified the ledger must match its own hash, also when the records after it link on', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  await f.ledger.checkpoint(f.shop);
  const stream = f.stream();
  const end = (stream.events.at(-1) as { data: unknown }).data as LedgerRecord;
  // After the verification: a record that links on correctly and was changed after it was hashed, and a sound record after it.
  const added = interleave(f.storage, 2, async () => {
    const [changed, sound] = forgeChain(`tenant/${SHOP}`, [{ body: { ...entry(7) } as never }, { body: { ...entry(8) } as never }], { sequence: 6, hash: end.hash }) as [LedgerRecord, LedgerRecord];
    const tampered = { ...changed, body: { ...changed.body, subject: 'changed after it was hashed' } };
    for (const record of [tampered, sound]) stream.events.push({ stream: LEDGER_STREAM, type: 'ledger.entry', sequence: record.sequence, recordedAt: record.recordedAt, data: record as never });
    stream.last = 8;
  }, 'kv.get');
  const error = await rejectsWith(() => f.ledger.purge(f.shop, { before: iso(START + DAY) }), ErrorCodes.INTEGRITY_FAILED);
  assert.equal(added(), true);
  assert.match(error.message, /record 7, stored while the ledger was being verified/);
  assert.deepEqual([stream.events.length, stream.firstRetained], [8, 1], 'nothing was signed and nothing removed');
});
