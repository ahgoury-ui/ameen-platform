import type { CounterName, GaugeName, HistogramName, SpanName, TelemetryAttributeName } from '../telemetry/vocabulary.js';

/** Names of the closed list, and values of the form each asks for. One that has another form is left out. */
export type TelemetryAttributes = Readonly<Partial<Record<TelemetryAttributeName, string | number | boolean | undefined>>>;

/** One timed operation in a trace. */
export interface TelemetrySpan {
  setAttributes(attributes: TelemetryAttributes): void;
  /** Records the failure by its code or reason. The text of an error is never read. */
  recordError(error: unknown): void;
  /** Whoever called `start` calls this, once. `span` does so itself. */
  end(): void;
}

/**
 * Traces, metrics and logs. Implementations add the tenant from the tenant context and must not
 * export personal data; callers pass identifiers and measurements, not content. Nothing here waits
 * for a collector, and nothing here throws into the caller: `safeTelemetry` holds an adapter to that.
 */
export interface TelemetryPort {
  /** Starts a span as a child of the span active in this flow, if any, and calls `fn` at once inside it. A rejection is recorded and passed on. */
  span<T>(name: SpanName, attributes: TelemetryAttributes, fn: (span: TelemetrySpan) => Promise<T>): Promise<T>;
  /** The same for work that is not one function, such as an answer read piece by piece. It is never the active span. */
  start(name: SpanName, attributes?: TelemetryAttributes): TelemetrySpan;
  counter(name: CounterName, value: number, attributes?: TelemetryAttributes): void;
  histogram(name: HistogramName, value: number, attributes?: TelemetryAttributes): void;
  gauge(name: GaugeName, value: number, attributes?: TelemetryAttributes): void;
  /** `event` is a name such as `store.close.late`, not a sentence. */
  log(level: 'debug' | 'info' | 'warn' | 'error', event: string, attributes?: TelemetryAttributes): void;
}
