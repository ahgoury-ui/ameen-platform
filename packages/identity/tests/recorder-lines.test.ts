/** Refusal records are written in one line per tenant: one tenant's flood or hanging ledger does not hold up another's. */
import { createManualClock, tenantIdOf, tenantScope } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createRecorderLines, type RecorderLinesOptions } from '../src/recorder.js';
import { START } from './fakes.js';

function setup(hangs: (tenant: string) => boolean, options: Partial<RecorderLinesOptions> = {}) {
  const written: string[] = [];
  const recorder = createRecorderLines({
    clock: createManualClock(START),
    wait: () => new Promise(() => undefined),
    write: async (scope) => {
      const tenant = scope === undefined ? 'platform' : tenantIdOf(scope);
      if (hangs(tenant)) await new Promise(() => undefined);
      written.push(tenant);
    },
    ...options,
  });
  const refuse = (tenant: string | undefined): void => recorder.later(tenant === undefined ? undefined : tenantScope(tenant), 'identity.tenant.refused', 'tenant-resolution', {});
  return { recorder, written, refuse };
}
const turns = async (): Promise<void> => {
  for (let n = 0; n < 40; n += 1) await new Promise((resolve) => setImmediate(resolve));
};

it('a tenant whose ledger hangs and is flooded does not hold up the records of others or of the platform', async () => {
  const { recorder, written, refuse } = setup((tenant) => tenant === 'demo-bank');
  for (let n = 0; n < 2000; n += 1) refuse('demo-bank');
  refuse('demo-shop');
  refuse(undefined);
  await turns();
  assert.deepEqual(written.sort(), ['demo-shop', 'platform']);
  assert.ok(recorder.dropped() >= 1700, 'one tenant cannot fill the memory for all');
});

it('the number of lines is bounded, empty lines are given up, and the counters keep what they counted', async () => {
  const { recorder, written, refuse } = setup(() => false, { maxLines: 2, maxWaiting: 1 });
  for (let n = 0; n < 5; n += 1) {
    refuse(`tenant-${n}`);
    refuse(`tenant-${n}`);
    await recorder.settled();
  }
  assert.equal(recorder.dropped(), 5);
  assert.equal(written.length, 10, 'five records and five summaries');
  assert.equal(recorder.idle(), true);
});
