/** The job behind `generate` and `stream`: one prepared call, sent to a route and read back. */
import { canonicalJson, type JsonObject, type JsonValue, type ModelRequest, type TenantScope } from '@ameen/kernel';
import type { ResponseCache } from '../cache.js';
import { capped, utf8Length } from '../common.js';
import { Anonymiser } from '../privacy/anonymise.js';
import { StreamRestorer } from '../privacy/placeholders.js';
import type { AttemptContext, Backend } from '../providers/backend.js';
import type { ProviderReply, RoutedCall } from '../providers/types.js';
import type { GatewayConfig, RouteConfig } from '../routing/config.js';
import type { TenantModelSettings } from '../routing/settings.js';
import type { Job, TokenBound } from './attempts.js';
import { noteUsage, type Meter } from './spending.js';
import { type FinishedAnswer, type PreparedCall } from './prepare.js';

/** What a provider adds around each message, and around tools and schemas, in tokens. Generous on purpose. */
const PER_MESSAGE = 64;
const PER_STRUCTURE = 1024;
const BASE_RESPONSE_BYTES = 1_048_576;
/** An event of a stream wraps a token in up to this much JSON. */
const RESPONSE_BYTES_PER_TOKEN = 2048;

export interface ChatParts {
  readonly scope: TenantScope;
  readonly request: ModelRequest;
  readonly prepared: PreparedCall;
  readonly settings: TenantModelSettings;
  readonly config: GatewayConfig;
  readonly backends: ReadonlyMap<string, Backend>;
  readonly cache: ResponseCache;
  readonly newId: () => string;
  readonly signal: AbortSignal;
  readonly streaming: boolean;
}

const smallest = (...values: readonly (number | undefined)[]): number => Math.min(...values.filter((value) => value !== undefined));

/** Bounds, times and the last look, the same for every kind of call. */
export function contextOf(config: GatewayConfig, signal: AbortSignal, maxResponseBytes: number, inspect: AttemptContext['inspect']): AttemptContext {
  const { attemptTimeoutMs, idleTimeoutMs } = config.limits;
  return { signal, timeoutMs: attemptTimeoutMs, idleMs: idleTimeoutMs, maxResponseBytes, inspect };
}

/** The operator's own name for a model may look like a number. Google repeats it with a prefix. */
export const trustedNames = (route: RouteConfig): ReadonlySet<string> => new Set([route.model, `models/${route.model}`]);

export class ChatWork implements Pick<Job<FinishedAnswer>, 'bound' | 'cached' | 'attempt'> {
  readonly #parts: ChatParts;
  readonly #maxBytes: number;
  readonly #inputBound: number;
  readonly #cacheable: boolean;

  constructor(parts: ChatParts) {
    this.#parts = parts;
    const { config, settings, prepared, request } = parts;
    this.#maxBytes = smallest(config.limits.maxOutputBytes, settings.maxOutputBytes);
    const { call } = prepared;
    const structure = call.tools.length > 0 || call.output ? PER_STRUCTURE + utf8Length(JSON.stringify(call.output ?? {})) : 0;
    // A token is at least one byte, so the bytes are never fewer than the tokens.
    this.#inputBound = utf8Length(JSON.stringify(call)) + PER_MESSAGE * (call.messages.length + 1) + structure;
    this.#cacheable =
      config.cache !== undefined && settings.cache === true && config.cache.tasks.includes(request.task) && call.tools.length === 0 && this.#clean(call as unknown as JsonValue) &&
      (prepared.anonymiser !== undefined || (request.personalValues ?? []).length === 0);
  }

  /** Whether nothing personal is found outside the placeholders. */
  #clean(value: JsonValue): boolean {
    try {
      (this.#parts.prepared.anonymiser ?? new Anonymiser()).assertClean(value);
      return true;
    } catch {
      return false;
    }
  }

