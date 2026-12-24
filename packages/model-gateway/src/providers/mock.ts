/** The offline model: answers inside the process, the same answer for the same call. */
import type { JsonObject, JsonSchema, JsonValue } from '@ameen/kernel';
import { listOf, objectOf, utf8Length } from '../common.js';
import type { Backend } from './backend.js';
import type { ProviderReply, RoutedCall } from './types.js';

/** Lets a test or a demonstration decide the answer. `undefined` gives the built-in one. */
export type MockScript = (call: RoutedCall) => ProviderReply | undefined;

const VECTOR_LENGTH = 32;
const MAX_DEPTH = 16;

/** A small value that fits a schema of the supported subset. */
export function sampleOf(schema: JsonSchema, depth = 0): JsonValue {
  const node = objectOf(schema);
  if ('const' in node) return node['const'] as JsonValue;
  const [first] = listOf(node['enum']);
  if (first !== undefined) return first as JsonValue;
  const [branch] = listOf(node['anyOf']);
  if (branch !== undefined && depth < MAX_DEPTH) return sampleOf(branch as JsonSchema, depth + 1);
  const type = Array.isArray(node['type']) ? node['type'][0] : node['type'];
  if (type === 'string') return 'mock'.padEnd(Number(node['minLength'] ?? 0), '.').slice(0, Number(node['maxLength'] ?? 1024));
  if (type === 'integer' || type === 'number') return Number(node['minimum'] ?? 0);
  if (type === 'boolean') return false;
  if (type === 'null') return null;
  if (type === 'array') return Array.from({ length: Number(node['minItems'] ?? 0) }, () => sampleOf(objectOf(node['items']) as JsonSchema, depth + 1));
  const required = listOf(node['required']) as readonly string[];
  const properties = objectOf(node['properties']);
  return depth > MAX_DEPTH ? {} : Object.fromEntries(required.map((name) => [name, sampleOf(objectOf(properties[name]) as JsonSchema, depth + 1)]));
}

function builtIn(call: RoutedCall): ProviderReply {
  const choice = call.toolChoice;
  const tool = choice === 'required' ? call.tools[0] : typeof choice === 'object' ? call.tools.find((candidate) => candidate.name === choice.name) : undefined;
  if (tool) return { text: '', toolCalls: [{ name: tool.name, arguments: sampleOf(tool.parameters) as JsonObject }], finish: 'tool_calls' };
  if (call.output) return { text: JSON.stringify(sampleOf(call.output.schema)), toolCalls: [], finish: 'stop' };
  const last = call.messages.findLast((message) => message.role === 'user');
  return { text: `Mock answer to: ${String(last?.content ?? '').slice(0, 400)}`, toolCalls: [], finish: 'stop' };
}

/** One token per four bytes, as a rough and repeatable count. */
const tokens = (text: string): number => Math.ceil(utf8Length(text) / 4);

/** Texts that share words get vectors that lie close together. Enough for tests; it knows nothing of meaning. */
function vectorOf(text: string): number[] {
  const vector = new Array<number>(VECTOR_LENGTH).fill(0);
  for (const word of text.toLowerCase().split(/\s+/)) {
    let hash = 7;
    for (let index = 0; index < word.length; index += 1) hash = (hash * 31 + word.charCodeAt(index)) % 1_000_003;
    vector[hash % VECTOR_LENGTH] = (vector[hash % VECTOR_LENGTH] as number) + 1;
  }
  return vector;
}

export function createMockBackend(script?: MockScript): Backend {
  return {
    async *chat(call, streaming, context) {
      context.inspect({ system: call.system ?? '', messages: call.messages as unknown as JsonValue, tools: call.tools as unknown as JsonValue });
      const reply = script?.(call) ?? builtIn(call);
      const usage = reply.usage ?? { inputTokens: tokens((call.system ?? '') + JSON.stringify(call.messages)), outputTokens: tokens(reply.text + JSON.stringify(reply.toolCalls)) };
      if (streaming) for (const word of reply.text.match(/\s*\S+|\s+$/g) ?? []) yield word;
      return { ...reply, usage };
    },
    async embed(_model, texts, context) {
      context.inspect({ texts });
      return { vectors: texts.map(vectorOf), usage: { inputTokens: texts.reduce((sum, text) => sum + tokens(text), 0), outputTokens: 0 } };
    },
  };
}
