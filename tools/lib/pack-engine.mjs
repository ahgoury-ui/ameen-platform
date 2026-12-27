/** A pack in an engine of its own, in memory, ready for the evaluation runner: its documents are in use and nothing else has happened. */
import { candidatesIn } from '@ameen/evals';
import { offlineGatewayConfig } from '@ameen/model-gateway';
import { createExaminationWorld } from '@ameen/server';
import { chooseOffline } from './arabic-stub.mjs';

/**
 * What stands in for a model: the keyword stub for classification, and nothing for anything else
 * (the built-in offline answers). @type {import('@ameen/model-gateway').MockScript}
 */
export const keywordStub = (call) => {
  if (!call.output) return undefined;
  const text = String(call.messages.findLast((message) => message.role === 'user')?.content ?? '');
  return { text: JSON.stringify({ choice: chooseOffline(text, candidatesIn(call.system ?? '')) }), toolCalls: [], finish: 'stop' };
};

/**
 * The engine a deployment examines its models in, with the offline model in the place of the route.
 * @param {import('@ameen/packs').LoadedPack} pack
 * @param {import('@ameen/model-gateway').MockScript} [mock]
 */
export const createPackEngine = (pack, mock = keywordStub) => createExaminationWorld(pack, { config: offlineGatewayConfig(), mock });
