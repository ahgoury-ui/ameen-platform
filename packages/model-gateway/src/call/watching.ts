/** What the gateway tells telemetry: a span for each route that is asked, and the count of calls, tokens and cost. Never a text of a call or an answer. */
import { errorTypeOf, safeTelemetry, type TelemetryAttributes, type TelemetryPort, type TelemetrySpan } from '@ameen/kernel';
import type { ProviderUsage } from '../providers/types.js';
import { ROUTED_TASKS, type GatewayConfig, type ProviderConfig, type RouteConfig } from '../routing/config.js';
import type { UsageRecord } from '../usage.js';

/** The provider by the names OpenTelemetry has for the well-known ones; any other server of the same interface has a name of its own. */
function providerName({ kind, endpoint = '' }: ProviderConfig): string {
  if (kind === 'azure-openai') return 'azure.ai.openai';
  if (kind === 'google') return 'gcp.gen_ai';
  if (kind !== 'openai-compatible') return kind;
  return URL.parse(endpoint)?.hostname === 'api.openai.com' ? 'openai' : 'openai_compatible';
}

const operationOf = (task: string): 'embeddings' | 'chat' => (task === 'embed' ? 'embeddings' : 'chat');

function modelOf(config: GatewayConfig, task: string, route: RouteConfig): TelemetryAttributes {
  const provider = config.providers[route.provider];
  return { 'gen_ai.operation.name': operationOf(task), 'gen_ai.request.model': route.model, ...(provider ? { 'gen_ai.provider.name': providerName(provider) } : {}) };
}

export interface RouteWatch {
  /** An attempt goes out. The first begins the span. */
  attempt(): void;
  /** What one attempt used, as it was recorded. */
  used(record: UsageRecord, usage: ProviderUsage): void;
  failed(error: unknown): void;
  end(): void;
}

export function watchRoute(port: TelemetryPort | undefined, config: GatewayConfig, task: string, route: RouteConfig, depth: number): RouteWatch {
  const telemetry = safeTelemetry(port);
  const model = modelOf(config, task, route);
  let span: TelemetrySpan | undefined;
  const sums = { attempts: 0, input: 0, output: 0, cached: 0, cost: 0, estimated: false };
  /** Only what the provider counted. The largest a call can have used is no usage, and has a name of its own. */
  const count = (estimated: boolean, { inputTokens, outputTokens, cachedInputTokens = 0 }: ProviderUsage): void => {
    if (estimated) return telemetry.counter('ameen.model.estimated_tokens', inputTokens + outputTokens, model);
    sums.input += inputTokens;
    sums.output += outputTokens;
    sums.cached += cachedInputTokens;
    if (task === 'embed') return inputTokens > 0 ? telemetry.histogram('gen_ai.client.embeddings.operation.input_tokens', inputTokens, model) : undefined;
    const text = { ...model, 'gen_ai.token.modality': 'text' };
    if (inputTokens > 0) telemetry.counter('gen_ai.client.inference.usage.input_tokens', inputTokens, text);
    if (outputTokens > 0) telemetry.counter('gen_ai.client.inference.usage.output_tokens', outputTokens, text);
    if (cachedInputTokens > 0) telemetry.counter('gen_ai.client.inference.usage.cache_read.input_tokens', cachedInputTokens, text);
  };
  return {
    attempt() {
      sums.attempts += 1;
      span ??= telemetry.start(operationOf(task), { ...model, 'ameen.model.route': route.id, 'ameen.model.task': task, 'ameen.model.fallback': depth > 0 });
    },
    used(record, usage) {
      count(record.estimated, usage);
      const cost = Number(record.cost ?? 0);
      if (cost > 0) telemetry.counter('ameen.model.cost', cost, { ...model, 'ameen.model.currency': record.currency, 'ameen.model.estimated': record.estimated });
      sums.cost += cost;
      sums.estimated ||= record.estimated;
      span?.setAttributes({
        'ameen.model.attempts': sums.attempts, 'ameen.model.estimated': sums.estimated, ...(record.cost === undefined ? {} : { 'ameen.model.cost': sums.cost, 'ameen.model.currency': record.currency }),
        ...(sums.input > 0 ? { 'gen_ai.usage.input_tokens': sums.input } : {}), ...(sums.output > 0 ? { 'gen_ai.usage.output_tokens': sums.output } : {}), ...(sums.cached > 0 ? { 'gen_ai.usage.cache_read.input_tokens': sums.cached } : {}),
      });
    },
    failed: (error) => span?.recordError(error),
    end: () => span?.end(),
  };
}

export interface CallWatch {
  served(route: { readonly modelRef: string; readonly fallbackDepth: number; readonly cached: boolean }): void;
  failed(error: unknown): void;
  /** The routes that were asked before the call was given up or refused. */
  tried(routes: readonly { readonly route: string }[]): void;
  end(): void;
}

/** Counts one call to the gateway, whatever became of it. One that is only let go of was abandoned. */
export function watchCall(port: TelemetryPort | undefined, config: GatewayConfig, asked: string): CallWatch {
  const telemetry = safeTelemetry(port);
  const task = (ROUTED_TASKS as readonly string[]).includes(asked) ? asked : 'unknown';
  let about: TelemetryAttributes = { 'gen_ai.operation.name': operationOf(task) };
  let end: TelemetryAttributes = { 'ameen.model.outcome': 'abandoned' };
  let fallback = false;
  const by = (id: string | undefined): void => {
    const route = config.routes.find((one) => one.id === id);
    if (route) about = modelOf(config, task, route);
  };
  return {
    tried(routes) {
      by(routes.at(-1)?.route);
      fallback = routes.length > 1;
    },
    served({ modelRef, fallbackDepth, cached }) {
      by(modelRef);
      fallback = fallbackDepth > 0;
      end = { 'ameen.model.outcome': 'served', 'ameen.model.cached': cached };
    },
    failed(error) {
      end = { 'ameen.model.outcome': 'failed', 'error.type': errorTypeOf(error) };
    },
    end: () => telemetry.counter('ameen.model.calls', 1, { ...about, 'ameen.model.task': task, 'ameen.model.fallback': fallback, ...end }),
  };
}
