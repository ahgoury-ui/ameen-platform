/**
 * Traces, metrics and logs of one process (docs/decisions/0110). Where they go is the operator's
 * setting: nowhere, to the standard output, or to a collector that speaks OTLP over HTTP. No turn
 * waits for any of it.
 */
import { ErrorCodes, PlatformError, safeTelemetry, systemClock, type Clock, type PlatformConfig, type TelemetryPort } from '@ameen/kernel';
import type { Fetcher } from '@ameen/model-gateway';
import type { Log, LogFields, LogLevel } from '../log.js';
import { RESERVED_TENANT } from '../platform-log.js';
import { Cleaner, attributesOfLog } from './attributes.js';
import { createPost, parseHeaders, type Post } from './collector.js';
import { logOf, metricsOf, requestOf, spanOf, type EndedSpan, type LogRecord, type Point, type Resource, type Signal } from './encode.js';
import { Meter } from './meter.js';
import { Outbox, type Loss, type Sent } from './outbox.js';
import { Rounds } from './rounds.js';
import { tracerOf } from './tracer.js';

/** The credential of a collector: read at the start, and again while it runs. */
export interface HeaderSource {
  read(): Promise<string>;
  /** What was read was not accepted: read it afresh. */
  forget(): void;
}

export interface Telemetry {
  readonly port: TelemetryPort;
  /** The log of the process, whose lines go to the collector as well. */
  readonly log: Log;
  /** Begins to send. Rejects when the credential cannot be read or used. */
  open(headers?: HeaderSource): Promise<void>;
  /** Sends what there is while the process goes on. */
  flush(withinMs: number): Promise<void>;
  /** Sends what is left, and nothing after. */
  close(withinMs: number): Promise<void>;
  health(): TelemetryHealth;
}

export interface TelemetryHealth {
  readonly lost: Readonly<Record<Signal, number>>;
  /** Attributes that had no place on the closed list or not its form. */
  readonly leftOut: number;
  /** What the last request of a signal ended with, when that was no success. */
  readonly failing: Partial<Record<Signal, string>>;
}

export interface TelemetryOptions {
  readonly config: PlatformConfig['telemetry'];
  readonly environment: string;
  readonly nodeId: string;
  /** Where the lines of the log go in any case. */
  readonly log: Log;
  readonly clock?: Clock;
  /** For tests, in place of the network. */
  readonly fetcher?: Fetcher;
  /** For tests. */
  readonly timing?: Partial<Timing>;
  readonly write?: (line: string) => void;
}

export interface Timing {
  readonly spansMs: number;
  readonly metricsMs: number;
  readonly logsMs: number;
  readonly requestMs: number;
  readonly backoffMs: number;
  /** Records a signal holds at most. */
  readonly capacity: number;
}
const TIMING: Timing = Object.freeze({ spansMs: 5000, metricsMs: 30_000, logsMs: 5000, requestMs: 10_000, backoffMs: 1000, capacity: 4096 });
const BATCH = 256;
/** Points of one round, all metrics together. Beside the bound on series this is the last line. */
const MOST_POINTS = 100_000;
const POINTS_AT_ONCE = 1000;
/** A failure that goes on is told again after so long. */
const TOLD_AGAIN_MS = 300_000;

const network: Fetcher = (url, init) => fetch(url, init);
const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

const NOTHING: Pick<Telemetry, 'open' | 'flush' | 'close' | 'health'> = {
  open: async () => undefined, flush: async () => undefined, close: async () => undefined,
  health: () => ({ lost: { traces: 0, metrics: 0, logs: 0 }, leftOut: 0, failing: {} }),
};

export function createTelemetry(options: TelemetryOptions): Telemetry {
  const { exporter } = options.config;
  if (exporter === 'none') return Object.freeze({ ...NOTHING, port: safeTelemetry(), log: options.log });
  return new Exporting(options, exporter === 'console');
}

