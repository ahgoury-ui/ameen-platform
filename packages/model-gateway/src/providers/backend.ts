/**
 * A provider as the gateway calls it. Over HTTP this is one of the mappings plus the outbound
 * guard; the mock answers inside the process. Every outbound body is inspected here, after it was
 * built and right before it is sent, whatever produced it.
 */
import { ErrorCodes, SecretValue, type JsonObject } from '@ameen/kernel';
import { fail } from '../common.js';
import type { Outbound, OutboundReply } from '../outbound/guard.js';
import { sseEvents } from '../outbound/sse.js';
import type { EmbeddingReply, HttpCall, ProviderMapping, ProviderReply, RoutedCall } from './types.js';

/** What surrounds one attempt. */
export interface AttemptContext {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  /** The longest silence inside a stream. */
  readonly idleMs: number;
  readonly maxResponseBytes: number;
  /** Throws when a body holds something that must not leave. */
  inspect(body: JsonObject): void;
}

export interface Backend {
  /** Yields text as it arrives when `streaming`, nothing otherwise, and returns the whole answer. */
  chat(call: RoutedCall, streaming: boolean, context: AttemptContext): AsyncGenerator<string, ProviderReply, undefined>;
  embed?(model: string, texts: readonly string[], context: AttemptContext): Promise<EmbeddingReply>;
}

export interface Credential {
  resolve(): Promise<SecretValue>;
  /** The provider refused the value: it may have been rotated, so the next `resolve` must not use a kept one. */
  forget(): void;
}

export interface HttpBackendOptions {
  readonly endpoint: string;
  readonly mapping: ProviderMapping;
  readonly outbound: Outbound;
  /** Absent for a server that takes requests without a credential. */
  readonly credential?: Credential;
}

const MAX_ERROR_BYTES = 65_536;
const MAX_RETRY_AFTER_SECONDS = 86_400;

/** Whole seconds only; a date or anything else is read as "not said". */
export function retryAfterMs(value: string | undefined): number | undefined {
  return value !== undefined && /^\d{1,6}$/.test(value) ? Math.min(Number(value), MAX_RETRY_AFTER_SECONDS) * 1000 : undefined;
}

/**
 * An error status as one of the platform's codes. `transient`: another attempt on the same route
 * may succeed. The text of the answer is never used: it can repeat the prompt or the key.
 */
function statusFailure(status: number, retryAfter: string | undefined): Error {
  const wait = retryAfterMs(retryAfter);
  const details: JsonObject = { status, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
  if (status === 401 || status === 403) return fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_refused', details);
  if (status === 429) return fail(ErrorCodes.RATE_LIMITED, 'provider_rate_limited', { ...details, transient: true });
  if (status === 408 || status === 504) return fail(ErrorCodes.TIMEOUT, 'provider_timeout', { ...details, charged: true });
  if (status >= 500) return fail(ErrorCodes.UNAVAILABLE, 'provider_unavailable', { ...details, transient: true });
  return fail(ErrorCodes.VALIDATION_FAILED, 'provider_refused_request', details);
}

const FILTERED: ProviderReply = Object.freeze({ text: '', toolCalls: [], finish: 'filtered', usage: { inputTokens: 0, outputTokens: 0 } });

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw fail(ErrorCodes.UNAVAILABLE, 'model_output_invalid', { problem: 'the answer is not JSON', transient: true });
  }
}

/** Sends one call. The result is the open answer, or `filtered` when the provider declined the content. */
async function open(options: HttpBackendOptions, call: HttpCall, context: AttemptContext): Promise<OutboundReply | 'filtered'> {
  const { mapping, credential, outbound } = options;
  context.inspect(call.body);
  const body = JSON.stringify(call.body);
  for (let turn = 0; ; turn += 1) {
    const secret = await credential?.resolve();
    const named = secret && mapping.credentialHeader(secret.reveal());
    const reply = await outbound.send({
      url: `${options.endpoint}${call.path}`,
      method: 'POST',
      headers: { 'content-type': 'application/json', ...call.headers },
      ...(named ? { credentials: { [named[0]]: new SecretValue(named[1]) } } : {}),
      body,
      timeoutMs: context.timeoutMs,
      idleMs: context.idleMs,
      maxResponseBytes: context.maxResponseBytes,
      signal: context.signal,
    });
    if (reply.status < 300) return reply;
    if ((reply.status === 401 || reply.status === 403) && credential) {
      credential.forget();
      if (turn === 0) {
        reply.close();
        continue;
      }
    }
    if (reply.status === 400 && mapping.isFiltered && (await filtered(mapping, reply))) return 'filtered';
    reply.close();
    throw statusFailure(reply.status, reply.header('retry-after'));
  }
}

/** Looks into an error answer for the one thing that matters there. What cannot be read is not a filter. */
async function filtered(mapping: ProviderMapping, reply: OutboundReply): Promise<boolean> {
  try {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of reply.chunks()) {
      size += part.byteLength;
      if (size > MAX_ERROR_BYTES) return false;
      parts.push(part);
    }
    return mapping.isFiltered?.(JSON.parse(Buffer.concat(parts).toString('utf8'))) === true;
  } catch {
    return false;
  }
}

export function createHttpBackend(options: HttpBackendOptions): Backend {
  const { mapping } = options;
  const backend: Backend = {
    async *chat(call, streaming, context) {
      const reply = await open(options, mapping.chat(call, streaming), context);
      if (reply === 'filtered') return FILTERED;
      try {
        if (!streaming) return mapping.readChat(jsonOf(await reply.text()));
        const reader = mapping.streamReader();
        for await (const event of sseEvents(reply.chunks())) {
          const text = reader.event(event.event, event.data);
          if (text !== '') yield text;
          if (reader.done) break;
        }
        return reader.finish();
      } finally {
        reply.close();
      }
    },
  };
  const { embeddings, readEmbeddings } = mapping;
  if (!embeddings || !readEmbeddings) return backend;
  return {
    ...backend,
    async embed(model, texts, context) {
      const reply = await open(options, embeddings(model, texts), context);
      if (reply === 'filtered') throw fail(ErrorCodes.VALIDATION_FAILED, 'provider_refused_request');
      return readEmbeddings(jsonOf(await reply.text()));
    },
  };
}
