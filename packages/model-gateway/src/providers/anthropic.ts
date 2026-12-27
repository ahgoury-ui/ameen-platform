/** The messages format. */
import type { JsonArray, JsonObject, ModelMessage } from '@ameen/kernel';
import { badOutput, countOf, listOf, objectOf, textOf, type Plain } from '../common.js';
import { parsed } from './openai.js';
import type { HttpCall, ProviderMapping, ProviderReply, RoutedCall, StreamReader } from './types.js';
import { reported, type ReportedUsage } from './usage.js';

export interface AnthropicOptions {
  /** `x-api-key`, or a bearer token for gateways in front of the service. */
  readonly auth: 'x-api-key' | 'bearer';
  readonly apiVersion: string;
}

const MAX_BLOCKS = 256;

function contentOf(message: ModelMessage): JsonArray {
  if (message.role === 'tool') return [{ type: 'tool_result', tool_use_id: message.toolCallId, content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) }];
  const text = message.content === '' ? [] : [{ type: 'text', text: message.content }];
  if (message.role === 'user') return text;
  return [...text, ...(message.toolCalls ?? []).map((call) => ({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments }))];
}

/** Results of tools called together belong in one user message, so neighbours of one role are joined. */
export function anthropicMessages(messages: readonly ModelMessage[]): JsonObject[] {
  const turns: { role: string; content: JsonArray }[] = [];
  for (const message of messages) {
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const content = contentOf(message);
    const last = turns.at(-1);
    if (last?.role === role) last.content = [...last.content, ...content];
    else if (content.length > 0) turns.push({ role, content });
  }
  return turns;
}

function toolFields(call: RoutedCall): JsonObject {
  if (call.tools.length === 0) return {};
  const choice = call.toolChoice;
  const mapped = choice === undefined ? undefined : typeof choice === 'object' ? { type: 'tool', name: choice.name } : { type: choice === 'required' ? 'any' : choice };
  return { tools: call.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })), ...(mapped ? { tool_choice: mapped } : {}) };
}

function outputConfig({ output, schemaMode, effort }: RoutedCall): JsonObject {
  const config: JsonObject = { ...(effort === undefined ? {} : { effort }), ...(output && schemaMode === 'strict' ? { format: { type: 'json_schema', schema: output.schema } } : {}) };
  return Object.keys(config).length === 0 ? {} : { output_config: config };
}

function chatCall(options: AnthropicOptions, call: RoutedCall, streaming: boolean): HttpCall {
  const body: JsonObject = {
    model: call.model,
    max_tokens: call.maxOutputTokens,
    ...(call.system === undefined ? {} : { system: call.system }),
    messages: anthropicMessages(call.messages),
    ...(call.temperature === undefined ? {} : { temperature: call.temperature }),
    ...(call.stop?.length ? { stop_sequences: call.stop } : {}),
    ...toolFields(call),
    ...outputConfig(call),
    ...(streaming ? { stream: true } : {}),
  };
  return { path: '/v1/messages', headers: { 'anthropic-version': options.apiVersion }, body };
}

/** What was read is the sum of three counts: new, written to the provider's cache, and read from it. */
function usageOf(usage: Plain): ReportedUsage {
  const cached = usage['cache_read_input_tokens'];
  return reported([usage['input_tokens'], cached, usage['cache_creation_input_tokens']], [usage['output_tokens']], cached);
}

const FINISH: Readonly<Record<string, ProviderReply['finish']>> = {
  end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', model_context_window_exceeded: 'length', tool_use: 'tool_calls', refusal: 'filtered',
};

/** Anything else, such as a paused turn or a schema that could not be met, is not an answer that can be used. */
function finishOf(value: unknown): ProviderReply['finish'] {
  const finish = Object.hasOwn(FINISH, textOf(value)) ? FINISH[textOf(value)] : undefined;
  if (!finish) throw badOutput(value === 'schema_enforcement_failed' ? 'the schema was not met' : 'unknown finish reason');
  return finish;
}

function readChat(body: unknown): ProviderReply {
  const message = objectOf(body);
  const blocks = listOf(message['content']).map(objectOf);
  return {
    text: blocks.filter((block) => block['type'] === 'text').map((block) => textOf(block['text'])).join(''),
    toolCalls: blocks.filter((block) => block['type'] === 'tool_use').map((block) => ({ name: textOf(block['name']), arguments: block['input'] })),
    finish: finishOf(message['stop_reason']),
    ...usageOf(objectOf(message['usage'])),
  };
}

class AnthropicStream implements StreamReader {
  done = false;
  #text = '';
  #stop: unknown;
  #usage: Plain = {};
  readonly #calls = new Map<number, { name: string; input: unknown; json: string[] }>();

  event(_name: string, data: string): string {
    const event = objectOf(parsed(data));
    const index = countOf(event['index']) ?? 0;
    switch (event['type']) {
      case 'error':
        throw badOutput('error inside the stream');
      case 'message_start':
        this.#usage = objectOf(objectOf(event['message'])['usage']);
        return '';
      case 'content_block_start':
        return this.#start(index, objectOf(event['content_block']));
      case 'content_block_delta':
        return this.#delta(index, objectOf(event['delta']));
      case 'message_delta':
        this.#stop = objectOf(event['delta'])['stop_reason'] ?? this.#stop;
        // The counts here are totals so far, and may leave out those that were given at the start.
        this.#usage = { ...this.#usage, ...objectOf(event['usage']) };
        return '';
      case 'message_stop':
        this.done = true;
        return '';
      default:
        return '';
    }
  }

  #start(index: number, block: Plain): string {
    if (index >= MAX_BLOCKS) throw badOutput('too many content blocks');
    if (block['type'] === 'tool_use') this.#calls.set(index, { name: textOf(block['name']), input: block['input'], json: [] });
    return block['type'] === 'text' ? this.#add(textOf(block['text'])) : '';
  }

  #delta(index: number, delta: Plain): string {
    if (delta['type'] === 'input_json_delta') this.#calls.get(index)?.json.push(textOf(delta['partial_json']));
    return delta['type'] === 'text_delta' ? this.#add(textOf(delta['text'])) : '';
  }

  #add(text: string): string {
    this.#text += text;
    return text;
  }

  finish(): ProviderReply {
    if (!this.done) throw badOutput('the stream ended early');
    const calls = [...this.#calls.entries()].sort(([a], [b]) => a - b).map(([, { name, input, json }]) => ({ name, arguments: json.join('') === '' ? input : json.join('') }));
    return { text: this.#text, toolCalls: calls, finish: finishOf(this.#stop), ...usageOf(this.#usage) };
  }
}

export function anthropicMapping(options: AnthropicOptions): ProviderMapping {
  return {
    credentialHeader: (secret) => (options.auth === 'bearer' ? ['authorization', `Bearer ${secret}`] : ['x-api-key', secret]),
    chat: (call, streaming) => chatCall(options, call, streaming),
    readChat,
    streamReader: () => new AnthropicStream(),
  };
}
