/** Which record of a ledger a restore names as the first that does not open: never a number it cannot know. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, tenantScope } from '@ameen/kernel';
import type { StoreAdapter } from '@ameen/store';
import { firstClosed } from '../src/backup/restore.js';

/** A stream that holds `held`, of which `bad` do not open: a read that would give one of them out is refused, as the store does. */
function ledgerOf(held: readonly number[], bad: readonly number[]): Pick<StoreAdapter, 'storage'> {
  const events = {
    bounds: async () => ({ firstRetained: held[0] ?? 1, last: held.at(-1) ?? 0 }),
    read: async (_scope: unknown, _stream: string, { afterSequence = 0, limit = 100 }: { afterSequence?: number; limit?: number } = {}) => {
      const page = held.filter((sequence) => sequence > afterSequence).slice(0, limit);
      if (page.some((sequence) => bad.includes(sequence))) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'a sealed row does not open');
      return page.map((sequence) => ({ sequence }));
    },
  };
  return { storage: { events } } as unknown as Pick<StoreAdapter, 'storage'>;
}
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, index) => from + index);
const scope = tenantScope('demo-shop');

test('a ledger whose front was purged and whose first record does not open: the record is named by its own number, not as record 1', async () => {
  assert.deepEqual(await firstClosed(ledgerOf(range(21, 40), [21]), scope), { sequence: 21 });
  assert.deepEqual(await firstClosed(ledgerOf(range(21, 40), [33]), scope), { sequence: 33 });
  assert.deepEqual(await firstClosed(ledgerOf(range(1, 1200), [777]), scope), { sequence: 777 });
  assert.deepEqual(await firstClosed(ledgerOf(range(21, 40), [40]), scope), { sequence: 40 }, 'the last one');
});

test('a ledger that opens whole, or holds nothing, has no such record', async () => {
  assert.equal(await firstClosed(ledgerOf(range(21, 40), []), scope), undefined);
  assert.equal(await firstClosed(ledgerOf([], []), scope), undefined);
});

test('records are missing before the one that does not open, or the one behind it does not open either: no number is given, only the last record that opens', async () => {
  // Records 26 to 29 were taken out and 30 was changed: 26 would be a wrong number.
  assert.deepEqual(await firstClosed(ledgerOf([...range(21, 25), ...range(30, 40)], [30]), scope), { after: 25 });
  // 26 and 27 do not open. From outside that looks the same as a gap, so no number is claimed here either.
  assert.deepEqual(await firstClosed(ledgerOf(range(21, 40), [26, 27]), scope), { after: 25 });
});

test('a store that does not answer is no damage: the error is passed on', async () => {
  const away = { storage: { events: { bounds: async () => ({ firstRetained: 1, last: 3 }), read: async () => { throw new PlatformError(ErrorCodes.UNAVAILABLE, 'away'); } } } } as unknown as Pick<StoreAdapter, 'storage'>;
  await assert.rejects(firstClosed(away, scope), (error: unknown) => error instanceof PlatformError && error.code === ErrorCodes.UNAVAILABLE);
});
