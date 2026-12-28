/** Counters, gauges and histograms, summed up in the process since it began. The number of series is bounded. */
import { TELEMETRY_METRICS, type MetricName, type MetricRule, type TelemetryAttributeName } from '@ameen/kernel';
import type { Clean, Value } from './attributes.js';
import type { HistogramState, Point } from './encode.js';

/** Series of one metric. What comes after is counted together in one that says so, as OpenTelemetry asks. */
export const MOST_SERIES = 5000;
const OVERFLOW: Readonly<Record<string, Value>> = Object.freeze({ 'otel.metric.overflow': true });

interface Series {
  readonly attributes: Readonly<Record<string, Value>>;
  state: number | HistogramState;
}

export class Meter {
  readonly #metrics = new Map<MetricName, Map<string, Series>>();
  readonly #most: number;

  constructor(most = MOST_SERIES) {
    this.#most = most;
  }

  /** `value` is added to a counter, set on a gauge and put into a histogram. The labels are those of the metric; anything else is not looked at. */
  record(metric: MetricName, value: number, tenant: string, attributes: Clean): void {
    const rule = TELEMETRY_METRICS[metric] as MetricRule | undefined;
    if (!rule || !Number.isFinite(value) || (value < 0 && rule.kind !== 'gauge')) return;
    const series = this.#series(metric, rule, tenant, attributes);
    if (typeof series.state !== 'number') return put(series.state, rule.buckets ?? [], value);
    series.state = rule.kind === 'gauge' ? value : series.state + value;
  }

  #series(metric: MetricName, rule: MetricRule, tenant: string, attributes: Clean): Series {
    const all = this.#metrics.get(metric) ?? new Map<string, Series>();
    this.#metrics.set(metric, all);
    const labels: Clean = { 'ameen.tenant.id': tenant };
    for (const label of rule.labels as readonly TelemetryAttributeName[]) {
      const value = attributes[label];
      if (value !== undefined) labels[label] = value;
    }
    const key = JSON.stringify(labels);
    const known = all.get(key);
    if (known) return known;
    const full = all.size >= this.#most - 1;
    const name = full ? 'overflow' : key;
    const series = all.get(name) ?? { attributes: full ? OVERFLOW : (labels as Readonly<Record<string, Value>>), state: rule.kind === 'histogram' ? emptyOf(rule.buckets ?? []) : 0 };
    all.set(name, series);
    return series;
  }

  /** Everything as it stands. */
  points(): readonly Point[] {
    return [...this.#metrics].flatMap(([metric, all]) => [...all.values()].map(({ attributes, state }) => ({ metric, attributes, state: typeof state === 'number' ? state : { ...state, buckets: [...state.buckets] } })));
  }
}

const emptyOf = (bounds: readonly number[]): HistogramState => ({ buckets: Array.from({ length: bounds.length + 1 }, () => 0), count: 0, sum: 0, min: Infinity, max: -Infinity });

function put(state: HistogramState, bounds: readonly number[], value: number): void {
  // A bound belongs to the bucket below it.
  const at = bounds.findIndex((bound) => value <= bound);
  const bucket = at === -1 ? bounds.length : at;
  state.buckets[bucket] = (state.buckets[bucket] ?? 0) + 1;
  state.count += 1;
  state.sum += value;
  state.min = Math.min(state.min, value);
  state.max = Math.max(state.max, value);
}
