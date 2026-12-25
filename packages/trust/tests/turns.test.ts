/** Two nodes that write to one ledger at the same time: the busy one makes way for the one that waits. */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { test } from 'node:test';
import { STATE_NAMESPACE } from '../src/index.js';
import { SHOP, entry, fixture, secondNode } from './helpers.js';

const aTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('a node that appends without a break does not keep another node out of the ledger', async () => {
  const f = await fixture({ pause: aTurn });
  const other = await secondNode(f, { pause: aTurn });
  // The node that waits is also the one further from the store.
  const far = new AsyncLocalStorage<true>();
  f.storage.intercept = async () => {
    for (let n = 0; far.getStore() && n < 3; n += 1) await aTurn();
  };
  await f.ledger.append(f.shop, entry(1));
  await other.ledger.append(other.shop, entry(2));
  let running = true;
  let busy = 0;
  // The busy node always knows the end of the chain; the other has to read it again after each lost append.
  const flood = (async () => {
    for (; running && busy < 2000; busy += 1) await f.ledger.append(f.shop, entry(10));
  })();
  while (busy < 5) await aTurn();
  const waited: number[] = [];
  for (let n = 0; n < 10; n += 1) {
    const before = busy;
    // In between, the busy node writes alone and knows the end of the chain again.
    while (busy < before + 5) await aTurn();
    await far.run(true, () => other.ledger.append(other.shop, entry(100 + n)));
    waited.push(busy - before);
  }
  running = false;
  f.storage.intercept = undefined;
  await flood;
  assert.ok(busy < 2000, 'the other node got all its records in while the busy one went on');
  assert.ok(Math.max(...waited) < 40, `each within a few appends of the busy node: ${waited.join(', ')}`);
  const checked = await f.ledger.verify(f.shop);
  assert.deepEqual(checked.findings, []);
  assert.equal(f.storage.partition(SHOP).kv.has(`${STATE_NAMESPACE}\u0000ledger.turn`), false, 'no announcement is left');
});

test('an announcement that nobody takes back holds nobody up for good', async () => {
  const f = await fixture();
  f.storage.partition(SHOP).kv.set(`${STATE_NAMESPACE}\u0000ledger.turn`, { value: true, version: 1 });
  for (let n = 1; n <= 20; n += 1) assert.equal((await f.ledger.append(f.shop, entry(n))).sequence, n);
});
