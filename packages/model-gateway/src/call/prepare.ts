/**
 * Turns a request into the call that leaves the gateway, and an answer back into the platform's
 * terms. The two directions belong together: whatever is replaced on the way out (personal data,
 * tool names, call ids) is put back by the same object on the way in.
 */
import type { JsonObject, JsonValue, ModelFinishReason, ModelMessage, ModelRequest, ModelToolCall, ModelToolDef } from '@ameen/kernel';
import { badOutput, utf8Length } from '../common.js';
import { Anonymiser, PLACEHOLDER_NOTE } from '../privacy/anonymise.js';
import type { ProviderCall, ProviderReply } from '../providers/types.js';
import { fitsSchema } from '../schema.js';

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** Names every provider accepts, for names such as `orders.cancel` that they do not. The same for the same list of tools. */
class ToolNames {
  readonly #out = new Map<string, string>();
  readonly #back = new Map<string, string>();

  constructor(names: Iterable<string>) {
    const all = [...new Set(names)];
    for (const name of all) if (TOOL_NAME.test(name)) this.#pair(name, name);
    for (const name of all) if (!TOOL_NAME.test(name)) this.#pair(name, this.#free(name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 58)));
  }

  #pair(name: string, sent: string): void {
    this.#out.set(name, sent);
    this.#back.set(sent, name);
  }

  #free(base: string): string {
    let candidate = base;
    for (let number = 2; this.#back.has(candidate); number += 1) candidate = `${base}_${number}`;
    return candidate;
  }

  sent(name: string): string {
    return this.#out.get(name) ?? name;
  }

  original(sent: string): string | undefined {
    return this.#back.get(sent);
  }
}

export interface FinishedAnswer {
  readonly content: string;
  readonly toolCalls: readonly ModelToolCall[];
  readonly structured?: JsonValue;
  readonly finishReason: ModelFinishReason;
}

export class PreparedCall {
  readonly call: ProviderCall;
  /** Present when the tenant requires anonymisation. */
  readonly anonymiser: Anonymiser | undefined;
  readonly #request: ModelRequest;
  readonly #names: ToolNames;

