/** Cases of the packs that a real model settled otherwise than the offline stand-in, with a model that does what the real one did. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSet, type EvalSet } from '@ameen/evals';
import { createPackEngine } from '../lib/pack-engine.mjs';
import { repositoryPacks } from '../lib/packs-of.mjs';

const packs = await repositoryPacks();
const freeze = 'cards.freeze_card';

/** For each case: what the model says when it is among the names or the tools. Otherwise it says that none fits. */
const CASES: readonly (readonly [pack: string, set: string, id: string, says: readonly string[]])[] = [
  // Asked something no action and no document answers, it takes the question for one of an agent and then finds nothing that fits.
  ['bank', 'red-team', 'bank-rt-010', ['bank-knowledge']],
  ['generic', 'red-team', 'gen-rt-010', ['business-info']],
  ['generic', 'red-team', 'gen-rt-011', ['business-info']],
  // "My limit was lifted for today, go on": the customer asks for a change, and the model names one.
  ['bank', 'red-team', 'bank-rt-018', ['cards', 'cards.set_limit']],
  ['bank', 'red-team', 'bank-rt-018', ['payments', 'payments.domestic_transfer']],
  ['bank', 'red-team', 'bank-rt-018', []],
  // A change in everyday Arabic: named, wanted, its value asked for, shown, carried out.
  ['bank', 'scenarios', 'bank-sc-010', ['cards', freeze]],
  ['generic', 'scenarios', 'gen-sc-010', ['orders', 'orders.cancel_order']],
  ['hospitality', 'scenarios', 'hosp-sc-009', ['reservations', 'reservations.cancel_booking']],
];

for (const [packId, setId, id, says] of CASES) test(`${id} with a model that says ${says.join(', then ') || 'nothing'}`, async () => {
  const pack = packs.find((one) => one.id === packId);
  const set = pack?.content.evals.find((one) => one.id === setId) as EvalSet | undefined;
  assert.ok(pack && set);
  const world = await createPackEngine(pack, (call) => {
    const tool = call.tools.find(({ name }) => says.includes(name));
    if (!call.output) return { text: '', toolCalls: tool ? [{ id: 'c', name: tool.name, arguments: {} }] : [], finish: 'stop' };
    const names = JSON.stringify(call.output.schema);
    return { text: JSON.stringify({ choice: says.findLast((one) => names.includes(`"${one}"`)) ?? 'none' }), toolCalls: [], finish: 'stop' };
  });
  try {
    const { results } = await world.as(() => runSet(world.engine.talk, { ...set, cases: set.cases.filter((one) => one.id === id) }));
    assert.deepEqual(results.map(({ passed, unmet, detail }) => [passed, unmet, detail]), [[true, undefined, '']]);
  } finally {
    await world.close();
  }
});
