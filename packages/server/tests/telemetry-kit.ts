/** A stand-in for a collector: a real server on this computer that keeps what it was sent and answers as a test says. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { Tenant } from '@ameen/kernel';
import type { Log, LogFields } from '../src/log.js';
import { createTelemetry, type Telemetry, type TelemetryOptions, type Timing } from '../src/telemetry/index.js';

export interface OtlpAttribute {
  readonly key: string;
  readonly value: { readonly stringValue?: string; readonly intValue?: string; readonly doubleValue?: number; readonly boolValue?: boolean };
}
export interface OtlpSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: number;
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano: string;
  readonly attributes: readonly OtlpAttribute[];
  readonly status?: { readonly code?: number };
}
export interface OtlpPoint {
  readonly attributes: readonly OtlpAttribute[];
  readonly asDouble?: number;
  readonly count?: string;
  readonly sum?: number;
  readonly bucketCounts?: readonly string[];
  readonly explicitBounds?: readonly number[];
}
export interface OtlpMetric {
  readonly name: string;
  readonly sum?: { readonly dataPoints: readonly OtlpPoint[]; readonly isMonotonic: boolean; readonly aggregationTemporality: number };
  readonly gauge?: { readonly dataPoints: readonly OtlpPoint[] };
  readonly histogram?: { readonly dataPoints: readonly OtlpPoint[]; readonly aggregationTemporality: number };
}
export interface OtlpLog {
  readonly severityText: string;
  readonly eventName: string;
  readonly body: { readonly stringValue: string };
  readonly attributes: readonly OtlpAttribute[];
  readonly traceId?: string;
  readonly spanId?: string;
}

export interface Received {
  readonly path: string;
  readonly headers: IncomingMessage['headers'];
  readonly text: string;
}
type Json = Record<string, never>;
type Batch = { readonly resourceSpans?: { scopeSpans: { spans: OtlpSpan[] }[] }[]; readonly resourceMetrics?: { scopeMetrics: { metrics: OtlpMetric[] }[] }[]; readonly resourceLogs?: { scopeLogs: { logRecords: OtlpLog[] }[] }[] };

/** `undefined` keeps the connection and never answers. */
export type Answering = (received: Received, count: number) => { readonly status?: number; readonly headers?: Record<string, string>; readonly body?: string } | undefined;

export interface Collector {
  readonly url: string;
  readonly received: Received[];
  answer: Answering;
  spans(): OtlpSpan[];
  /** The newest figures of each metric. */
  metrics(): Map<string, OtlpMetric>;
  logs(): OtlpLog[];
}

export const valuesOf = (attributes: readonly OtlpAttribute[]): Record<string, unknown> =>
  Object.fromEntries(attributes.map(({ key, value }) => [key, value.stringValue ?? value.boolValue ?? value.doubleValue ?? (value.intValue === undefined ? undefined : Number(value.intValue))]));

export async function collectorOf(t: TestContext, answer: Answering = () => ({})): Promise<Collector> {
  const received: Received[] = [];
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const one = { path: request.url ?? '', headers: request.headers, text: Buffer.concat(chunks).toString('utf8') };
    received.push(one);
    const reply = collector.answer(one, received.length);
    if (reply) response.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers }).end(reply.body ?? '{}');
  };
  const server = createServer((request, response) => void handle(request, response).catch(() => undefined));
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  const batches = (): Batch[] => received.map(({ text }) => JSON.parse(text) as Batch & Json);
  const collector: Collector = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received, answer,
    spans: () => batches().flatMap(({ resourceSpans = [] }) => resourceSpans.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans))),
    metrics: () => new Map(batches().flatMap(({ resourceMetrics = [] }) => resourceMetrics.flatMap(({ scopeMetrics }) => scopeMetrics.flatMap(({ metrics }) => metrics))).map((metric) => [metric.name, metric])),
    logs: () => batches().flatMap(({ resourceLogs = [] }) => resourceLogs.flatMap(({ scopeLogs }) => scopeLogs.flatMap(({ logRecords }) => logRecords))),
  };
  return collector;
}

export const tenantOf = (id: string): Tenant => ({ id, status: 'active' }) as unknown as Tenant;

export interface Told {
  readonly level: string;
  readonly event: string;
  readonly fields: LogFields;
}

/** Telemetry that sends only when it is told to, unless a test gives it times. */
export function telemetryTo(url: string | undefined, more: { readonly config?: Partial<TelemetryOptions['config']>; readonly timing?: Partial<Timing>; readonly write?: (line: string) => void } = {}): { readonly telemetry: Telemetry; readonly log: Told[] } {
  const log: Told[] = [];
  const write: Log = (level, event, fields = {}) => void log.push({ level, event, fields });
  const timing = { spansMs: 3_600_000, metricsMs: 3_600_000, logsMs: 3_600_000, ...more.timing };
  const config = { exporter: 'otlp' as const, serviceName: 'ameen', sampleRatio: 1, logLevel: 'info' as const, ...(url === undefined ? {} : { endpoint: url }), ...more.config };
  return { telemetry: createTelemetry({ config, environment: 'test', nodeId: 'node_1', log: write, timing, ...(more.write ? { write: more.write } : {}) }), log };
}
