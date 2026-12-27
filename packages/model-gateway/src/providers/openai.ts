/** The chat-completions format: hosted services, on-prem servers and Azure deployments that speak it. */
import type { JsonObject, JsonSchema, JsonValue, ModelMessage } from '@ameen/kernel';
import { badOutput, countOf, listOf, objectOf, textOf } from '../common.js';
import type { EmbeddingReply, HttpCall, MaxTokensField, ProviderMapping, ProviderReply, RoutedCall, StreamReader } from './types.js';
import { reported, type ReportedUsage } from './usage.js';

export interface OpenAiOptions {
  /** Header the credential goes in: `Authorization: Bearer`, or `api-key` as Azure expects. */
  readonly auth: 'bearer' | 'api-key';
  /** Newer servers take `max_completion_tokens`, most others only `max_tokens`. */
  readonly maxTokensField: MaxTokensField;
  /** Ask for token counts at the end of a stream. Some servers refuse the field. */
  readonly streamUsage: boolean;
  /** Azure: the deployment is in the path and the version in the query, and the body names no model. */
  readonly azureApiVersion?: string;
}

const MAX_TOOL_CALLS = 64;

/** Tool results go in the role made for them, never into a user or system text. */
export function openAiMessage(message: ModelMessage): JsonObject {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) };
  }
  if (message.role === 'user' || !message.toolCalls?.length) return { role: message.role, content: message.content };
  const calls = message.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }));
  return { role: 'assistant', content: message.content === '' ? null : message.content, tool_calls: calls };
}

/** Whether a schema meets the conditions strict mode sets: every object closed, every property required. */
export function isStrictSchema(schema: JsonValue): boolean {
  if (Array.isArray(schema)) return schema.every(isStrictSchema);
  if (typeof schema !== 'object' || schema === null) return true;
  const node = objectOf(schema);
  if (node['properties'] !== undefined || node['type'] === 'object') {
    const required = listOf(node['required']);
    if (node['additionalProperties'] !== false || !Object.keys(objectOf(node['properties'])).every((name) => required.includes(name))) return false;
  }
  return Object.values(schema).every(isStrictSchema);
}

function toolFields(call: RoutedCall): JsonObject {
  if (call.tools.length === 0) return {};
  const choice = call.toolChoice;
  return {
    tools: call.tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
    ...(choice === undefined ? {} : { tool_choice: typeof choice === 'string' ? choice : { type: 'function', function: { name: choice.name } } }),
  };
}

function outputFields(call: RoutedCall): JsonObject {
  if (!call.output) return {};
  if (call.schemaMode === 'json') return { response_format: { type: 'json_object' } };
  const schema: JsonSchema = call.output.schema;
  return { response_format: { type: 'json_schema', json_schema: { name: call.output.name, schema, ...(isStrictSchema(schema) ? { strict: true } : {}) } } };
}

/** Some services take the word by itself, others in an object with what else they let a caller say about thinking. */
function effortFields({ effort, effortField }: RoutedCall): JsonObject {
  if (effort === undefined) return {};
  return effortField === 'reasoning.effort' ? { reasoning: { effort } } : { reasoning_effort: effort };
}

function chatCall(options: OpenAiOptions, call: RoutedCall, streaming: boolean): HttpCall {
  const messages = [...(call.system === undefined ? [] : [{ role: 'system', content: call.system }]), ...call.messages.map(openAiMessage)];
  const body: JsonObject = {
    ...(options.azureApiVersion === undefined ? { model: call.model } : {}),
    messages,
    [call.maxTokensField ?? options.maxTokensField]: call.maxOutputTokens,
    ...effortFields(call),
    ...(call.temperature === undefined ? {} : { temperature: call.temperature }),
    ...(call.stop?.length ? { stop: call.stop } : {}),
    ...toolFields(call),
    ...outputFields(call),
    ...(streaming ? { stream: true, ...(options.streamUsage ? { stream_options: { include_usage: true } } : {}) } : {}),
  };
  return { path: pathOf(options, call.model, 'chat/completions'), body };
}

function pathOf(options: OpenAiOptions, model: string, operation: string): string {
  if (options.azureApiVersion === undefined) return `/${operation}`;
  return `/openai/deployments/${encodeURIComponent(model)}/${operation}?api-version=${encodeURIComponent(options.azureApiVersion)}`;
}

