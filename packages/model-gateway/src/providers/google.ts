/** The generate-content format. */
import type { JsonArray, JsonObject, ModelMessage } from '@ameen/kernel';
import { badOutput, listOf, objectOf, textOf, type Plain } from '../common.js';
import { parsed } from './openai.js';
import type { EmbeddingReply, HttpCall, ProviderMapping, ProviderReply, ProviderToolCall, RoutedCall, StreamReader } from './types.js';
import { reported, type ReportedUsage } from './usage.js';

export interface GoogleOptions {
  readonly auth: 'x-goog-api-key' | 'bearer';
}

const MAX_TOOL_CALLS = 64;

function partsOf(message: ModelMessage): JsonArray {
  // The result is wrapped, because this format wants an object; the wrapper also marks it as data.
  if (message.role === 'tool') return [{ functionResponse: { name: message.name, response: { result: message.content } } }];
  const text = message.content === '' ? [] : [{ text: message.content }];
  if (message.role === 'user') return text;
  return [...text, ...(message.toolCalls ?? []).map((call) => ({ functionCall: { name: call.name, args: call.arguments } }))];
}

export function googleContents(messages: readonly ModelMessage[]): JsonObject[] {
  const turns: { role: string; parts: JsonArray }[] = [];
  for (const message of messages) {
    const role = message.role === 'assistant' ? 'model' : 'user';
    const parts = partsOf(message);
    const last = turns.at(-1);
    if (last?.role === role) last.parts = [...last.parts, ...parts];
    else if (parts.length > 0) turns.push({ role, parts });
  }
  return turns;
}

function toolFields(call: RoutedCall): JsonObject {
  if (call.tools.length === 0) return {};
  const choice = call.toolChoice ?? 'auto';
  const config = typeof choice === 'object' ? { mode: 'ANY', allowedFunctionNames: [choice.name] } : { mode: { auto: 'AUTO', none: 'NONE', required: 'ANY' }[choice] };
  return {
    tools: [{ functionDeclarations: call.tools.map((tool) => ({ name: tool.name, description: tool.description, parametersJsonSchema: tool.parameters })) }],
    toolConfig: { functionCallingConfig: config },
  };
}

function chatCall(call: RoutedCall, streaming: boolean): HttpCall {
  const generationConfig: JsonObject = {
    maxOutputTokens: call.maxOutputTokens,
    ...(call.temperature === undefined ? {} : { temperature: call.temperature }),
    ...(call.stop?.length ? { stopSequences: call.stop } : {}),
    ...(call.output ? { responseMimeType: 'application/json', ...(call.schemaMode === 'strict' ? { responseJsonSchema: call.output.schema } : {}) } : {}),
  };
  const body: JsonObject = {
    contents: googleContents(call.messages),
    ...(call.system === undefined ? {} : { systemInstruction: { parts: [{ text: call.system }] } }),
    ...toolFields(call),
    generationConfig,
  };
  return { path: `/models/${encodeURIComponent(call.model)}:${streaming ? 'streamGenerateContent?alt=sse' : 'generateContent'}`, body };
}

/** Tokens spent on thinking are counted apart by the provider and are output like any other. */
function usageOf(value: unknown): ReportedUsage {
  const usage = objectOf(value);
  // A count of zero is left out by this format, so an answer without any output has none.
  return reported([usage['promptTokenCount']], [usage['candidatesTokenCount'] ?? (usage['promptTokenCount'] === undefined ? undefined : 0), usage['thoughtsTokenCount']], usage['cachedContentTokenCount']);
}

const FILTERED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'LANGUAGE']);

function finishOf(value: unknown): ProviderReply['finish'] {
  if (value === 'STOP') return 'stop';
  if (value === 'MAX_TOKENS') return 'length';
  if (FILTERED.has(textOf(value))) return 'filtered';
  throw badOutput('unknown finish reason');
}

/** Collects the parts of an answer, whether it came whole or in pieces. */
class Collected {
  text = '';
  finish: ProviderReply['finish'] | undefined;
  usage: ReportedUsage = {};
  readonly calls: ProviderToolCall[] = [];

  add(body: Plain): string {
    if (body['error'] !== undefined) throw badOutput('error inside the answer');
    if (body['usageMetadata']) this.usage = usageOf(body['usageMetadata']);
    if (objectOf(body['promptFeedback'])['blockReason']) this.finish = 'filtered';
    const candidate = objectOf(listOf(body['candidates'])[0]);
    let added = '';
    for (const part of listOf(objectOf(candidate['content'])['parts']).map(objectOf)) {
      // Parts marked as thoughts are the model's own notes, not its answer.
      if (part['thought'] !== true) added += textOf(part['text']);
      const call = objectOf(part['functionCall']);
      if (typeof call['name'] === 'string') this.calls.push({ name: call['name'], arguments: call['args'] ?? {} });
      if (this.calls.length > MAX_TOOL_CALLS) throw badOutput('too many tool calls');
    }
    if (candidate['finishReason']) this.finish = finishOf(candidate['finishReason']);
    this.text += added;
    return added;
  }

  reply(): ProviderReply {
    if (!this.finish) throw badOutput('the answer ended early');
    // Something was written and none of it counted: the report is of no use.
    const uncounted = this.usage.usage?.outputTokens === 0 && (this.text !== '' || this.calls.length > 0);
    return { text: this.text, toolCalls: this.calls, finish: this.finish, ...(uncounted ? { usageMalformed: true as const } : this.usage) };
  }
}

class GoogleStream implements StreamReader {
  /** This format has no closing event: the answer is over when the connection is. */
  readonly done = false;
  readonly #collected = new Collected();

  event(_name: string, data: string): string {
    return this.#collected.add(objectOf(parsed(data)));
  }

  finish(): ProviderReply {
    return this.#collected.reply();
  }
}

function readEmbeddings(body: unknown): EmbeddingReply {
  return { vectors: listOf(objectOf(body)['embeddings']).map((item) => listOf(objectOf(item)['values']) as readonly number[]) };
}

export function googleMapping(options: GoogleOptions): ProviderMapping {
  return {
    credentialHeader: (secret) => (options.auth === 'bearer' ? ['authorization', `Bearer ${secret}`] : ['x-goog-api-key', secret]),
    chat: chatCall,
    readChat(body) {
      const collected = new Collected();
      collected.add(objectOf(body));
      return collected.reply();
    },
    streamReader: () => new GoogleStream(),
    embeddings: (model, texts) => ({
      path: `/models/${encodeURIComponent(model)}:batchEmbedContents`,
      body: { requests: texts.map((text) => ({ model: `models/${model}`, content: { parts: [{ text }] } })) },
    }),
    readEmbeddings,
  };
}
