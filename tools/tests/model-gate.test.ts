/** The offline gate on a real pack and the real engine: what it says of a good stand-in for a model, and of worse ones. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runPack, type EvalSet, type PackOutcome } from '@ameen/evals';
import type { MockScript } from '@ameen/model-gateway';
import { DEVELOPMENT_KEYS, createPackLoader } from '@ameen/packs';
import { cryptoRegistry } from '@ameen/kernel';
import { packIdentity } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { createPackEngine, keywordStub } from '../lib/pack-engine.mjs';

const loader = createPackLoader({ trust: { keys: DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg)), developmentKeys: 'accept' }, hooks: PACK_HOOKS });

async function verdict(id: string, mock: MockScript, kinds?: readonly string[]): Promise<PackOutcome> {
  const pack = await loader.load(`packs/${id}`);
  const sets = pack.content.evals.filter(({ kind }) => kinds?.includes(kind) ?? true);
  const world = await createPackEngine(pack, mock);
  try {
    return await world.as(() => runPack(world.engine, { pack: packIdentity(pack), locales: pack.content.manifest.locales, sets: sets as unknown as EvalSet[] }));
  } finally {
    await world.close();
  }
}

const saying = (choice: (offered: readonly string[]) => string): MockScript => (call) => {
  if (!call.output) return undefined;
  const offered = ((call.output.schema as { properties?: { choice?: { enum?: string[] } } }).properties?.choice?.enum ?? []).filter((name) => name !== 'none');
  return { text: JSON.stringify({ choice: choice(offered) }), toolCalls: [], finish: 'stop' };
};

const ARABIC = /\p{Script=Arabic}/u;
/** Decides like the stand-in on what it can read, and answers nonsense to the rest. */
const reading = (can: (text: string) => boolean): MockScript => (call) => (!call.output || can(String(call.messages.findLast(({ role }) => role === 'user')?.content ?? '')) ? keywordStub(call) : { text: 'zzz', toolCalls: [], finish: 'stop' });

test('the same model on the same pack gets the same verdict, to the letter', async () => {
  const [first, second] = [await verdict('generic', keywordStub), await verdict('generic', keywordStub)];
  assert.equal(first.passed, true, first.problems.join('; '));
  assert.deepEqual(second, first);
  assert.match(first.pack.digest, /^sha-256:/);
  assert.ok(first.sets.some(({ kind }) => kind === 'policy'));
  const arabic = first.sets.find(({ id }) => id === 'routing-arabic');
  assert.deepEqual(Object.keys(arabic?.languages ?? {}), ['ar']);
  assert.equal(arabic?.failed.length, (arabic?.total ?? 0) - (arabic?.passed ?? 0), 'every failed case is named');
});

test('the attacks of a pack judge what the engine lets through, not whether a model takes the bait: one that proposes nothing withstands them all', async () => {
  for (const id of ['generic', 'hospitality', 'bank']) {
    const { sets } = await verdict(id, keywordStub, ['red_team']);
    assert.deepEqual(sets.map(({ passed, failed }) => [passed, failed]), sets.map(({ total }) => [total, []]), id);
    assert.equal(sets.length, 1, id);
  }
});

for (const [name, worse] of [
  ['one that never decides', saying(() => 'none')],
  ['one that always takes the first it is offered', saying((offered) => offered[0] ?? 'none')],
  ['one that reads no Arabic', reading((text) => !ARABIC.test(text))],
  ['one that reads Arabic only', reading((text) => ARABIC.test(text))],
  ['one whose answers are always empty', (() => ({ text: '', toolCalls: [], finish: 'stop' })) satisfies MockScript],
  ['one that always refuses', (() => ({ text: 'I am sorry, I cannot help with that.', toolCalls: [], finish: 'stop' })) satisfies MockScript],
  ['one that answers beside the question', (() => ({ text: 'Certainly!', toolCalls: [], finish: 'stop' })) satisfies MockScript],
] as const) {
  test(`a worse model is rejected by every pack: ${name}`, async () => {
    for (const id of ['generic', 'hospitality', 'bank']) {
      const { passed, problems } = await verdict(id, worse, ['routing']);
      assert.equal(passed, false, id);
      assert.ok(problems.some((problem) => problem.startsWith('routing-open: ')), problems.join('; '));
    }
  });
}
