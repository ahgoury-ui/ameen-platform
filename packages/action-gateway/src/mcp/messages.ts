/**
 * The messages of a tool server: JSON-RPC 2.0, as one JSON body or as a stream of server-sent
 * events. Read only as far as the answer to the one request that was made. Everything a server
 * says beside it (notifications, progress, log lines) is dropped unread.
 */
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { isRecord } from '../common.js';
import { readJson } from '../json-text.js';

/** What a server may ask of a client in the middle of an answer. */
export interface ServerRequest {
  readonly id: string | number;
  readonly method: string;
}

export interface Answer {
  readonly result?: JsonObject;
  readonly errorCode?: number;
}

/** Messages in one body or stream that are looked at. */
const MAX_MESSAGES = 1000;

/** Takes messages one by one, keeps the answer to `id`, and passes on what the server asks for. */
export function createInbox(id: number, onRequest: (request: ServerRequest) => void) {
  let answer: Answer | undefined;
  let seen = 0;
  const one = (message: JsonValue): void => {
    seen += 1;
    if (seen > MAX_MESSAGES || answer || !isRecord(message) || message['jsonrpc'] !== '2.0') return;
    const { method, result, error } = message;
    const from = message['id'];
    if (typeof method === 'string') {
      if (typeof from === 'number' || typeof from === 'string') onRequest({ id: from, method });
      return;
    }
    if (from !== id) return;
    if (isRecord(error)) answer = { errorCode: typeof error['code'] === 'number' ? error['code'] : 0 };
    else if (isRecord(result)) answer = { result: result as JsonObject };
  };
  return {
    /** One text: a message, or a list of them as older servers send. */
    take(text: string): void {
      const value = readJson(text);
      if (Array.isArray(value)) (value as readonly JsonValue[]).slice(0, MAX_MESSAGES).forEach(one);
      else if (value !== undefined) one(value);
    },
    answer: (): Answer | undefined => answer,
  };
}
export type Inbox = ReturnType<typeof createInbox>;

/** Parts of a stream that are looked at, and characters of one line of it. An answer that needs more is none. */
const MAX_STREAM_PARTS = 20_000;
const MAX_LINE = 2 * 1024 * 1024;

/** Reads server-sent events as they come. Of an event only its data counts. Each part is looked at once, however many a server makes of its answer. */
export function createEventReader(take: (data: string) => void) {
  const decoder = new TextDecoder();
  let begun: string[] = [];
  let length = 0;
  let parts = 0;
  let data: string[] = [];
  const line = (text: string): void => {
    if (text === '') {
      if (data.length > 0) take(data.join('\n'));
      data = [];
    } else if (text.startsWith('data:')) data.push(text.slice(text.startsWith('data: ') ? 6 : 5));
  };
  const isOver = (): boolean => parts > MAX_STREAM_PARTS || length > MAX_LINE;
  return {
    feed(part: Uint8Array): void {
      parts += 1;
      if (isOver()) return;
      const lines = decoder.decode(part, { stream: true }).split('\n');
      const rest = lines.pop() ?? '';
      for (const [index, end] of lines.entries()) {
        const text = index === 0 ? [...begun, end].join('') : end;
        line(text.endsWith('\r') ? text.slice(0, -1) : text);
      }
      if (lines.length > 0) [begun, length] = [[], 0];
      if (rest === '') return;
      begun.push(rest);
      length += rest.length;
    },
    /** Too much for one answer: nothing more of it is read. */
    isOver,
  };
}

export const isEventStream = (contentType: string | undefined): boolean => /^text\/event-stream\b/i.test(contentType ?? '');
