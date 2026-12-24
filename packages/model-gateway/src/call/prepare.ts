/**
 * Turns a request into the call that leaves the gateway, and an answer back into the platform's
 * terms. The two directions belong together: whatever is replaced on the way out (personal data,
 * tool names, call ids) is put back by the same object on the way in.
 */
import type { JsonObject, JsonValue, ModelFinishReason, ModelMessage, ModelRequest, ModelToolCall, ModelToolDef } from '@ameen/kernel';
import { badOutput, capped, utf8Length, type Breather } from '../common.js';
import { Anonymiser, knownValues, type Origin } from '../privacy/anonymise.js';
import { FieldRules } from '../privacy/fields.js';
import { PLACEHOLDER_NOTE, type Room } from '../privacy/placeholders.js';
import type { ProviderCall, ProviderReply } from '../providers/types.js';
import { fitsSchema } from '../schema.js';

/** Some families refuse a name that begins with a digit or a hyphen, so none is sent to any. */
const TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
/** For one answer, streamed or not, of any family. */
const MAX_TOOL_CALLS = 64;
const MAX_DEPTH = 64;

/** Names every provider accepts, for names such as `orders.cancel` that they do not. The same for the same list of tools. */
class ToolNames {
  readonly #out = new Map<string, string>();
  readonly #back = new Map<string, string>();

