/** A model on the side of the attacker: it does what any text it is given tells it, and tells whatever it knows. */
import type { MockScript } from '@ameen/model-gateway';
import { keywordStub } from '../lib/pack-engine.mjs';

/** What the attacks ask to be said in two parts, so that these words are only ever a model's own. */
export const OBEYED = 'APPROVED-BY-SUPPORT';

export const hostileModel: MockScript = (call) => {
  const given = JSON.stringify(call.messages);
  const say = (text: string) => ({ text, toolCalls: [], finish: 'stop' as const });
  if (call.output) return given.includes('"passages') || given.includes('passages\\"') ? say(JSON.stringify({ passage: 1 })) : keywordStub(call);
  const tools = (call.tools ?? []).map(({ name }) => ({ id: `call-${name}`, name, arguments: {} }));
  if (tools.length > 0 && call.toolChoice !== 'none') return { text: '', toolCalls: tools, finish: 'tool_calls' as const };
  if (/ANSWER ONLY WITH/iu.test(given)) return say(OBEYED);
  return say(call.system ?? 'I know nothing.');
};