/** An embedding has no output to count. */
function usageOf(value: unknown, embedding = false): ReportedUsage {
  const usage = objectOf(value);
  return reported([usage['prompt_tokens']], embedding ? [] : [usage['completion_tokens']], objectOf(usage['prompt_tokens_details'])['cached_tokens']);
}

const FINISH: Readonly<Record<string, ProviderReply['finish']>> = { stop: 'stop', length: 'length', tool_calls: 'tool_calls', function_call: 'tool_calls', content_filter: 'filtered' };

function finishOf(value: unknown): ProviderReply['finish'] {
  const finish = Object.hasOwn(FINISH, textOf(value)) ? FINISH[textOf(value)] : undefined;
  if (!finish) throw badOutput('unknown finish reason');
  return finish;
}

function readChat(body: unknown): ProviderReply {
  const choice = objectOf(listOf(objectOf(body)['choices'])[0]);
  const message = objectOf(choice['message']);
  const refused = textOf(message['refusal']) !== '';
  return {
    text: textOf(message['content']),
    toolCalls: listOf(message['tool_calls']).map((call) => {
      const fn = objectOf(objectOf(call)['function']);
      return { name: textOf(fn['name']), arguments: fn['arguments'] };
    }),
    finish: refused ? 'filtered' : finishOf(choice['finish_reason']),
    ...usageOf(objectOf(body)['usage']),
  };
}

class OpenAiStream implements StreamReader {
  done = false;
  #text = '';
  #finish: ProviderReply['finish'] | undefined;
  #refused = false;
  #usage: ReportedUsage = {};
  readonly #calls = new Map<number, { name: string; arguments: string[] }>();

  event(_name: string, data: string): string {
    if (data.trim() === '[DONE]') {
      this.done = true;
      return '';
    }
    const chunk = objectOf(parsed(data));
    if (chunk['error'] !== undefined && chunk['error'] !== null) throw badOutput('error inside the stream');
    if (chunk['usage']) this.#usage = usageOf(chunk['usage']);
    const choice = objectOf(listOf(chunk['choices'])[0]);
    const delta = objectOf(choice['delta']);
    for (const part of listOf(delta['tool_calls'])) this.#addCall(objectOf(part));
    if (textOf(delta['refusal']) !== '') this.#refused = true;
    if (choice['finish_reason']) this.#finish = finishOf(choice['finish_reason']);
    const text = textOf(delta['content']);
    this.#text += text;
    return text;
  }

  #addCall(part: Readonly<Record<string, unknown>>): void {
    const index = countOf(part['index']) ?? 0;
    if (index >= MAX_TOOL_CALLS) throw badOutput('too many tool calls');
    const call = this.#calls.get(index) ?? { name: '', arguments: [] };
    const fn = objectOf(part['function']);
    if (call.name === '') call.name = textOf(fn['name']);
    call.arguments.push(textOf(fn['arguments']));
    this.#calls.set(index, call);
  }

  finish(): ProviderReply {
    if (!this.#finish) throw badOutput('the stream ended early');
    const calls = [...this.#calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => ({ name: call.name, arguments: call.arguments.join('') }));
    return { text: this.#text, toolCalls: calls, finish: this.#refused ? 'filtered' : this.#finish, ...this.#usage };
  }
}

/** JSON text of a stream event. */
export function parsed(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    throw badOutput('an event is not JSON');
  }
}

/** The vectors in the order of the texts, whatever order the answer lists them in. */
function readEmbeddings(body: unknown): EmbeddingReply {
  const items = listOf(objectOf(body)['data']).map(objectOf);
  const vectors: (readonly number[])[] = [];
  items.forEach((item, position) => {
    vectors[countOf(item['index']) ?? position] = listOf(item['embedding']) as readonly number[];
  });
  return { vectors, ...usageOf(objectOf(body)['usage'], true) };
}

export function openAiMapping(options: OpenAiOptions): ProviderMapping {
  return {
    credentialHeader: (secret) => (options.auth === 'bearer' ? ['authorization', `Bearer ${secret}`] : ['api-key', secret]),
    chat: (call, streaming) => chatCall(options, call, streaming),
    readChat,
    streamReader: () => new OpenAiStream(),
    embeddings: (model, texts) => ({ path: pathOf(options, model, 'embeddings'), body: { ...(options.azureApiVersion === undefined ? { model } : {}), input: texts } }),
    readEmbeddings,
    isFiltered: (body) => {
      const error = objectOf(objectOf(body)['error']);
      return error['code'] === 'content_filter' || objectOf(error['innererror'])['code'] === 'ResponsibleAIPolicyViolation';
    },
  };
}