  #maxTokens(route: RouteConfig): number {
    const { request, settings, config } = this.#parts;
    return smallest(request.maxOutputTokens, settings.taskOutputTokens?.[request.task], settings.maxOutputTokens, route.maxOutputTokens, config.limits.maxOutputTokens);
  }

  bound(route: RouteConfig): TokenBound {
    return { input: this.#inputBound, output: this.#maxTokens(route) };
  }

  #routed(route: RouteConfig): RoutedCall {
    const { temperature, ...call } = this.#parts.prepared.call;
    const { features } = route;
    const schemaMode = features.schema === 'strict' ? 'strict' : 'json';
    const asked = call.output && schemaMode === 'json' ? `Answer with one JSON value that fits this JSON Schema, and with nothing else: ${JSON.stringify(call.output.schema)}` : undefined;
    const system = [call.system, asked].filter((text) => text !== undefined).join('\n\n');
    return {
      ...call,
      ...(system === '' ? {} : { system }),
      ...(temperature !== undefined && features.temperature ? { temperature: Math.min(temperature, features.maxTemperature) } : {}),
      model: route.model,
      maxOutputTokens: this.#maxTokens(route),
      schemaMode,
      ...(features.effort === undefined ? {} : { effort: features.effort, effortField: features.effortField ?? 'reasoning_effort' }),
      ...(features.maxTokensField === undefined ? {} : { maxTokensField: features.maxTokensField }),
    };
  }

  #cacheKey(route: RouteConfig): string {
    const provider = this.#parts.config.providers[route.provider];
    return this.#parts.cache.keyOf(this.#parts.scope, {
      task: this.#parts.request.task,
      route: route.id,
      provider: { id: route.provider, kind: provider?.kind ?? '', endpoint: provider?.endpoint ?? '', apiVersion: provider?.apiVersion ?? '' },
      call: JSON.parse(canonicalJson(this.#routed(route) as unknown as JsonValue)) as JsonObject,
      maxBytes: this.#maxBytes,
    });
  }

  #finish(reply: ProviderReply): FinishedAnswer {
    return this.#parts.prepared.finish(reply, this.#maxBytes, this.#parts.newId);
  }

  async cached(route: RouteConfig): Promise<FinishedAnswer | undefined> {
    if (!this.#cacheable) return undefined;
    const reply = await this.#parts.cache.get(this.#parts.scope, this.#cacheKey(route));
    try {
      return reply && this.#finish(reply);
    } catch {
      return undefined;
    }
  }

  async *attempt(route: RouteConfig, meter: Meter): AsyncGenerator<string, FinishedAnswer, undefined> {
    const { backends, prepared, config, signal, streaming, request } = this.#parts;
    const backend = backends.get(route.provider) as Backend;
    const trusted = trustedNames(route);
    const context = contextOf(config, signal, BASE_RESPONSE_BYTES + this.#maxTokens(route) * RESPONSE_BYTES_PER_TOKEN, (body) => prepared.anonymiser?.assertClean(body, trusted));
    // With a schema the whole answer has to be checked before any of it may be used.
    const passing = streaming && !request.output;
    const source = backend.chat(this.#routed(route), streaming, context);
    const read = yield* passing ? this.#deltas(source) : this.#silently(source);
    if (read.reply) noteUsage(meter, read.reply);
    if (!read.reply) return { content: read.text, toolCalls: [], finishReason: 'length' };
    const answer = this.#finish(read.reply);
    if (this.#cacheable && read.reply.finish === 'stop' && answer.finishReason === 'stop' && this.#clean(read.reply.text)) {
      await this.#parts.cache.set(this.#parts.scope, this.#cacheKey(route), read.reply, config.cache?.ttlMs ?? 0);
    }
    return passing && answer.finishReason !== 'filtered' ? { ...answer, content: read.text } : answer;
  }

  /** Reads to the end. The connection's own bound limits how much that is. */
  async *#silently(source: AsyncGenerator<string, ProviderReply, undefined>): AsyncGenerator<string, { reply: ProviderReply; text: string }, undefined> {
    for (;;) {
      const step = await source.next();
      if (step.done) return { reply: step.value, text: '' };
    }
  }

  /** Passes text on as it arrives, with the real values in it, up to the size an answer may have. No `reply` when it was cut off there. */
  async *#deltas(source: AsyncGenerator<string, ProviderReply, undefined>): AsyncGenerator<string, { reply?: ProviderReply; text: string }, undefined> {
    const { anonymiser } = this.#parts.prepared;
    const restorer = anonymiser && new StreamRestorer(anonymiser.placeholders);
    let [text, size] = ['', 0];
    let finished = false;
    try {
      for (;;) {
        const step = await source.next();
        finished = step.done === true;
        const room = this.#maxBytes - size;
        const [part, cut] = step.done ? (restorer?.end(room) ?? ['', false]) : (restorer?.push(step.value, room) ?? capped(step.value, room));
        text += part;
        size += utf8Length(part);
        if (part !== '') yield part;
        if (step.done) return cut ? { reply: { ...step.value, toolCalls: [], finish: 'length' }, text } : { reply: step.value, text };
        if (cut) return { text };
      }
    } finally {
      if (!finished) await source.return(undefined as never).catch(() => undefined);
    }
  }
}
