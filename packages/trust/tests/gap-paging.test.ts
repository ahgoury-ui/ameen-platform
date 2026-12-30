/**
 * Behind a gap that a recovery accepted a ledger holds fewer records than numbers. A reader that
 * asks for as many records as there are numbers up to the end it looked at would take in what was
 * appended meanwhile, and say of a healthy ledger that it holds records beyond its end.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyLedgerExport } from '../src/index.js';
import { DAY, START, appendEntries, exportText, fixture, interleave, secondNode, type Fixture } from './helpers.js';
import { iso, recover, told } from './order-kit.js';

/** Three old records, four younger ones of which one is gone, and the recovery that accepts the gap. */
async function withGap(): Promise<Fixture> {
  const f = await fixture();
  await appendEntries(f, f.shop, 3);
  f.clock.advance(5 * DAY);
  await appendEntries(f, f.shop, 4, 4);
  f.stream().events.splice(3, 1);
  await recover(f);
  return f;
}

/** Runs `work` once for each of the first reads of records it makes, with two records appended by another node just before that read. */
async function withAppendsBeforeEachRead(work: (f: Fixture) => Promise<void>): Promise<number> {
  let came = 0;
  for (let nth = 1; nth <= 8; nth += 1) {
    const f = await withGap();
    const other = await secondNode(f);
    const done = interleave(f.storage, nth, () => appendEntries(other, f.shop, 2, 100), 'events.read');
    await work(f);
    if (!done()) break;
    came += 1;
    f.storage.intercept = undefined;
  }
  return came;
}

test('records appended while a ledger with an accepted gap is verified are not taken for records beyond its end', async () => {
  const came = await withAppendsBeforeEachRead(async (f) => {
    const result = await f.ledger.verify(f.shop);
    assert.deepEqual([result.ok, told(result)], [true, '']);
  });
  assert.ok(came >= 1, 'the ledger was read');
});

test('an export of such a ledger ends at the checkpoint its header names, whatever is appended while it is read', async () => {
  const came = await withAppendsBeforeEachRead(async (f) => {
    const lines = await exportText(f, f.shop);
    const offline = verifyLedgerExport(lines, { trustedKeys: await f.signer.publicKeys() });
    assert.deepEqual([offline.ok, told(offline)], [true, '']);
  });
  assert.ok(came >= 1, 'the ledger was read');
});

test('a purge of such a ledger is not refused as damage because another node appended while it was verified', async () => {
  const came = await withAppendsBeforeEachRead(async (f) => {
    const purged = await f.ledger.purge(f.shop, { before: iso(START + DAY) });
    assert.ok(purged.removed > 0);
    const result = await f.ledger.verify(f.shop);
    assert.deepEqual([result.ok, told(result)], [true, '']);
  });
  assert.ok(came >= 1, 'the ledger was read');
});