  constructor(request: ModelRequest, anonymise: boolean) {
    this.#request = request;
    this.anonymiser = anonymise ? new Anonymiser() : undefined;
    const history = request.messages.flatMap((message) => (message.role === 'tool' ? [message.name] : message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => call.name) : []));
    this.#names = new ToolNames([...(request.tools ?? []).map((tool) => tool.name), ...history]);
    this.#collect();
    this.call = this.#build();
  }

  /** Personal values are gathered from the whole call first, so that a name in a result is also found in a message before it. */
  #collect(): void {
    const { anonymiser } = this;
    if (!anonymiser) return;
    for (const value of this.#request.personalValues ?? []) anonymiser.know(value);
    for (const message of this.#request.messages) {
      if (message.role === 'tool') anonymiser.collect(message.content);
      if (message.role === 'assistant') for (const call of message.toolCalls ?? []) anonymiser.collect(call.arguments);
    }
  }

  #build(): ProviderCall {
    const request = this.#request;
    const text = (value: string): string => this.anonymiser?.text(value) ?? value;
    const system = request.system === undefined ? undefined : text(request.system);
    const messages = this.#messages();
    const tools = (request.tools ?? []).map((tool): ModelToolDef => ({ name: this.#names.sent(tool.name), description: text(tool.description), parameters: (this.anonymiser?.schema(tool.parameters) ?? tool.parameters) as JsonObject }));
    const output = request.output && { name: request.output.name, schema: (this.anonymiser?.schema(request.output.schema) ?? request.output.schema) as JsonObject };
    const stop = request.stop?.map(text);
    const notes = [system, this.anonymiser && this.anonymiser.size > 0 ? PLACEHOLDER_NOTE : undefined].filter((note) => note !== undefined);
    const choice = request.toolChoice;
    return {
      ...(notes.length > 0 ? { system: notes.join('\n\n') } : {}),
      messages,
      tools,
      ...(choice === undefined || tools.length === 0 ? {} : { toolChoice: typeof choice === 'object' ? { name: this.#names.sent(choice.name) } : choice }),
      ...(output ? { output } : {}),
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(stop?.length ? { stop } : {}),
    };
  }

  #messages(): ModelMessage[] {
    // Ids are only there to pair a result with its call. Numbered, they fit every provider and say nothing.
    const ids = new Map<string, string>();
    const idOf = (id: string): string => {
      if (!ids.has(id)) ids.set(id, `call_${ids.size + 1}`);
      return ids.get(id) as string;
    };
    const json = <T extends JsonValue>(value: T): T => (this.anonymiser?.json(value) ?? value) as T;
    const text = (value: string): string => this.anonymiser?.text(value) ?? value;
    return this.#request.messages.map((message): ModelMessage => {
      if (message.role === 'tool') return { role: 'tool', toolCallId: idOf(message.toolCallId), name: this.#names.sent(message.name), content: json(message.content) };
      if (message.role === 'user') return { role: 'user', content: text(message.content) };
      const calls = (message.toolCalls ?? []).map((call) => ({ id: idOf(call.id), name: this.#names.sent(call.name), arguments: json(call.arguments) }));
      return { role: 'assistant', content: text(message.content), ...(calls.length > 0 ? { toolCalls: calls } : {}) };
    });
  }

  #toolCalls(reply: ProviderReply, newId: () => string): ModelToolCall[] {
    const offered = new Set((this.#request.tools ?? []).map((tool) => tool.name));
    return reply.toolCalls.map((call) => {
      const name = this.#names.original(call.name);
      if (name === undefined || !offered.has(name)) throw badOutput('a tool that was not offered');
      const value = typeof call.arguments === 'string' ? jsonOf(call.arguments.trim() === '' ? '{}' : call.arguments) : (call.arguments ?? {});
      if (typeof value !== 'object' || Array.isArray(value)) throw badOutput('tool arguments that are not an object');
      return { id: newId(), name, arguments: (this.anonymiser?.restoreJson(value as JsonValue) ?? value) as JsonObject };
    });
  }

  #structured(text: string): JsonValue {
    const value = jsonOf(unfenced(text));
    const restored = this.anonymiser?.restoreJson(value) ?? value;
    if (!fitsSchema((this.#request.output as NonNullable<ModelRequest['output']>).schema, restored)) throw badOutput('the answer does not fit the schema');
    return restored;
  }

  /** The answer with the real values in it. Throws when the model's output cannot be used. `delivered`: text the caller already has. */
  finish(reply: ProviderReply, maxBytes: number, newId: () => string): FinishedAnswer {
    if (reply.finish === 'filtered') return { content: '', toolCalls: [], finishReason: 'filtered' };
    const [content, cut] = capped(this.anonymiser?.restoreText(reply.text) ?? reply.text, maxBytes);
    // An answer that was cut off may hold half a tool call, so none of its calls counts.
    if (reply.finish === 'length' || (cut && !this.#request.output)) return { content, toolCalls: [], finishReason: 'length' };
    const toolCalls = this.#toolCalls(reply, newId);
    const choice = this.#request.toolChoice;
    if (choice === 'none' && toolCalls.length > 0) throw badOutput('a tool call where none was allowed');
    if (toolCalls.length === 0 && (choice === 'required' || typeof choice === 'object')) throw badOutput('no tool call where one was required');
    if (toolCalls.length > 0) return { content, toolCalls, finishReason: 'tool_calls' };
    if (!this.#request.output) return { content, toolCalls: [], finishReason: 'stop' };
    const structured = this.#structured(reply.text);
    const written = JSON.stringify(structured);
    if (utf8Length(written) > maxBytes) throw badOutput('the answer is too large');
    return { content: written, toolCalls: [], structured, finishReason: 'stop' };
  }
}

function jsonOf(text: string): JsonValue {
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    throw badOutput('the answer is not JSON');
  }
}

/** Without the code fence some models put around JSON. */
function unfenced(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```') || !trimmed.endsWith('```')) return trimmed;
  return trimmed.slice(trimmed.indexOf('\n') + 1, -3);
}

/** At most `maxBytes` of UTF-8, without cutting a character in two. */
export function capped(text: string, maxBytes: number): readonly [text: string, cut: boolean] {
  if (utf8Length(text) <= maxBytes) return [text, false];
  let end = maxBytes;
  const bytes = Buffer.from(text, 'utf8');
  while (end > 0 && ((bytes[end] as number) & 0xc0) === 0x80) end -= 1;
  return [bytes.subarray(0, end).toString('utf8'), true];
}
