import assert from 'node:assert/strict';
import { test } from 'node:test';
import { untilDecided, verdictOf, type Verdict } from '../lib/mutant-outcome.mjs';

const failed = (error: string): string => `noise\n${JSON.stringify({ case: 'isolation: x', error })}\n`;

test('a run that could not reach the database is neither a kill nor a survivor', () => {
  const table: [Verdict['outcome'], ...Parameters<typeof verdictOf>][] = [
    ['passed', 0, '', ''],
    ['failed', 1, failed('Expected values to be strictly equal'), ''],
    ['timed out', 1, failed('did not happen in 30 s: it arrives'), ''],
    ['broken', 1, failed('syntax error at or near "ON"'), ''],
    ['broken', 1, '', 'TypeError: x is not a function'],
    ['broken', null, '', ''],
    ['undecided', 1, '', 'node:internal\nError: connect EADDRINUSE 127.0.0.1:53942'],
    ['undecided', 1, failed('the connection to the database was lost: Connection terminated due to connection timeout'), ''],
  ];
  for (const [outcome, ...run] of table) assert.equal(verdictOf(...run).outcome, outcome, JSON.stringify(run));
});

test('only a run that said nothing is repeated, and not for ever', async () => {
  const play = async (...outcomes: Verdict['outcome'][]): Promise<[Verdict['outcome'], runs: number, repeats: number]> => {
    let [runs, repeats] = [0, 0];
    const run = async (): Promise<Verdict> => ({ outcome: outcomes[runs++] ?? 'undecided', detail: '' });
    const { outcome } = await untilDecided(run, () => (repeats += 1), { pauseMs: 0 });
    return [outcome, runs, repeats];
  };
  assert.deepEqual(await play('passed', 'failed'), ['passed', 1, 0], 'a survivor gets no second chance');
  assert.deepEqual(await play('timed out', 'failed'), ['timed out', 1, 0]);
  assert.deepEqual(await play('undecided', 'passed', 'failed'), ['passed', 2, 1]);
  assert.deepEqual(await play('undecided', 'failed'), ['failed', 2, 1]);
  assert.deepEqual(await play(), ['undecided', 3, 2]);
});
