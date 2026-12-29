/** Telemetry a module can call without a thought: it may be missing, broken or slow, and the work goes on as if it were not there. */
import { isPlatformError } from '../errors.js';
import type { TelemetryPort, TelemetrySpan } from '../ports/telemetry.js';

const nothing = (): void => undefined;
const NO_SPAN: TelemetrySpan = Object.freeze({ setAttributes: nothing, recordError: nothing, end: nothing });

function quietly(run: () => unknown): void {
  try {
    run();
  } catch {
    // Not measured. That is all that may come of it.
  }
}

const safeSpan = (span: TelemetrySpan): TelemetrySpan => ({
  setAttributes: (attributes) => quietly(() => span.setAttributes(attributes)),
  recordError: (error) => quietly(() => span.recordError(error)),
  end: () => quietly(() => span.end()),
});

const made = new WeakSet<TelemetryPort>();

/**
 * Holds an adapter to the promise of its port. Whatever it does, `fn` runs exactly once and at once,
 * and the caller gets what `fn` gives and waits for nothing else.
 */
export function safeTelemetry(port?: TelemetryPort): TelemetryPort {
  if (port && made.has(port)) return port;
  const safe: TelemetryPort = Object.freeze<TelemetryPort>({
    span<T>(name: Parameters<TelemetryPort['span']>[0], attributes: Parameters<TelemetryPort['span']>[1], fn: (span: TelemetrySpan) => Promise<T>): Promise<T> {
      let running: Promise<T> | undefined;
      const once = (span: TelemetrySpan): Promise<T> => (running ??= (async () => fn(safeSpan(span)))());
      quietly(() => void port?.span(name, attributes, once)?.catch(nothing));
      return running ?? once(NO_SPAN);
    },
    start(name, attributes) {
      let span: TelemetrySpan | undefined;
      quietly(() => (span = port?.start(name, attributes)));
      return span ? safeSpan(span) : NO_SPAN;
    },
    counter: (name, value, attributes) => quietly(() => port?.counter(name, value, attributes)),
    histogram: (name, value, attributes) => quietly(() => port?.histogram(name, value, attributes)),
    gauge: (name, value, attributes) => quietly(() => port?.gauge(name, value, attributes)),
    log: (level, event, attributes) => quietly(() => port?.log(level, event, attributes)),
  });
  made.add(safe);
  return safe;
}

const REASON = /^[a-z][a-z0-9_]{0,63}$/;

/** What telemetry and the log may say of an error: the reason the platform gave it, or its code. Its message can hold anything and is not read. */
export function errorTypeOf(error: unknown): string {
  if (!isPlatformError(error)) return 'internal';
  const reason = error.details?.['reason'];
  return typeof reason === 'string' && REASON.test(reason) ? reason : error.code;
}
