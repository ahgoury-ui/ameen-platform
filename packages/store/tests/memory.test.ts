import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createManualClock, tenantScope } from '@ameen/kernel';
import { eventually } from '../src/conformance/harness.js';
import { Housekeeper } from '../src/front/lifecycle.js';
import { MemoryStore } from '../src/index.js';
import { memoryKv } from '../src/memory/records.js';
import { endsAfterClose, registerConformance } from './helpers.js';

registerConformance('memory', { persistent: false, reset: async () => {}, open: async (options) => new MemoryStore(options) });

test('memory: a process that closes its store ends', () => endsAfterClose('memory'));

test('memory: expired entries are let go, by a read of the key and by the sweep', async () => {
  const clock = createManualClock(0);
  const kv = memoryKv(clock);
  const write = (tenant: string, key: string, expiresAt: number | null): Promise<unknown> => kv.write(tenantScope(tenant).tenantId, 'n', key, undefined, () => ({ value: '1', expiresAt }));
  await write('t', 'kept', null);
  await write('t', 'read', 10);
  clock.advance(10);
  assert.equal(await kv.get(tenantScope('t').tenantId, 'n', 'read'), undefined);
  assert.equal(kv.size(), 1);
  for (let n = 0; n < 50; n += 1) await write(`t${n % 5}`, `k${n}`, 20);
  await write('t1', 'later', 30);
  assert.equal(kv.sweep(100), 0);
  clock.advance(10);
  assert.deepEqual([kv.sweep(20), kv.size()], [20, 32]);
  assert.deepEqual([kv.sweep(100), kv.size()], [30, 2]);
});

test('the sweep repeats full batches at once, reports a failure and goes on, and ends when stopped', async () => {
  const errors: unknown[] = [];
  let left = Housekeeper.BATCH * 2 + 1;
  let sweeps = 0;
  const keeper = new Housekeeper(async (limit) => {
    sweeps += 1;
    if (sweeps === 1) throw new Error('down');
    const removed = Math.min(limit, left);
    left -= removed;
    return removed;
  }, 5, (error) => errors.push(error));
  keeper.start();
  await eventually(() => left === 0, 'everything is swept');
  await keeper.stop();
  const before = sweeps;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual([sweeps, errors.length], [before, 1]);
});
