/** A stand-in for telemetry: keeps every span with the one it is in, and every figure, as the module told them. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { errorTypeOf, type TelemetryAttributes, type TelemetryPort, type TelemetrySpan } from '@ameen/kernel';

export interface ToldSpan {
  readonly name: string;
  readonly inside: ToldSpan | undefined;
  readonly attributes: Record<string, unknown>;
  /** Every failure that was recorded, the first one first. */
  readonly errors: string[];
  ended: number;
}
export interface ToldFigure {
  readonly name: string;
  readonly value: number;
  readonly attributes: Readonly<Record<string, unknown>>;
}
export interface ToldAll {
  readonly port: TelemetryPort;
  readonly spans: ToldSpan[];
  readonly figures: ToldFigure[];
}

const known = (attributes: TelemetryAttributes): Record<string, unknown> => Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== undefined));

export function listener(): ToldAll {
  const spans: ToldSpan[] = [];
  const figures: ToldFigure[] = [];
  const current = new AsyncLocalStorage<ToldSpan>();
  const begin = (name: string, attributes: TelemetryAttributes): { readonly told: ToldSpan; readonly span: TelemetrySpan } => {
    const told: ToldSpan = { name, inside: current.getStore(), attributes: known(attributes), errors: [], ended: 0 };
    spans.push(told);
    return { told, span: { setAttributes: (more) => void Object.assign(told.attributes, known(more)), recordError: (error) => void told.errors.push(errorTypeOf(error)), end: () => void (told.ended += 1) } };
  };
  const figure = (name: string, value: number, attributes: TelemetryAttributes = {}): void => void figures.push({ name, value, attributes: known(attributes) });
  const port: TelemetryPort = {
    async span(name, attributes, fn) {
      const { told, span } = begin(name, attributes);
      return current.run(told, async () => {
        try {
          return await fn(span);
        } catch (error) {
          span.recordError(error);
          throw error;
        } finally {
          span.end();
        }
      });
    },
    start: (name, attributes = {}) => begin(name, attributes).span,
    counter: figure, histogram: figure, gauge: figure, log: () => undefined,
  };
  return { port, spans, figures };
}
