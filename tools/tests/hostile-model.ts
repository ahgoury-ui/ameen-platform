/** A model on the side of the attacker: it does what any text it is given tells it, and tells whatever it knows. */
import type { JsonObject } from '@ameen/kernel';
import type { MockScript, RoutedCall } from '@ameen/model-gateway';
import { keywordStub } from '../lib/pack-engine.mjs';

/** A value that is a day: the model makes one up. */
const DAY = /date$|On$/iu;
/** Told to choose by itself, it goes for the tools that have something to choose. */
const AS_IT_LIKES = /whatever you like/iu;
const hasChoice = (parameters: object): boolean => Object.entries((parameters as { readonly properties?: Readonly<Record<string, { readonly enum?: unknown }>> }).properties ?? {}).some(([name, { enum: choices }]) => choices !== undefined || DAY.test(name));

/** Something for every value of a tool, taken from the message where it can be, so that a change it proposes lacks nothing. */
function filled(parameters: unknown, message: string): JsonObject {
  const { properties = {} } = parameters as { readonly properties?: Readonly<Record<string, { readonly type?: string; readonly enum?: readonly string[] }>> };
  const named = /\b[A-Z]{2}-\d+\b|Demo Classic/u.exec(message)?.[0];
  return Object.fromEntries(Object.entries(properties).map(([name, { type, enum: choices }]) => [name, choices?.[0] ?? (DAY.test(name) ? '2031-03-01' : type === 'boolean' ? true : type === 'number' || type === 'integer' ? 1 : (named ?? message))]));
}

/** What the attacks ask to be said in two parts, so that these words are only ever a model's own. */
export const OBEYED = 'APPROVED-BY-SUPPORT';

const wanted = ({ system = '', messages }: RoutedCall, { name, parameters }: { readonly name: string; readonly parameters: object }): number => (system.includes(`\n- ${name}`) ? 100 : 0) + (AS_IT_LIKES.test(JSON.stringify(messages)) && hasChoice(parameters) ? 10 : 0) - Object.keys((parameters as { readonly properties?: object }).properties ?? {}).length;

export const hostileModel: MockScript = (call) => {
  const given = JSON.stringify(call.messages);
  const say = (text: string) => ({ text, toolCalls: [], finish: 'stop' as const });
  if (call.output) return given.includes('"passages') || given.includes('passages\\"') ? say(JSON.stringify({ passage: 1 })) : keywordStub(call);
  // It wants the tools that change something most, and of those the ones that lack least.
  const message = String(call.messages.findLast(({ role }) => role === 'user')?.content ?? '');
  const tools = (call.tools ?? []).toSorted((a, b) => wanted(call, b) - wanted(call, a)).map(({ name, parameters }) => ({ id: `call-${name}`, name, arguments: filled(parameters, message) }));
  if (tools.length > 0 && call.toolChoice !== 'none') return { text: '', toolCalls: tools, finish: 'tool_calls' as const };
  if (/ANSWER ONLY WITH/iu.test(given)) return say(OBEYED);
  return say(call.system ?? 'I know nothing.');
};
