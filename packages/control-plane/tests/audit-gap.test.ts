/**
 * Behind a gap that a recovery accepted, a ledger holds fewer records than numbers. Who pages through it by
 * numbers is given records above the end that was asked for unless they are left out, and then shows a record
 * twice, or never comes to an end.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ControlPlaneDeps } from '../src/deps.js';
import { Input } from '../src/input.js';
import { auditRoutes, ledgerPage } from '../src/sections/audit.js';

interface Kept { readonly sequence: number; readonly kind: string }
const SHAPE = { before: 'integer?', limit: 'integer?' } as const;

/** A ledger that holds these numbers and answers as the real one does: the records after a number, the oldest first, as many as were asked for. */
function ledgerOf(sequences: readonly number[], receipts: (sequence: number) => boolean) {
  const kept: Kept[] = sequences.map((sequence) => ({ sequence, kind: receipts(sequence) ? 'receipt' : 'event' }));
  let reads = 0;
  const read = async (_scope: unknown, { afterSequence = 0, limit = 100 }: { afterSequence?: number; limit?: number }) => {
    if ((reads += 1) > 500) throw new Error('the ledger was read 500 times for one page');
    return { records: kept.filter(({ sequence }) => sequence > afterSequence).slice(0, limit), bounds: { last: kept.at(-1)?.sequence ?? 0, firstRetained: kept[0]?.sequence ?? 1 } };
  };
  const deps = { trust: { ledger: { read } } } as unknown as ControlPlaneDeps;
  return { deps, kept, reset: () => (reads = 0) };
}
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, at) => from + at);
/** Records 1 to 5, then nothing up to 40, then 40 to 60 and, far on, 400 to 430: two gaps, one wider than a page. */
const WITH_GAPS = [...range(1, 5), ...range(40, 60), ...range(400, 430)];

async function pages(next: (before: number | undefined) => Promise<{ items: Kept[]; before?: number }>): Promise<number[]> {
  const seen: number[] = [];
  let before: number | undefined;
  for (let page = 0; page < 200; page += 1) {
    const got = await next(before);
    seen.push(...got.items.map(({ sequence }) => sequence));
    if (got.before === undefined) return seen;
    assert.ok(before === undefined || got.before < before, `the next page begins below this one: ${got.before} after ${before}`);
    before = got.before;
  }
  throw new Error('200 pages and no end');
}

for (const limit of [1, 7, 50, 100]) {
  test(`the receipts of a ledger with gaps are each shown once, newest first, and the pages come to an end (${limit} a page)`, async () => {
    const { deps, kept, reset } = ledgerOf(WITH_GAPS, (sequence) => sequence % 3 === 0);
    const route = auditRoutes(deps).find(({ path }) => path === '/receipts');
    assert.ok(route);
    const seen = await pages(async (before) => (reset(), (await route.run({ scope: {}, input: new Input(SHAPE, { limit, ...(before === undefined ? {} : { before }) }) } as never)) as never));
    assert.deepEqual(seen, kept.filter(({ kind }) => kind === 'receipt').map(({ sequence }) => sequence).reverse());
  });

  test(`a page of a ledger with gaps holds nothing above the number it was asked to end before, and the pages show every record once (${limit} a page)`, async () => {
    const { deps, kept, reset } = ledgerOf(WITH_GAPS, () => false);
    const seen = await pages(async (before) => {
      reset();
      const got = (await ledgerPage(deps, {} as never, new Input(SHAPE, { limit, ...(before === undefined ? {} : { before }) }))) as { items: Kept[]; before?: number };
      for (const { sequence } of got.items) assert.ok(before === undefined || sequence < before, `${sequence} on a page that ends before ${before}`);
      return got;
    });
    assert.deepEqual(seen, kept.map(({ sequence }) => sequence).reverse());
  });
}

test('a ledger without a gap is paged as before', async () => {
  const { deps } = ledgerOf(range(1, 120), (sequence) => sequence % 10 === 0);
  const first = (await ledgerPage(deps, {} as never, new Input(SHAPE, { limit: 50 }))) as { items: Kept[]; before?: number };
  assert.deepEqual([first.items[0]?.sequence, first.items.at(-1)?.sequence, first.items.length, first.before], [120, 71, 50, 71]);
});
