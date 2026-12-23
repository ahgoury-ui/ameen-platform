export type TelemetryAttributes = Readonly<Record<string, string | number | boolean>>;

/** One timed operation in a trace. `end` is called exactly once. */
export interface TelemetrySpan {
  setAttributes(attributes: TelemetryAttributes): void;
  /** Records the failure by code. Never pass customer text. */
  recordError(error: unknown): void;
  end(): void;
}

/**
 * Traces, metrics and logs. Implementations add the tenant from the tenant context and must not
 * export personal data; callers pass identifiers and measurements, not content.
 */
export interface TelemetryPort {
  /** Starts a span as a child of the span active in this flow, if any, and runs `fn` inside it. */
  span<T>(name: string, attributes: TelemetryAttributes, fn: (span: TelemetrySpan) => Promise<T>): Promise<T>;
  counter(name: string, value: number, attributes?: TelemetryAttributes): void;
  histogram(name: string, value: number, attributes?: TelemetryAttributes): void;
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, attributes?: TelemetryAttributes): void;
}
