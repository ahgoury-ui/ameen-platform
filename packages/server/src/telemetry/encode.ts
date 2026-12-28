/**
 * OTLP in its JSON form, as the OpenTelemetry protocol describes it (docs/decisions/0110): names in
 * lowerCamelCase, identifiers of traces and spans in hex, enums as numbers, and whole numbers of 64
 * bits as text.
 */
import { TELEMETRY_METRICS, type MetricName, type MetricRule } from '@ameen/kernel';
import type { Clean, Value } from './attributes.js';

export type Signal = 'traces' | 'metrics' | 'logs';

interface KeyValue {
  readonly key: string;
  readonly value: { readonly stringValue: string } | { readonly boolValue: boolean } | { readonly intValue: string } | { readonly doubleValue: number };
}

function valueOf(value: Value): KeyValue['value'] {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  return Number.isSafeInteger(value) ? { intValue: String(value) } : { doubleValue: value };
}
const DOUBLES: ReadonlySet<string> = new Set(['ameen.model.cost']);
export const attributesOf = (attributes: Readonly<Record<string, Value>>): readonly KeyValue[] =>
  Object.entries(attributes).map(([key, value]) => ({ key, value: DOUBLES.has(key) ? { doubleValue: Number(value) } : valueOf(value) }));

/** Milliseconds since 1970, with a fraction, as nanoseconds. */
export const nanos = (ms: number): string => String(BigInt(Math.floor(ms)) * 1_000_000n + BigInt(Math.round((ms % 1) * 1_000_000)));

export interface EndedSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: 'internal' | 'client';
  readonly startMs: number;
  readonly endMs: number;
  readonly attributes: Clean;
  readonly failed: boolean;
}

export function spanOf({ traceId, spanId, parentSpanId, name, kind, startMs, endMs, attributes, failed }: EndedSpan): object {
  return {
    // The last flag bits say that this span was sampled.
    traceId, spanId, ...(parentSpanId === undefined ? {} : { parentSpanId }), flags: 1, name, kind: kind === 'client' ? 3 : 1, startTimeUnixNano: nanos(startMs), endTimeUnixNano: nanos(endMs), attributes: attributesOf(attributes),
    // Without a message: one is written for people and could hold anything.
    ...(failed ? { status: { code: 2 } } : {}),
  };
}

export interface LogRecord {
  readonly atMs: number;
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly event: string;
  readonly attributes: Clean;
  readonly span?: { readonly traceId: string; readonly spanId: string; readonly sampled: boolean };
}
const SEVERITY = { debug: [5, 'DEBUG'], info: [9, 'INFO'], warn: [13, 'WARN'], error: [17, 'ERROR'] } as const;

export function logOf({ atMs, level, event, attributes, span }: LogRecord): object {
  const [severityNumber, severityText] = SEVERITY[level];
  const at = nanos(atMs);
  return { timeUnixNano: at, observedTimeUnixNano: at, severityNumber, severityText, eventName: event, body: { stringValue: event }, attributes: attributesOf(attributes), ...(span ? { traceId: span.traceId, spanId: span.spanId, flags: span.sampled ? 1 : 0 } : {}) };
}

export interface HistogramState {
  readonly buckets: number[];
  count: number;
  sum: number;
  min: number;
  max: number;
}

export interface Point {
  readonly metric: MetricName;
  readonly attributes: Readonly<Record<string, Value>>;
  readonly state: number | HistogramState;
}

/** The points of a round, under the metrics they belong to. */
export function metricsOf(points: readonly Point[], sinceMs: number, nowMs: number): readonly object[] {
  const byMetric = new Map<MetricName, object[]>();
  const [startTimeUnixNano, timeUnixNano] = [nanos(sinceMs), nanos(nowMs)];
  for (const { metric, attributes, state } of points) {
    const { buckets } = TELEMETRY_METRICS[metric] as MetricRule;
    const common = { attributes: attributesOf(attributes), startTimeUnixNano, timeUnixNano };
    const point = typeof state === 'number' ? { ...common, asDouble: state } : { ...common, count: String(state.count), sum: state.sum, min: state.min, max: state.max, bucketCounts: state.buckets.map(String), explicitBounds: buckets ?? [] };
    const found = byMetric.get(metric);
    if (found) found.push(point);
    else byMetric.set(metric, [point]);
  }
  return [...byMetric].map(([name, dataPoints]) => {
    const { kind, unit, description } = TELEMETRY_METRICS[name] as MetricRule;
    // 2: every point holds everything since the process began, so that one which is lost is made good by the next.
    const data = kind === 'gauge' ? { gauge: { dataPoints } } : kind === 'counter' ? { sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints } } : { histogram: { aggregationTemporality: 2, dataPoints } };
    return { name, unit, description, ...data };
  });
}

/** Who speaks: the same on everything one process sends. */
export interface Resource {
  readonly service: string;
  readonly instance: string;
  readonly environment: string;
}

export function requestOf(signal: Signal, { service, instance, environment }: Resource, records: readonly object[]): object {
  const resource = { attributes: attributesOf({ 'service.name': service, 'service.instance.id': instance, 'deployment.environment.name': environment }) };
  const scope = { name: 'ameen' };
  if (signal === 'traces') return { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: records }] }] };
  if (signal === 'metrics') return { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics: records }] }] };
  return { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: records }] }] };
}
