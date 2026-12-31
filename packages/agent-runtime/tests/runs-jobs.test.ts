/** The jobs that look at runs: none is lost when a clock is set back, and none is left over while something does not answer. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PackRegistryPort } from '@ameen/kernel';
import type { RuntimeOptions } from '../src/index.js';
import { HOUR, LEASE, MINUTE, SHOP, runBench, type RunBench } from './runs-kit.js';

const RETRY = 5000;
const act = (within = '1h') => ({ id: 'a', pack: 'shop', title: { en: 'Rest' }, start: 'rest', steps: [{ id: 'rest', kind: 'wait', within, next: 'do' }, { id: 'do', kind: 'action', action: 'orders.status', arguments: { order: { value: 'ab-1001' } }, next: 'end', onFailure: 'end' }, { id: 'end', kind: 'end' }] });

interface Due {
  readonly runId: string;
  readonly at: number;
  readonly due: number;
}
/** Does the jobs as the worker does: one that fails is tried again after five seconds, as the same job. */
async function worked(b: RunBench, changes: Partial<RuntimeOptions>, ms: number): Promise<number> {
  const node = b.node(changes);
  let retried: Due[] = [];
  const until = b.clock.now() + ms;
  while (b.clock.now() < until) {
    const jobs = [...retried, ...b.storage.looks.splice(0).map((one) => ({ ...one, due: one.at }))];
    retried = [];
    for (const job of jobs) {
      if (job.due > b.clock.now()) retried.push(job);
      else await node.runs.look(SHOP, { runId: job.runId, at: job.at }).catch(() => void retried.push({ ...job, due: b.clock.now() + RETRY }));
    }
    b.clock.advance(RETRY);
  }
  b.storage.looks.push(...retried.map(({ runId, at }) => ({ runId, at })));
  return b.storage.looks.length;
}

test('while the packs or the ledger do not answer, the jobs of a run do not grow in number, and afterwards it goes on', async () => {
  const away = async (): Promise<never> => { throw new Error('nobody answers'); };
  const cases: [string, Partial<RuntimeOptions>][] = [['packs', { packs: { packs: async () => [{ id: 'shop', version: '1.0.0', verified: true }], actions: away, section: away } as unknown as PackRegistryPort }], ['ledger', { ledger: { append: away } }]];
  for (const [name, changes] of cases) {
    const b = runBench([{ ...act('1m'), steps: [{ id: 'rest', kind: 'wait', within: '1m', next: 'end' }, { id: 'end', kind: 'end' }] }]);
    await b.begin('a');
    await b.jobs();
    b.clock.advance(MINUTE);
    const early = await worked(b, changes, 3 * LEASE);
    const late = await worked(b, changes, 30 * LEASE);
    assert.equal(late <= early && late <= 3, true, `${name}: ${early}, then ${late}`);
    b.clock.advance(LEASE);
    await b.jobs();
    assert.deepEqual((await b.run()).outcome, { end: 'completed' }, name);
  }
});

test('a clock that was set back between the taking of a job and the look forgets no run', async () => {
  const b = runBench([act()]);
  await b.begin('a');
  await b.jobs();
  const back = async (says: string): Promise<void> => {
    // The worker takes the last job there is by a clock that is ahead of the one the run is looked at with.
    const last = b.storage.looks.splice(0).reduce((one, two) => (one.at > two.at ? one : two));
    b.clock.set(last.at - 1000);
    assert.equal(await b.runtime.runs.look(SHOP, last), says);
    assert.deepEqual(b.storage.looks, [last], 'the job is there again');
  };
  await back('nothing');
  b.clock.advance(1000);
  // Now somebody holds the run and stops: the job for the end of their lease is the last.
  await b.store.take(SHOP, (await b.store.read(SHOP, 'run_1')) ?? assert.fail('the run is gone'));
  await back('busy');
  b.clock.advance(2 * HOUR);
  await b.jobs();
  assert.deepEqual((await b.run()).outcome, { end: 'completed' });
});