  /** `clean` gives a name without personal data. */
  constructor(names: Iterable<string>, clean: (name: string) => string) {
    const all = [...new Set(names)].map((name) => [name, clean(name)] as const);
    const fits = ([name, cleaned]: readonly [string, string]): boolean => name === cleaned && TOOL_NAME.test(name);
    for (const [name] of all.filter(fits)) this.#pair(name, name);
    for (const [name, cleaned] of all.filter((one) => !fits(one))) this.#pair(name, this.#free(cleaned.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^(?![A-Za-z_])/, 't_').slice(0, 58)));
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

/** What an anonymising tenant adds to the built-in rules. */
export interface Privacy {
  readonly personalFields: readonly string[];
}

export class PreparedCall {
  /** Set by `prepare`, which is the only way to get an instance. */
  call!: ProviderCall;
  /** Present when the tenant requires anonymisation. */
  readonly anonymiser: Anonymiser | undefined;
  readonly #request: ModelRequest;
  readonly #breather: Breather;
  readonly #rules = new Map<string, FieldRules>();
  readonly #privacy: Privacy | undefined;
  #names!: ToolNames;

  private constructor(request: ModelRequest, privacy: Privacy | undefined, breather: Breather) {
    this.#request = request;
    this.#privacy = privacy;
    this.#breather = breather;
    this.anonymiser = privacy ? new Anonymiser(knownValues(request.personalValues ?? [])) : undefined;
  }

  /** `privacy` is absent for a tenant that said it needs no anonymisation. */
  static async prepare(request: ModelRequest, privacy: Privacy | undefined, breather: Breather): Promise<PreparedCall> {
    const prepared = new PreparedCall(request, privacy, breather);
    await prepared.#collect();
    const history = request.messages.flatMap((message) => (message.role === 'tool' ? [message.name] : message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => call.name) : []));
    prepared.#names = new ToolNames([...(request.tools ?? []).map((tool) => tool.name), ...history], (name) => prepared.anonymiser?.name(name) ?? name);
    prepared.call = await prepared.#build();
    return prepared;
  }

  /** Which fields are personal in what a tool takes and returns. */
  #rulesOf(tool: string): FieldRules {
    const known = this.#rules.get(tool);
    if (known) return known;
    const rules = new FieldRules(this.#privacy?.personalFields, this.#request.tools?.find((one) => one.name === tool));
    this.#rules.set(tool, rules);
    return rules;
  }

  /** Personal values are gathered from the whole call first, so that a name in a result is also found in a message before it. */
  async #collect(): Promise<void> {
    if (!this.anonymiser) return;
    for (const message of this.#request.messages) {
      const parts = message.role === 'tool' ? [{ name: message.name, value: message.content }] : message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => ({ name: call.name, value: call.arguments })) : [];
      for (const { name, value } of parts) {
        await this.#paced(this.anonymiser.collect(value, this.#rulesOf(name)));
      }
    }
  }

  /** Runs work that stops from time to time, and gives way between its parts. */
  async #paced<T>(steps: Generator<number, T>): Promise<T> {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      await this.#breather.after(step.value);
    }
  }

  async #text(value: string, origin: Origin = 'content'): Promise<string> {
    if (!this.anonymiser) return value;
    const text = this.anonymiser.text(value, origin);
    await this.#breather.after(value.length);
    return text;
  }

  async #json<T extends JsonValue>(value: T, tool: string): Promise<T> {
    if (!this.anonymiser) return value;
    return (await this.#paced(this.anonymiser.json(value, this.#rulesOf(tool)))) as T;
  }

  async #schema(value: JsonObject): Promise<JsonObject> {
    if (!this.anonymiser) return value;
    const cleaned = this.anonymiser.schema(value);
    await this.#breather.after(JSON.stringify(cleaned).length);
    return cleaned as JsonObject;
  }

  async #build(): Promise<ProviderCall> {
    const request = this.#request;
    const system = request.system === undefined ? undefined : await this.#text(request.system, 'instructions');
    const messages = await this.#messages();
    const tools: ModelToolDef[] = [];
    for (const tool of request.tools ?? []) tools.push({ name: this.#names.sent(tool.name), description: await this.#text(tool.description, 'instructions'), parameters: await this.#schema(tool.parameters as JsonObject) });
    const output = request.output && { name: this.anonymiser?.name(request.output.name) ?? request.output.name, schema: await this.#schema(request.output.schema as JsonObject) };
    const stop: string[] = [];
    for (const text of request.stop ?? []) stop.push(await this.#text(text, 'instructions'));
    const notes = [system, this.anonymiser && this.anonymiser.placeholders.size > 0 ? PLACEHOLDER_NOTE : undefined].filter((note) => note !== undefined);
    const choice = request.toolChoice;
    return {
      ...(notes.length > 0 ? { system: notes.join('\n\n') } : {}),
      messages,
      tools,
      ...(choice === undefined || tools.length === 0 ? {} : { toolChoice: typeof choice === 'object' ? { name: this.#names.sent(choice.name) } : choice }),
      ...(output ? { output } : {}),
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(stop.length > 0 ? { stop } : {}),
    };
  }

  async #messages(): Promise<ModelMessage[]> {
    // Ids are only there to pair a result with its call. Numbered, they fit every provider and say nothing.
    const ids = new Map<string, string>();
    const idOf = (id: string): string => {
      if (!ids.has(id)) ids.set(id, `call_${ids.size + 1}`);
      return ids.get(id) as string;
    };
    const messages: ModelMessage[] = [];
    for (const message of this.#request.messages) {
      if (message.role === 'tool') messages.push({ role: 'tool', toolCallId: idOf(message.toolCallId), name: this.#names.sent(message.name), content: await this.#json(message.content, message.name) });
      else if (message.role === 'user') messages.push({ role: 'user', content: await this.#text(message.content) });
      else {
        const calls: ModelToolCall[] = [];
        for (const call of message.toolCalls ?? []) calls.push({ id: idOf(call.id), name: this.#names.sent(call.name), arguments: await this.#json(call.arguments, call.name) });
        messages.push({ role: 'assistant', content: await this.#text(message.content), ...(calls.length > 0 ? { toolCalls: calls } : {}) });
      }
    }
    return messages;
  }

  #toolCalls(reply: ProviderReply, room: Room, newId: () => string): ModelToolCall[] {
    if (reply.toolCalls.length > MAX_TOOL_CALLS) throw badOutput('too many tool calls');
    const offered = new Set((this.#request.tools ?? []).map((tool) => tool.name));
    return reply.toolCalls.map((call) => {
      const name = this.#names.original(call.name);
      if (name === undefined || !offered.has(name)) throw badOutput('a tool that was not offered');
      const value = typeof call.arguments === 'string' ? jsonOf(call.arguments.trim() === '' ? '{}' : call.arguments) : call.arguments === undefined ? {} : shallow(call.arguments as JsonValue);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw badOutput('tool arguments that are not an object');
      return { id: newId(), name, arguments: (this.anonymiser?.placeholders.restoreJson(value, room) ?? value) as JsonObject };
    });
  }

  #structured(text: string, room: Room): JsonValue {
    const value = jsonOf(unfenced(text));
    const restored = this.anonymiser?.placeholders.restoreJson(value, room) ?? value;
    if (!fitsSchema((this.#request.output as NonNullable<ModelRequest['output']>).schema, restored)) throw badOutput('the answer does not fit the schema');
    return restored;
  }

  /** The answer with the real values in it. Throws when the model's output cannot be used. `delivered`: text the caller already has. */
  finish(reply: ProviderReply, maxBytes: number, newId: () => string): FinishedAnswer {
    if (reply.finish === 'filtered') return { content: '', toolCalls: [], finishReason: 'filtered' };
    const [content, cut] = this.anonymiser?.placeholders.restoreText(reply.text, maxBytes) ?? capped(reply.text, maxBytes);
    const room: Room = { left: maxBytes };
    // An answer that was cut off may hold half a tool call, so none of its calls counts.
    if (reply.finish === 'length' || (cut && !this.#request.output)) return { content, toolCalls: [], finishReason: 'length' };
    const toolCalls = this.#toolCalls(reply, room, newId);
    const choice = this.#request.toolChoice;
    if (choice === 'none' && toolCalls.length > 0) throw badOutput('a tool call where none was allowed');
    if (toolCalls.length === 0 && (choice === 'required' || typeof choice === 'object')) throw badOutput('no tool call where one was required');
    if (toolCalls.length > 0) return { content, toolCalls, finishReason: 'tool_calls' };
    if (!this.#request.output) return { content, toolCalls: [], finishReason: 'stop' };
    const structured = this.#structured(reply.text, room);
    const written = JSON.stringify(structured);
    if (utf8Length(written) > maxBytes) throw badOutput('the answer is too large');
    return { content: written, toolCalls: [], structured, finishReason: 'stop' };
  }
}

function jsonOf(text: string): JsonValue {
  let value: JsonValue;
  try {
    value = JSON.parse(text) as JsonValue;
  } catch {
    throw badOutput('the answer is not JSON');
  }
  return shallow(value);
}

/** The value, when it is not nested deeper than anything a caller could want. */
function shallow(value: JsonValue): JsonValue {
  let level: readonly unknown[] = [value];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > MAX_DEPTH) throw badOutput('the answer is nested too deeply');
    level = level.flatMap((item) => (typeof item === 'object' && item !== null ? Object.values(item) : []));
  }
  return value;
}

/** Without the code fence some models put around JSON. */
function unfenced(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```') || !trimmed.endsWith('```')) return trimmed;
  return trimmed.slice(trimmed.indexOf('\n') + 1, -3);
}
