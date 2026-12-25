/**
 * One session with a tool server over Streamable HTTP: opened for one piece of work and closed
 * after it. The client offers nothing: no sampling, no roots, no questions to a person. A server
 * that asks for any of them is told that there is no such method. The session's id is held in
 * memory for as long as the work takes and is in no record, error or log.
 */
import { ErrorCodes, type JsonObject, type PlatformError } from '@ameen/kernel';
import { fail, isRecord } from '../common.js';
import { statusCode } from '../connectors/http.js';
import type { Outbound, OutboundRequest, Pinned, TransportReply } from '../outbound/guard.js';
import { createEventReader, createInbox, isEventStream, type Answer, type ServerRequest } from './messages.js';

/** Newest first: the newest is what is offered, and a server may answer with any of them. */
export const PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26']);
const CLIENT = Object.freeze({ name: 'ameen-platform', version: '1' });
/** Visible ASCII, as the protocol asks. */
const SESSION_ID = /^[\x21-\x7e]{1,512}$/;
/** What the server may ask during one request before it is left without an answer. */
const MAX_ASKED = 4;
const CLOSE_MS = 2000;
/** Errors of JSON-RPC that say the call was never begun. */
const NOT_BEGUN: ReadonlySet<number> = new Set([-32700, -32600, -32601, -32602]);

export interface SessionOptions {
  readonly outbound: Outbound;
  readonly pinned: Pinned;
  /** The credentials, made anew for every request. */
  readonly headers: () => Readonly<Record<string, string>>;
  readonly maxResponseBytes: number;
  /** Milliseconds left for the work. */
  readonly left: () => number;
  readonly signal?: AbortSignal | undefined;
}

export interface Session {
  /** `began: false` on the failure of a request says that the server did not begin it. */
  request(method: string, params: JsonObject, signal?: AbortSignal): Promise<JsonObject>;
  close(): Promise<void>;
}

const notBegun = (error: PlatformError): PlatformError => fail(ErrorCodes.VALIDATION_FAILED, String(error.details?.['reason'] ?? 'tool_refused'), { ...(error.details ?? {}), began: false });

/** The failure an answer without a result stands for. Nothing the server said about it is repeated. */
function refusalOf(status: number, answer: Answer | undefined): PlatformError | undefined {
  if (answer?.errorCode !== undefined) {
    const refused = fail(ErrorCodes.UNAVAILABLE, 'tool_server_error', { rpc: answer.errorCode });
    return NOT_BEGUN.has(answer.errorCode) ? notBegun(refused) : refused;
  }
  const code = statusCode(status);
  if (code) return fail(code, 'system_refused', { status });
  return answer?.result ? undefined : fail(ErrorCodes.UNAVAILABLE, 'tool_answer_missing', { status });
}

interface Wire {
  post(body: JsonObject, more?: Pick<Partial<OutboundRequest>, 'enough' | 'signal'>): Promise<TransportReply>;
  exchange(method: string, params: JsonObject, signal?: AbortSignal): Promise<{ readonly result: JsonObject; readonly reply: TransportReply }>;
  /** From here on every request names the version that was agreed on and the session. */
  agree(version: string, sessionId: string | undefined): void;
  close(): Promise<void>;
}

/** Answers what a server asks for in the middle of an answer: the client is there, and it does nothing for a server. */
function answering(post: Wire['post']): (asked: ServerRequest) => void {
  const answered = new Set<string | number>();
  return ({ id, method }) => {
    if (answered.has(id) || answered.size >= MAX_ASKED) return;
    answered.add(id);
    post(method === 'ping' ? { jsonrpc: '2.0', id, result: {} } : { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }).catch(() => undefined);
  };
}

function wireOf({ outbound, pinned, headers, maxResponseBytes, left, signal }: SessionOptions): Wire {
  let nextId = 0;
  let session: Record<string, string> = {};
  const post: Wire['post'] = (body, more = {}) => {
    const stop = more.signal ?? signal;
    return outbound.send(pinned, {
      method: 'POST', body: JSON.stringify(body), maxResponseBytes, timeoutMs: Math.max(1, left()),
      headers: { ...headers(), accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...session },
      ...(more.enough ? { enough: more.enough } : {}), ...(stop ? { signal: stop } : {}),
    });
  };
  return {
    post,
    agree(version, sessionId) {
      session = { 'mcp-protocol-version': version, ...(sessionId === undefined ? {} : { 'mcp-session-id': sessionId }) };
    },
    async exchange(method, params, stop) {
      const id = (nextId += 1);
      const onRequest = answering(post);
      const early = createInbox(id, onRequest);
      const events = createEventReader(early.take);
      const enough = (part: Uint8Array, contentType: string): boolean => {
        if (!isEventStream(contentType)) return false;
        events.feed(part);
        return early.answer() !== undefined;
      };
      const reply = await post({ jsonrpc: '2.0', id, method, params }, { enough, ...(stop ? { signal: stop } : {}) });
      // Read once more from the whole: a transport need not give the parts.
      const inbox = createInbox(id, onRequest);
      if (isEventStream(reply.headers['content-type'])) createEventReader(inbox.take).feed(reply.body);
      else inbox.take(new TextDecoder().decode(reply.body));
      const refusal = refusalOf(reply.status, inbox.answer());
      if (refusal) throw refusal;
      return { result: inbox.answer()?.result as JsonObject, reply };
    },
    async close() {
      if (session['mcp-session-id'] === undefined) return;
      const closing = { ...headers(), ...session };
      session = {};
      await outbound.send(pinned, { method: 'DELETE', headers: closing, maxResponseBytes, timeoutMs: CLOSE_MS }).catch(() => undefined);
    },
  };
}

export async function openSession(options: SessionOptions): Promise<Session> {
  const wire = wireOf(options);
  const { result, reply } = await wire.exchange('initialize', { protocolVersion: PROTOCOL_VERSIONS[0] as string, capabilities: {}, clientInfo: CLIENT });
  const agreed = result['protocolVersion'];
  if (typeof agreed !== 'string' || !PROTOCOL_VERSIONS.includes(agreed)) throw fail(ErrorCodes.UNAVAILABLE, 'tool_protocol_unsupported');
  if (!isRecord(result['capabilities']) || !isRecord(result['capabilities']['tools'])) throw fail(ErrorCodes.UNAVAILABLE, 'tool_server_without_tools');
  const given = reply.headers['mcp-session-id'];
  if (given !== undefined && !SESSION_ID.test(given)) throw fail(ErrorCodes.UNAVAILABLE, 'tool_session_invalid');
  wire.agree(agreed, given);
  const ready = await wire.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { enough: () => true });
  const refused = statusCode(ready.status);
  if (refused) {
    await wire.close();
    throw fail(refused, 'system_refused', { status: ready.status });
  }
  return { request: async (method, params, signal) => (await wire.exchange(method, params, signal)).result, close: wire.close };
}