/** Says when sending began to fail and when it works again, in the log of the process only: what tells of a collector that is away cannot go there. */
class States {
  readonly #failing = new Map<Signal, { reason: string; told: number }>();
  readonly #log: Log;
  constructor(log: Log) {
    this.#log = log;
  }

  note(signal: Signal, reason: string | undefined, lost: number): void {
    const before = this.#failing.get(signal);
    if (reason === undefined) {
      if (before) this.#log('info', 'telemetry.export.restored', { signal, lost });
      this.#failing.delete(signal);
      return;
    }
    const now = performance.now();
    const tell = before?.reason !== reason || now - before.told >= TOLD_AGAIN_MS;
    if (tell) this.#log('warn', 'telemetry.export.failing', { signal, reason, lost });
    this.#failing.set(signal, { reason, told: tell ? now : before.told });
  }

  current(): Partial<Record<Signal, string>> {
    return Object.fromEntries([...this.#failing].map(([signal, { reason }]) => [signal, reason]));
  }
}

/** A record on its way, and whose it is. */
interface Held {
  readonly tenant: string;
  readonly record: object;
}
const tenantIn = (attributes: Readonly<Record<string, unknown>>): string => String(attributes['ameen.tenant.id'] ?? RESERVED_TENANT);
const heldOf = (attributes: Readonly<Record<string, unknown>>, record: object): Held => ({ tenant: tenantIn(attributes), record });

class Exporting implements Telemetry {
  readonly port: TelemetryPort;
  readonly log: Log;
  readonly #options: TelemetryOptions;
  readonly #resource: Resource;
  readonly #clock: Clock;
  readonly #cleaner = new Cleaner();
  readonly #meter = new Meter();
  readonly #lost: Record<Signal, number> = { traces: 0, metrics: 0, logs: 0 };
  readonly #states: States;
  readonly #spans: Outbox<Held>;
  readonly #logs: Outbox<Held>;
  readonly #rounds: Rounds;
  readonly #since: number;
  #post: Post | undefined;

  constructor(options: TelemetryOptions, onConsole: boolean) {
    const { config, environment, nodeId, log, clock = systemClock } = options;
    const timing = { ...TIMING, ...options.timing };
    this.#options = options;
    this.#clock = clock;
    this.#since = clock.now();
    this.#resource = { service: config.serviceName, instance: nodeId, environment };
    this.#states = new States(log);
    const { capacity, backoffMs } = timing;
    const box = (signal: 'traces' | 'logs', everyMs: number) => new Outbox<Held>({ capacity, backoffMs, everyMs, batch: BATCH, send: (records, stop) => this.#send(signal, records.map(({ record }) => record), stop), onLoss: (loss, count, among) => this.#lose(signal, loss, count, among.map(({ tenant }) => tenant)), onState: (reason) => this.#states.note(signal, reason, this.#lost[signal]) });
    this.#spans = box('traces', timing.spansMs);
    this.#logs = box('logs', timing.logsMs);
    this.#rounds = new Rounds(timing.metricsMs, (stop) => this.#sendMetrics(stop));
    this.port = tracerOf({ clock, ratio: config.sampleRatio, cleaner: this.#cleaner, meter: this.#meter, onSpan: (span: EndedSpan) => this.#spans.add(heldOf(span.attributes, spanOf(span))), onLog: (record: LogRecord) => this.#take(record) });
    this.log = onConsole ? log : this.#teeing(log);
    if (onConsole) this.#post = this.#printing(options.write ?? ((line) => void process.stdout.write(`${line}\n`)));
  }

  /** The log line first, as ever; then the same without what stays here. */
  #teeing(log: Log): Log {
    return (level, event, fields: LogFields = {}) => {
      log(level, event, fields);
      const { attributes, tenant } = attributesOfLog(event, fields);
      this.port.log(level, event, tenant === undefined ? attributes : { ...attributes, 'ameen.tenant.id': tenant });
    };
  }

  #take(record: LogRecord): void {
    if (LEVELS.indexOf(record.level) >= LEVELS.indexOf(this.#options.config.logLevel)) this.#logs.add(heldOf(record.attributes, logOf(record)));
  }

  /** Counted for the tenants whose records they were. Which of them a collector refused it does not say: then it is one's only when all were. */
  #lose(signal: Signal, loss: Loss, count: number, tenants: readonly string[]): void {
    this.#lost[signal] += count;
    const by = new Map<string, number>();
    for (const tenant of tenants) by.set(tenant, (by.get(tenant) ?? 0) + 1);
    const known = count === tenants.length ? by : new Map([[by.size === 1 ? (tenants[0] ?? RESERVED_TENANT) : RESERVED_TENANT, count]]);
    for (const [tenant, lost] of known) this.#meter.record('ameen.telemetry.lost', lost, tenant, { 'ameen.telemetry.signal': signal, 'ameen.telemetry.loss': loss });
  }

  #printing(write: (line: string) => void): Post {
    return async (_signal, body) => (write(JSON.stringify(body)), { how: 'sent', refused: 0 });
  }

  async open(source?: HeaderSource): Promise<void> {
    const { config: { endpoint }, fetcher = network, timing } = this.#options;
    if (!this.#post) {
      if (endpoint === undefined) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'TELEMETRY_EXPORTER=otlp needs TELEMETRY_ENDPOINT');
      const headers = async (): Promise<Readonly<Record<string, string>>> => (source ? parseHeaders(await source.read()) : {});
      await headers();
      this.#post = createPost({ endpoint, fetcher, headers, onUnauthorised: () => source?.forget(), timeoutMs: timing?.requestMs ?? TIMING.requestMs });
    }
    for (const box of [this.#spans, this.#logs, this.#rounds]) box.open();
  }

  async #send(signal: Signal, records: readonly object[], stop: AbortSignal): Promise<Sent> {
    return this.#post ? this.#post(signal, requestOf(signal, this.#resource, records), stop) : { how: 'again', reason: 'not_open' };
  }

  async #sendMetrics(stop: AbortSignal): Promise<number | undefined> {
    const points: readonly Point[] = this.#meter.points().slice(0, MOST_POINTS);
    const now = this.#clock.now();
    let refused = 0;
    const whose = (some: readonly Point[]): readonly string[] => some.map(({ attributes }) => tenantIn(attributes));
    for (let at = 0; at < points.length; at += POINTS_AT_ONCE) {
      const part = points.slice(at, at + POINTS_AT_ONCE);
      const ended = await this.#send('metrics', metricsOf(part, this.#since, now), stop);
      if (ended.how === 'sent') {
        const count = Math.min(ended.refused, part.length);
        if (count > 0) this.#lose('metrics', 'refused', count, whose(part));
        refused += count;
        continue;
      }
      this.#lose('metrics', ended.how === 'lost' ? 'refused' : 'unsent', points.length - at, whose(points.slice(at)));
      if (!stop.aborted) this.#states.note('metrics', ended.reason, this.#lost.metrics);
      return ended.afterMs;
    }
    this.#states.note('metrics', refused > 0 ? 'refused_in_part' : undefined, this.#lost.metrics);
    return undefined;
  }

  async flush(withinMs: number): Promise<void> {
    await Promise.all([this.#spans, this.#logs, this.#rounds].map((box) => box.flush(withinMs)));
  }

  async close(withinMs: number): Promise<void> {
    const until = performance.now() + withinMs;
    const [spans = 0, logs = 0] = await Promise.all([this.#spans.close(withinMs * 0.7), this.#logs.close(withinMs * 0.7)]);
    // The figures go last, so that they count what the others lost.
    await this.#rounds.close(Math.max(0, until - performance.now()));
    if (spans + logs > 0) this.#options.log('warn', 'telemetry.unsent', { spans, logs });
  }

  health(): TelemetryHealth {
    return { lost: { ...this.#lost }, leftOut: this.#cleaner.leftOut, failing: this.#states.current() };
  }
}
