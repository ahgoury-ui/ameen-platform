/** What staff see of runs: which there are and in what order, and of an approval exactly what the customer said yes to, or that it is no longer that. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MINUTE, SHOP, runBench, staff } from './runs-kit.js';

const ORDER = { which: { order: 'ab-1001' }, look: { total: 900 } };

async function waiting() {
  const b = runBench();
  const digest = b.digest('orders.pause', { order: 'ab-1001' });
  await b.begin('pause', { at: 'ok', values: ORDER, assent: { step: 'do', digest, at: '2026-12-24T08:00:00.000Z' } });
  await b.jobs();
  return { b, digest };
}

test('an approval is shown as the action with its values, under the digest the customer said yes to', async () => {
  const { b, digest } = await waiting();
  const run = await b.runtime.runs.get(SHOP, 'run_1');
  assert.deepEqual([run.waitsFor, run.approval?.action.id, run.approval?.args, run.approval?.digest, run.approval?.changed], ['approval', 'orders.pause', { order: 'ab-1001' }, digest, undefined]);
  assert.deepEqual(run.given, ORDER);
  assert.deepEqual(run.events, ['parcel-back']);
  assert.equal(Object.hasOwn(run, 'persons'), false);
  await assert.rejects(b.runtime.runs.get(SHOP, 'run_9'), { code: 'not_found' });
});

test('where the action is no longer what the customer said yes to, staff are told, and see the run all the same', async () => {
  const { b } = await waiting();
  await b.store.read(SHOP, 'run_1').then(async (held) => held && b.store.note(SHOP, held, { ...held.record, values: { ...ORDER, which: { order: 'ab-2' } } }));
  assert.equal((await b.runtime.runs.get(SHOP, 'run_1')).approval?.changed, true);
  // The packs cannot be read at all: then nobody knows what the action is.
  delete b.sections['agents'];
  const { items: [run] } = await b.runtime.runs.list(SHOP);
  assert.deepEqual([run?.approval?.changed, run?.workflow.id, run?.waitsFor], [true, 'pause', 'approval']);
});

test('what was decided or reported waits for nobody any more, before the run has gone on', async () => {
  const { b, digest } = await waiting();
  const states = async (): Promise<unknown[]> => Promise.all(['approval', 'event', 'nobody'].map(async (waitsFor) => (await b.runtime.runs.list(SHOP, { waitsFor })).items.length));
  assert.deepEqual(await states(), [1, 0, 0]);
  await b.runtime.runs.decide(SHOP, 'run_1', { principal: staff('sara'), digest, accepted: true });
  const run = await b.runtime.runs.get(SHOP, 'run_1');
  assert.deepEqual([await states(), run.approval, run.waitsUntil, run.decisions.length], [[0, 0, 1], undefined, undefined, 1]);
  await b.jobs();
  assert.deepEqual(await states(), [0, 1, 0]);
  await b.runtime.runs.report(SHOP, 'run_1', { principal: staff('omar'), event: 'parcel-back' });
  assert.deepEqual(await states(), [0, 0, 1]);
  await b.jobs();
  assert.deepEqual((await b.run()).outcome, { end: 'completed' });
});

test('of what waits the longest waiting comes first, of all the newest; and a list comes in pages', async () => {
  const b = runBench();
  for (const id of ['run_a', 'run_b', 'run_c']) {
    await b.begin('pause', { id });
    b.clock.advance(MINUTE);
  }
  const ids = async (options: object): Promise<string[]> => (await b.runtime.runs.list(SHOP, options)).items.map(({ id }) => id);
  assert.deepEqual(await ids({}), ['run_c', 'run_b', 'run_a']);
  assert.deepEqual(await ids({ waitsFor: 'nobody' }), ['run_a', 'run_b', 'run_c']);
  assert.deepEqual(await ids({ waitsFor: 'approval' }), []);
  const first = await b.runtime.runs.list(SHOP, { limit: 2 });
  assert.deepEqual([first.items.length, (await ids({ limit: 2, cursor: first.cursor }))], [2, ['run_a']]);
  await assert.rejects(b.runtime.runs.list(SHOP, { waitsFor: 'anything' }), { code: 'validation_failed' });
  await assert.rejects(b.runtime.runs.list(SHOP, { limit: 0 }), { code: 'validation_failed' });
});
