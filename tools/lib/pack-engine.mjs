/** A pack in an engine of its own, in memory, ready for the evaluation runner: its documents are in use and nothing else has happened. */
import { ENOUGH } from '@ameen/agent-runtime';
import { candidatesIn, chooseByOverlap } from '@ameen/evals';
import { createRuntimeWorld } from './runtime-world.mjs';
import { putInUse } from './eval-documents.mjs';

/**
 * What stands in for a model: the keyword stub for classification, and nothing for anything else
 * (the built-in offline answers). @type {import('@ameen/model-gateway').MockScript}
 */
export const keywordStub = (call) => {
  if (!call.output) return undefined;
  const text = String(call.messages.findLast((message) => message.role === 'user')?.content ?? '');
  return { text: JSON.stringify({ choice: chooseByOverlap(text, candidatesIn(call.system ?? '')) }), toolCalls: [], finish: 'stop' };
};

/**
 * @param {{ packsDir: string, hooks: import('@ameen/packs').HookModules, mock?: import('@ameen/model-gateway').MockScript }} options
 * @param {string} id
 * @param {readonly import('@ameen/packs').EvalSet[]} sets
 */
export async function createPackEngine({ packsDir, hooks, mock = keywordStub }, id, sets) {
  const world = await createRuntimeWorld({ packsDir, packIds: [id], hooks, mock, withKnowledge: true });
  const scope = world.scope(id);
  for (const { documents = [] } of sets) await world.as(id, () => putInUse(world, scope, documents));
  let sessions = 0;
  /** @type {import('@ameen/evals').PackEngine} */
  const engine = {
    talk: { runner: world.runtime, traces: world.runtime, scope, customer: { id: 'cust-7', authLevel: 'step_up' }, locale: 'en', newSession: () => `eval-${(sessions += 1)}`, now: () => new Date(world.clock.now()).toISOString() },
    retrieval: { knowledge: world.knowledge, scope, locale: 'en', enough: ENOUGH },
  };
  return { world, scope, engine };
}
