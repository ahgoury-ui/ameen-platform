/**
 * The kernel's `TelemetryPort`: spans that know their parent through every `await`, and the tenant
 * and the channel on everything. Nothing here waits, and nothing is sent from here: what ended is
 * handed on.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  TELEMETRY_SPANS, cryptoRegistry, errorTypeOf, isTenantId, safeTelemetry, tryCurrentTenantContext,
  type Clock, type CryptoRegistry, type MetricName, type SpanName, type SpanRule, type TelemetryAttributes, type TelemetryPort, type TelemetrySpan,
} from '@ameen/kernel';
import { RESERVED_TENANT } from '../platform-log.js';
import type { Clean, Cleaner } from './attributes.js';
import type { EndedSpan, LogRecord } from './encode.js';
import type { Meter } from './meter.js';

/** What the spans below one, and the figures recorded inside it, take over from it. */
interface Active {
  readonly traceId: string;
  readonly spanId: string;
  readonly sampled: boolean;
  readonly tenant: string;
  readonly channel: string | undefined;
  /** The clock of the day and the running one, read together when the trace began: spans of a trace never end before they start. */
  readonly began: { readonly wall: number; readonly running: number };
}

export interface TracerOptions {
  readonly clock: Clock;
  /** From 0 to 1: how many of the traces are kept. Figures count every one. */
  readonly ratio: number;
  readonly cleaner: Cleaner;
  readonly meter: Meter;
  readonly onSpan: (span: EndedSpan) => void;
  readonly onLog: (record: LogRecord) => void;
  readonly crypto?: Pick<CryptoRegistry, 'randomBytes'>;
}

const NAMES = { tenant: 'ameen.tenant.id', channel: 'ameen.channel' } as const;

export class Tracer implements TelemetryPort {
  readonly #active = new AsyncLocalStorage<Active>();
  readonly #options: TracerOptions;
  readonly #random: (length: number) => Uint8Array;

  constructor(options: TracerOptions) {
    this.#options = options;
    const crypto = options.crypto ?? cryptoRegistry;
    this.#random = (length) => crypto.randomBytes(length);
  }

  span<T>(name: SpanName, attributes: TelemetryAttributes, fn: (span: TelemetrySpan) => Promise<T>): Promise<T> {
    const { active, span, told } = this.#begin(name, attributes);
    return this.#active.run(active, async () => {
      try {
        return await fn(span);
      } catch (error) {
        // Whoever does the work knows best what went wrong, and may have said it.
        if (!told()) span.recordError(error);
        throw error;
      } finally {
        span.end();
      }
    });
  }

  start(name: SpanName, attributes: TelemetryAttributes = {}): TelemetrySpan {
    return this.#begin(name, attributes).span;
  }

  counter(name: MetricName, value: number, attributes: TelemetryAttributes = {}): void {
    this.#record(name, value, attributes);
  }

  histogram(name: MetricName, value: number, attributes: TelemetryAttributes = {}): void {
    this.#record(name, value, attributes);
  }

  gauge(name: MetricName, value: number, attributes: TelemetryAttributes = {}): void {
    this.#record(name, value, attributes);
  }

  log(level: LogRecord['level'], event: string, attributes: TelemetryAttributes = {}): void {
    const { cleaner, clock, onLog } = this.#options;
    const active = this.#parent(this.#tenant(attributes));
    onLog({ atMs: clock.now(), level, event, attributes: { ...this.#common(attributes), ...cleaner.clean(attributes), ...this.#whose(attributes) }, ...(active ? { span: active } : {}) });
  }

  /** The tenant of the flow. Outside of any, whoever calls may name one, as the way in does for a request it has served; and what is nobody's is the platform's. */
  #tenant(attributes: TelemetryAttributes): string {
    const named = attributes[NAMES.tenant];
    return tryCurrentTenantContext()?.tenant.id ?? (isTenantId(named) ? named : RESERVED_TENANT);
  }

  /** The active span, when it is of the same tenant. What runs for another, such as a trial call on the platform's account, is no part of this one's trace. */
  #parent(tenant: string): Active | undefined {
    const active = this.#active.getStore();
    return active?.tenant === tenant ? active : undefined;
  }

  #whose(attributes: TelemetryAttributes): Clean {
    return { [NAMES.tenant]: this.#tenant(attributes) };
  }

  #common(attributes: TelemetryAttributes): Clean {
    const channel = this.#parent(this.#tenant(attributes))?.channel;
    return channel === undefined ? {} : { [NAMES.channel]: channel };
  }

  #record(name: MetricName, value: number, attributes: TelemetryAttributes): void {
    const { cleaner, meter } = this.#options;
    meter.record(name, value, this.#tenant(attributes), { ...this.#common(attributes), ...cleaner.clean(attributes) });
  }

  #begin(name: SpanName, given: TelemetryAttributes): { readonly active: Active; readonly span: TelemetrySpan; readonly told: () => boolean } {
    const { cleaner, clock, meter, onSpan, ratio } = this.#options;
    const rule: SpanRule = TELEMETRY_SPANS[name];
    const tenant = this.#tenant(given);
    const parent = this.#parent(tenant);
    const attributes: Clean = { ...(rule.operation === undefined ? {} : { 'gen_ai.operation.name': rule.operation }), ...this.#common(given), ...cleaner.clean(given), [NAMES.tenant]: tenant };
    const channel = attributes[NAMES.channel];
    const began = parent?.began ?? { wall: clock.now(), running: performance.now() };
    const traceId = parent?.traceId ?? hex(this.#random(16));
    const active: Active = { traceId, spanId: hex(this.#random(8)), sampled: parent?.sampled ?? isKept(traceId, ratio), tenant, channel: typeof channel === 'string' ? channel : undefined, began };
    const startedAt = performance.now();
    let ended = false;
    let failed = false;
    let told = false;
    const span: TelemetrySpan = {
      setAttributes(more) {
        if (ended) return;
        const { [NAMES.tenant]: _fixed, ...rest } = cleaner.clean(more);
        Object.assign(attributes, rest);
        if (rest['error.type'] !== undefined) failed = true;
      },
      recordError(error) {
        if (ended) return;
        attributes['error.type'] = cleaner.clean({ 'error.type': errorTypeOf(error) })['error.type'] ?? 'internal';
        failed = told = true;
      },
      end() {
        if (ended) return;
        ended = true;
        const endedAt = performance.now();
        if (rule.duration && !(rule.unless && attributes[rule.unless] === true)) meter.record(rule.duration, (endedAt - startedAt) / 1000, tenant, attributes);
        if (!active.sampled) return;
        const about = rule.of === undefined ? undefined : attributes[rule.of];
        const wall = (at: number): number => began.wall + (at - began.running);
        onSpan({ traceId, spanId: active.spanId, ...(parent ? { parentSpanId: parent.spanId } : {}), name: about === undefined ? name : `${name} ${about}`, kind: rule.kind, startMs: wall(startedAt), endMs: wall(endedAt), attributes, failed });
      },
    };
    return { active, span, told: () => told };
  }
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** Decided by the number of the trace, so that every part of a trace is kept or none. */
const isKept = (traceId: string, ratio: number): boolean => ratio >= 1 || Number.parseInt(traceId.slice(-12), 16) / 2 ** 48 < ratio;

export const tracerOf = (options: TracerOptions): TelemetryPort => safeTelemetry(new Tracer(options));
