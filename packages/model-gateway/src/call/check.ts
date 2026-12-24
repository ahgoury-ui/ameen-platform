/** The shape and size of a request, before anything is done with it. */
import { ErrorCodes, MODEL_TASK_CLASSES, canonicalJson, type EmbeddingRequest, type JsonValue, type ModelMessage, type ModelRequest } from '@ameen/kernel';
import { fail, invalid, utf8Length } from '../common.js';
import { fold } from '../privacy/fold.js';
import { UNSPACED } from '../privacy/known.js';
import { assertSupportedSchema } from '../schema.js';

const MAX_MESSAGES = 1000;
const MAX_TOOLS = 128;
const MAX_STOPS = 8;
const MAX_TEXTS = 256;
const MAX_NAME = 256;

function checkText(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.isWellFormed()) throw invalid(`${label} must be well-formed text`);
}

function checkMessage(message: ModelMessage): void {
  if (message.role === 'tool') {
    checkText(message.toolCallId, 'a tool call id');
    checkText(message.name, 'a tool name');
    canonicalJson(message.content);
    return;
  }
  if (message.role !== 'user' && message.role !== 'assistant') throw invalid('a message has an unknown role');
  checkText(message.content, 'a message');
  if (message.role === 'assistant') {
    for (const call of message.toolCalls ?? []) {
      checkText(call.id, 'a tool call id');
      checkText(call.name, 'a tool name');
      canonicalJson(call.arguments);
    }
  }
}

function checkTools(request: ModelRequest): void {
  const names = (request.tools ?? []).map((tool) => tool.name);
  if (names.length > MAX_TOOLS || new Set(names).size !== names.length) throw invalid(`tools must be up to ${MAX_TOOLS} with different names`);
  for (const tool of request.tools ?? []) {
    checkText(tool.name, 'a tool name');
    checkText(tool.description, 'a tool description');
    if (tool.name === '' || tool.name.length > MAX_NAME) throw invalid('a tool name is empty or too long');
    canonicalJson(tool.parameters);
    for (const field of [...(tool.personalFields ?? []), ...(tool.plainFields ?? [])]) checkText(field, 'the name of a field');
  }
  const choice = request.toolChoice;
  if (choice === undefined || choice === 'auto' || choice === 'none') return;
  if (names.length === 0 || (typeof choice === 'object' ? !names.includes(choice.name) : choice !== 'required')) throw invalid('the tool choice names a tool that is not offered');
}

const isPositive = (value: number | undefined): boolean => value === undefined || (Number.isSafeInteger(value) && value > 0);

function checkKnown(values: readonly string[] | undefined): void {
  for (const value of values ?? []) {
    checkText(value, 'a personal value');
    // `us` or `of` would be replaced all over the call; left out silently, the caller would think it is protected.
    const { length } = [...fold(value).text.trim()];
    if (length === 1 || (length === 2 && !UNSPACED.test(value))) throw fail(ErrorCodes.VALIDATION_FAILED, 'personal_value_too_short');
  }
}

/** `validation_failed` for anything that could not be sent as it is meant. */
export function checkRequest(request: ModelRequest, maxBytes: number): void {
  if (!(MODEL_TASK_CLASSES as readonly string[]).includes(request.task)) throw invalid('unknown task class');
  if (!Array.isArray(request.messages) || request.messages.length === 0 || request.messages.length > MAX_MESSAGES) throw invalid(`a call has 1 to ${MAX_MESSAGES} messages`);
  if (request.system !== undefined) checkText(request.system, 'the system text');
  request.messages.forEach(checkMessage);
  checkTools(request);
  if (request.output) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(request.output.name)) throw invalid('the name of the output schema must be letters, digits, _ or -');
    assertSupportedSchema(request.output.schema);
  }
  if (!isPositive(request.maxOutputTokens) || !isPositive(request.timeoutMs)) throw invalid('limits must be whole numbers above zero');
  if (request.temperature !== undefined && !(request.temperature >= 0 && request.temperature <= 2)) throw invalid('the temperature must be from 0 to 2');
  if ((request.stop?.length ?? 0) > MAX_STOPS) throw invalid(`at most ${MAX_STOPS} stop texts`);
  request.stop?.forEach((stop) => checkText(stop, 'a stop text'));
  checkKnown(request.personalValues);
  const content = { system: request.system, messages: request.messages, tools: request.tools, output: request.output, stop: request.stop } as unknown as JsonValue;
  if (utf8Length(canonicalJson(content)) > maxBytes) throw invalid('the request is too large');
}

export function checkEmbedding(request: EmbeddingRequest, maxBytes: number): void {
  if (!Array.isArray(request.texts) || request.texts.length === 0 || request.texts.length > MAX_TEXTS) throw invalid(`an embedding call has 1 to ${MAX_TEXTS} texts`);
  let size = 0;
  for (const text of request.texts) {
    checkText(text, 'a text');
    size += utf8Length(text);
  }
  if (size > maxBytes) throw invalid('the request is too large');
  if (!isPositive(request.timeoutMs)) throw invalid('limits must be whole numbers above zero');
  checkKnown(request.personalValues);
}
