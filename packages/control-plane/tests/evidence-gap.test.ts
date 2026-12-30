/**
 * A period that holds numbers without a record. Where a recovery accepted the loss, the pack says which numbers
 * they are and goes on; where the schedule of the tenant took records away while they were read, it is refused.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, type TenantScope } from '@ameen/kernel';
import { recordsOf } from '../src/evidence/records.js';

type Ledger = Parameters<typeof recordsOf>[0];
const SCOPE = { tenantId: 'demo-shop' } as TenantScope;
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, at) => from + at);

/** A ledger that holds these numbers and answers as the real one does. `firstRetained`: what it says of the first it still keeps. */
function ledgerOf(sequences: readonly number[], firstRetained = 1): Ledger {
  let reads = 0;
  const kept = sequences.map((sequence) => ({ sequence, previous: { n: sequence - 1 }, hash: { n: sequence }, recordedAt: '2026-01-01T00:00:00.000Z', kind: 'entry', body: { type: 'thing.done' } }));
  return {
    read: async (_scope: unknown, { afterSequence = 0, limit = 100 }: { afterSequence?: number; limit?: number }) => {
      if ((reads += 1) > 200) throw new Error('the ledger was read 200 times for one pack');
      return { records: kept.filter(({ sequence }) => sequence > afterSequence).slice(0, limit), bounds: { last: kept.at(-1)?.sequence ?? 0, firstRetained } };
    },
  } as unknown as Ledger;
}

/** The lines of a pack in short: a number for a record, `from-through` for a line that names missing numbers. */
async function linesOf(ledger: Ledger, first: number, last: number, holds: () => Promise<boolean> = async () => true): Promise<{ lines: (number | string)[]; counted: number }> {
  const lines: (number | string)[] = [];
  let counted = 0;
  for await (const line of recordsOf(ledger, SCOPE, { first, last }, () => void (counted += 1), holds)) {
    const missing = line['missing'] as { from: number; through: number } | undefined;
    if (missing !== undefined) assert.equal(typeof line['why'], 'string', 'the line says why');
    lines.push(missing === undefined ? (line['sequence'] as number) : `${missing.from}-${missing.through}`);
  }
  return { lines, counted };
}

test('a pack over numbers that a recovery left without a record names them in a line and holds every record of the period once', async () => {
  const ledger = ledgerOf([...range(1, 5), ...range(40, 45), ...range(900, 1500)]);
  assert.deepEqual(await linesOf(ledger, 3, 42), { lines: [3, 4, 5, '6-39', 40, 41, 42], counted: 6 });
  assert.deepEqual((await linesOf(ledger, 1, 1000)).lines, [...range(1, 5), '6-39', ...range(40, 45), '46-899', ...range(900, 1000)]);
  assert.deepEqual((await linesOf(ledger, 10, 41)).lines, ['10-39', 40, 41], 'a period that begins among the missing numbers');
  assert.deepEqual((await linesOf(ledger, 4, 20)).lines, [4, 5, '6-20'], 'a period that ends among them: nothing above its end is named or given');
  assert.deepEqual((await linesOf(ledger, 10, 20)).lines, ['10-20'], 'a period of missing numbers alone');
  assert.deepEqual((await linesOf(ledgerOf(range(1, 1200)), 1, 1200)).lines, range(1, 1200), 'a ledger without a gap is given as before, with no line');
});

test('a pack is refused where records of its period were removed by the schedule while they were read', async () => {
  for (const [what, ledger] of [['its first records', ledgerOf(range(8, 20), 8)], ['all of them', ledgerOf([], 30)], ['records and a gap', ledgerOf([...range(12, 14), ...range(18, 20)], 12)]] as const) {
    await assert.rejects(linesOf(ledger, 3, 20), (error: unknown) => error instanceof PlatformError && error.code === ErrorCodes.CONFLICT, what);
  }
});

test('a pack is refused where a record is gone and the check of the ledger does not hold: no line says of a row that was taken away that it is merely missing', async () => {
  const ledger = ledgerOf([...range(1, 5), ...range(7, 12)]);
  let asked = 0;
  const damaged = async (): Promise<boolean> => ((asked += 1), false);
  for (const [first, last] of [[1, 12], [6, 6], [4, 7], [6, 12]] as const) {
    await assert.rejects(linesOf(ledger, first, last, damaged), (error: unknown) => error instanceof PlatformError && error.code === ErrorCodes.INTEGRITY_FAILED && /no recovery accepted/.test(error.message), `${first} to ${last}`);
  }
  assert.equal(asked, 4);
  // What stands before the missing number is given; nothing after it is.
  const given: unknown[] = [];
  await assert.rejects((async () => {
    for await (const line of recordsOf(ledger, SCOPE, { first: 1, last: 12 }, () => undefined, damaged)) given.push(line['sequence'] ?? line);
  })());
  assert.deepEqual(given, range(1, 5));
  // A period without a missing number does not ask, and is given as it is whatever the check would say.
  asked = 0;
  assert.deepEqual((await linesOf(ledger, 7, 12, damaged)).lines, range(7, 12));
  assert.deepEqual((await linesOf(ledger, 1, 5, damaged)).lines, range(1, 5));
  assert.equal(asked, 0);
});

test('the check of the ledger is asked once for a pack, however many stretches of numbers are missing', async () => {
  let asked = 0;
  const ledger = ledgerOf([...range(1, 3), ...range(10, 12), ...range(20, 22)]);
  assert.deepEqual((await linesOf(ledger, 1, 22, async () => ((asked += 1), true))).lines, [1, 2, 3, '4-9', 10, 11, 12, '13-19', 20, 21, 22]);
  assert.equal(asked, 1);
});
