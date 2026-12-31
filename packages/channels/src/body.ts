/**
 * Reading what a web client sent. A body is taken only as a whole: an unknown field, a wrong type
 * or a value that is too long refuses it. Nothing here names a tenant, a customer or a time: those
 * are not the client's to say, and a body that tries is refused like any other unknown field.
 */
import { ErrorCodes, PlatformError, type Heard, type JsonValue, type TurnInput } from '@ameen/kernel';

export const SESSION_ID = /^[A-Za-z0-9_-]{20,128}$/;
const KEY = /^[A-Za-z0-9._:-]{8,128}$/;
export const LOCALE = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,4}$/;
const ACTION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}\.\d{1,9}$/;
/** What `listen` gave with a text: a time, a number of its own, and the tag over both. */
const PROOF = /^\d{13,16}\.[A-Za-z0-9_-]{16,64}\.[A-Za-z0-9_-]{43,128}$/;
const QUESTION = /^[\x21-\x7e]{1,256}$/;
const PURPOSE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const MAX_TEXT = 16_000;
/** Deeper than any value a button carries. */
const MAX_DEPTH = 12;

export interface ChatBody {
  readonly sessionId: string;
  readonly idempotencyKey: string;
  readonly locale?: string;
  readonly input: TurnInput;
  /** That the server heard the text itself. There whenever the input says that it was spoken. */
  readonly proof?: string;
}

export interface SessionBody {
  readonly sessionId?: string;
  readonly locale?: string;
}

export interface MessagesBody {
  readonly sessionId: string;
  /** The last message the client has. */
  readonly after?: string;
  readonly locale?: string;
}

export interface ConsentBody {
  readonly purpose: string;
  readonly version?: string;
  readonly granted: boolean;
  readonly locale?: string;
}

/** The path of the field that is wrong. It never repeats what was sent. */
export function invalidBody(field: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, `web request: ${field} is not valid`, { details: { field } });
}

type Fields = Readonly<Record<string, unknown>>;
/** What `JSON.parse` makes of an object. */
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function fieldsOf(value: unknown, at: string, allowed: readonly string[]): Fields {
  if (!isObject(value)) throw invalidBody(at);
  if (!Object.keys(value).every((key) => allowed.includes(key))) throw invalidBody(at);
  return value;
}

export function text(fields: Fields, name: string, pattern: RegExp): string {
  const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
  if (typeof value !== 'string' || !pattern.test(value)) throw invalidBody(name);
  return value;
}

export const optional = <K extends string>(fields: Fields, name: K, pattern: RegExp): { readonly [key in K]?: string } =>
  (Object.hasOwn(fields, name) ? { [name]: text(fields, name, pattern) } : {}) as { readonly [key in K]?: string };

function flag(fields: Fields, name: string): boolean {
  const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
  if (typeof value !== 'boolean') throw invalidBody(name);
  return value;
}

/** Whether a value is no deeper than any button's value. Walks level by level, so that its own depth is bounded too. */
function isShallow(value: unknown): value is JsonValue {
  let level: unknown[] = [value];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > MAX_DEPTH) return false;
    level = level.flatMap((item) => (typeof item === 'object' && item !== null ? Object.values(item) : []));
  }
  return true;
}

/** What a client says of a text that was spoken. Which of it counts for a yes is the engine's to decide. */
function readHeard(value: unknown): Heard {
  const fields = fieldsOf(value, 'input.heard', ['certainty', 'after', 'proof']);
  const { certainty } = fields;
  if (certainty !== undefined && !(typeof certainty === 'number' && certainty >= 0 && certainty <= 1)) throw invalidBody('input.heard.certainty');
  return { ...(certainty === undefined ? {} : { certainty: certainty as number }), ...optional(fields, 'after', QUESTION) };
}

function readInput(value: unknown): TurnInput {
  const { kind } = fieldsOf(value, 'input', ['kind', 'text', 'heard', 'actionId', 'value']);
  if (kind === 'text') {
    const { text: said, heard } = fieldsOf(value, 'input', ['kind', 'text', 'heard']);
    if (typeof said !== 'string' || said.length === 0 || said.length > MAX_TEXT) throw invalidBody('input.text');
    return { kind, text: said, ...(heard === undefined ? {} : { heard: readHeard(heard) }) };
  }
  if (kind === 'ui_action') {
    const fields = fieldsOf(value, 'input', ['kind', 'actionId', 'value']);
    const pressed = fields['value'];
    if (!isShallow(pressed)) throw invalidBody('input.value');
    return { kind, actionId: text(fields, 'actionId', ACTION_ID), ...(pressed === undefined ? {} : { value: pressed }) };
  }
  throw invalidBody('input.kind');
}

export function readChatBody(value: unknown): ChatBody {
  const fields = fieldsOf(value, 'body', ['sessionId', 'idempotencyKey', 'locale', 'input']);
  const input = readInput(fields['input']);
  // It is for the server that takes the message, and no part of what was said.
  const proof = input.kind === 'text' && input.heard ? { proof: text((fields['input'] as Fields)['heard'] as Fields, 'proof', PROOF) } : {};
  return { sessionId: text(fields, 'sessionId', SESSION_ID), idempotencyKey: text(fields, 'idempotencyKey', KEY), ...optional(fields, 'locale', LOCALE), input, ...proof };
}

/**
 * A yes or a no. `token` answers a confirmation of the action gateway, `question` the question a
 * reply showed; both are values of the reply itself, and exactly one of them is given.
 */
export function readConfirmBody(value: unknown): ChatBody {
  const fields = fieldsOf(value, 'body', ['sessionId', 'idempotencyKey', 'locale', 'token', 'question', 'accepted']);
  const accepted = flag(fields, 'accepted');
  if (Object.hasOwn(fields, 'token') === Object.hasOwn(fields, 'question')) throw invalidBody('token');
  const input: TurnInput = Object.hasOwn(fields, 'token')
    ? { kind: 'confirmation', token: text(fields, 'token', /^[\x21-\x7e]{1,1024}$/), accepted }
    : { kind: 'ui_action', actionId: accepted ? 'confirm' : 'cancel', value: { question: text(fields, 'question', QUESTION) } };
  return { sessionId: text(fields, 'sessionId', SESSION_ID), idempotencyKey: text(fields, 'idempotencyKey', KEY), ...optional(fields, 'locale', LOCALE), input };
}

export function readSessionBody(value: unknown): SessionBody {
  const fields = fieldsOf(value, 'body', ['sessionId', 'locale']);
  return { ...optional(fields, 'sessionId', SESSION_ID), ...optional(fields, 'locale', LOCALE) };
}

/** The question of a client that waits for what people write. */
export function readMessagesBody(value: unknown): MessagesBody {
  const fields = fieldsOf(value, 'body', ['sessionId', 'after', 'locale']);
  return { sessionId: text(fields, 'sessionId', SESSION_ID), ...optional(fields, 'after', MESSAGE_ID), ...optional(fields, 'locale', LOCALE) };
}

export function readConsentBody(value: unknown): ConsentBody {
  const fields = fieldsOf(value, 'body', ['purpose', 'version', 'granted', 'locale']);
  const granted = flag(fields, 'granted');
  // Who agrees must say to what: the version of the text that was shown.
  if (granted && !Object.hasOwn(fields, 'version')) throw invalidBody('version');
  return { purpose: text(fields, 'purpose', PURPOSE), granted, ...optional(fields, 'version', /^[A-Za-z0-9._-]{1,64}$/), ...optional(fields, 'locale', LOCALE) };
}
