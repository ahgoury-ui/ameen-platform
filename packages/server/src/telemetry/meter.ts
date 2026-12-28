/** Counters, gauges and histograms, summed up in the process since it began. The number of series is bounded, for each tenant and in all. */
import { TELEMETRY_METRICS, type MetricName, type MetricRule, type TelemetryAttributeName } from '@ameen/kernel';
import type { Clean, Value } from './attributes.js';
import type { HistogramState, Point } from './encode.js';

/**
 * Series of one metric. What finds no place is counted together in one that says so, as
 * OpenTelemetry asks: one for each tenant, so that none can take the places of the others, and one
 * without a name for the tenants that come when there is no room for more of these.
 */
export interface Places {
  readonly series: number;
  /** Of these, the most for one tenant. */
  readonly perTenant: number;
  /** Series for what found no place, the one without a tenant included. */
  readonly rests: number;
}
const PLACES: Places = Object.freeze({ series: 4000, perTenant: 500, rests: 1000 });
export const MOST_SERIES = PLACES.series + PLACES.rests;
const OVERFLOW = Object.freeze({ 'otel.metric.overflow': true });

interface Series {
  readonly attributes: Readonly<Record<string, Value>>;
  state: number | HistogramState;
}

interface Metric {
  readonly series: Map<string, Series>;
  /** How many of them each tenant has. */
  readonly held: Map<string, number>;
  /** By tenant, and one under no name. */
  readonly rests: Map<string, Series>;
}

export class Meter {
  readonly #metrics = new Map<MetricName, Metric>();
  readonly #places: Places;

  constructor(places: Places = PLACES) {
    this.#places = places;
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
    const { series: all, held, rests } = this.#metric(metric);
    const labels: Clean = { 'ameen.tenant.id': tenant };
    for (const label of rule.labels as readonly TelemetryAttributeName[]) {
      const value = attributes[label];
      if (value !== undefined) labels[label] = value;
    }
    const key = JSON.stringify(labels);
    const known = all.get(key);
    if (known) return known;
    const made = (about: Readonly<Record<string, Value>>): Series => ({ attributes: about, state: rule.kind === 'histogram' ? emptyOf(rule.buckets ?? []) : 0 });
    const own = held.get(tenant) ?? 0;
    if (own < this.#places.perTenant && all.size < this.#places.series) {
      const series = made(labels as Readonly<Record<string, Value>>);
      all.set(key, series);
      held.set(tenant, own + 1);
      return series;
    }
    // No tenant has the empty name.
    const name = rests.has(tenant) || rests.size < this.#places.rests - 1 ? tenant : '';
    const rest = rests.get(name) ?? made(name === '' ? OVERFLOW : { 'ameen.tenant.id': tenant, ...OVERFLOW });
    rests.set(name, rest);
    return rest;
  }

  #metric(name: MetricName): Metric {
    const metric = this.#metrics.get(name) ?? { series: new Map<string, Series>(), held: new Map<string, number>(), rests: new Map<string, Series>() };
    this.#metrics.set(name, metric);
    return metric;
  }

  /** Everything as it stands. */
  points(): readonly Point[] {
    return [...this.#metrics].flatMap(([metric, { series, rests }]) => [...series.values(), ...rests.values()].map(({ attributes, state }) => ({ metric, attributes, state: typeof state === 'number' ? state : { ...state, buckets: [...state.buckets] } })));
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
