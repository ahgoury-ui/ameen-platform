/**
 * One call over its permitted routes: each route in turn, a bounded number of attempts on each,
 * the budget reserved before an attempt and settled after it, and every attempt recorded.
 *
 * The routes were chosen before; nothing here adds one. Once the caller has received a part of an
 * answer there is no other attempt: a second answer cannot be joined to half of a first.
 */
import { ErrorCodes, isPlatformError, type Clock, type ModelRoute, type ModelUsage, type TelemetryPort, type TenantScope } from '@ameen/kernel';
import type { BudgetBook, Reservation, Spend } from '../budget.js';
import { fail, reasonOf, type Wait } from '../common.js';
import { costOf, minorUnits } from '../money.js';
import type { ProviderUsage } from '../providers/types.js';
import type { GatewayConfig, RouteConfig, RoutedTask } from '../routing/config.js';
import { regionOf, type Rejection } from '../routing/plan.js';
import type { TenantModelSettings } from '../routing/settings.js';
import { usedOf, type Meter, type UsageAnomaly } from './spending.js';
import { traceOf, type UsageLedger, type UsageRecord } from '../usage.js';
import { watchRoute, type RouteWatch } from './watching.js';

/** Writes that failed after an answer was there, or beside a refusal. Neither may change the outcome, so they are counted. */
export interface GatewayHealth {
  readonly auditFailures: number;
  readonly usageFailures: number;
  readonly settlementFailures: number;
}
export type HealthCounters = { -readonly [Key in keyof GatewayHealth]: number };

export interface AttemptDeps {
  readonly config: GatewayConfig;
  readonly budget: BudgetBook;
  readonly usage: UsageLedger;
  readonly clock: Clock;
  readonly wait: Wait;
  /** From 0 up to 1. Spreads repeated attempts. */
  readonly random: () => number;
  readonly health: HealthCounters;
  readonly telemetry?: TelemetryPort;
  /** Told of every attempt that failed, before the next. Never throws. */
  onFailure(scope: TenantScope, task: RoutedTask, route: RouteConfig, error: unknown): Promise<void>;
  /** Told when a provider's count of tokens cannot be right. Never throws. */
  onAnomaly(scope: TenantScope, task: RoutedTask, route: RouteConfig, anomaly: UsageAnomaly): Promise<void>;
}

export interface TokenBound {
  readonly input: number;
  readonly output: number;
}

export interface Job<T> {
  readonly scope: TenantScope;
  readonly task: RoutedTask;
  readonly settings: TenantModelSettings;
  readonly candidates: readonly RouteConfig[];
  readonly rejected: readonly Rejection[];
  readonly trace?: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  /** The most tokens an attempt on this route can use. */
  bound(route: RouteConfig): TokenBound;
  /** An answer that is already there, which costs nothing. */
  cached?(route: RouteConfig): Promise<T | undefined>;
  attempt(route: RouteConfig, meter: Meter): AsyncGenerator<string, T, undefined>;
}

export interface Served<T> {
  readonly value: T;
  readonly usage: ModelUsage;
  readonly route: ModelRoute;
}

/** After these the provider has done no work it would charge for. After anything else the reservation stays. */
const NOT_CHARGED: ReadonlySet<string> = new Set([
  'provider_rate_limited', 'provider_unavailable', 'provider_refused_request', 'destination_refused', 'redirect_refused', 'no_fetcher', 'personal_data_in_request',
]);
const isCharged = (error: unknown): boolean => detail(error, 'sent') !== false && !NOT_CHARGED.has(reasonOf(error)) && !(isPlatformError(error) && error.code === ErrorCodes.CREDENTIAL_MISSING);
const detail = (error: unknown, name: string): unknown => (isPlatformError(error) ? error.details?.[name] : undefined);

const NOTHING: ProviderUsage = Object.freeze({ inputTokens: 0, outputTokens: 0 });

class Run<T> {
  readonly #deps: AttemptDeps;
  readonly #job: Job<T>;
  readonly #rejected: Rejection[];
  readonly #fallback: { route: string; reason: string }[] = [];
  readonly #asked: { route: string }[] = [];
  #lastError: unknown;
  #delivered = false;

  constructor(deps: AttemptDeps, job: Job<T>) {
    this.#deps = deps;
    this.#job = job;
    this.#rejected = [...job.rejected];
  }

  get rejected(): readonly Rejection[] {
    return this.#rejected;
  }

  /** The routes that were asked and gave no answer, each with why. */
  get failures(): readonly { readonly route: string; readonly reason: string }[] {
    return this.#fallback;
  }

  /** Every route whose turn it was, also one that ended the call. */
  get asked(): readonly { readonly route: string }[] {
    return this.#asked;
  }

  async *serve(): AsyncGenerator<string, Served<T>, undefined> {
    for (const [depth, route] of this.#job.candidates.entries()) {
      this.#asked.push({ route: route.id });
      const hit = await this.#job.cached?.(route);
      if (hit !== undefined) {
        await this.#record(route, depth, 'served', NOTHING, { cached: true, startedAt: this.#deps.clock.now() });
        return { value: hit, usage: this.#usageOf(route, NOTHING), route: this.#routeOf(route, depth, true) };
      }
      const watch = watchRoute(this.#deps.telemetry, this.#deps.config, this.#job.task, route, depth);
      try {
        const served = yield* this.#onRoute(route, depth, watch);
        if (served) return served;
        watch.failed(this.#lastError);
      } catch (error) {
        watch.failed(error);
        throw error;
      } finally {
        watch.end();
      }
    }
    throw this.#refusal();
  }

  /** The attempts on one route. `undefined`: the next route may be tried. */
  async *#onRoute(route: RouteConfig, depth: number, watch: RouteWatch): AsyncGenerator<string, Served<T> | undefined, undefined> {
    const { limits } = this.#deps.config;
    for (let attempt = 1; ; attempt += 1) {
      const reservation = await this.#reserve(route);
      if (typeof reservation === 'string') {
        this.#rejected.push({ route: route.id, reason: reservation });
        this.#fallback.push({ route: route.id, reason: reservation });
        return undefined;
      }
      try {
        watch.attempt();
        return yield* this.#attempt(route, depth, reservation, watch);
      } catch (error) {
        this.#lastError = error;
        await this.#deps.onFailure(this.#job.scope, this.#job.task, route, error);
        if (this.#delivered || this.#job.signal.aborted || reasonOf(error) === 'personal_data_in_request') throw error;
        const pause = detail(error, 'transient') === true && attempt < limits.attempts ? this.#pause(error, attempt) : undefined;
        if (pause === undefined) {
          this.#fallback.push({ route: route.id, reason: reasonOf(error) });
          return undefined;
        }
        await this.#deps.wait(pause, this.#job.signal);
        if (this.#job.signal.aborted) throw fail(ErrorCodes.TIMEOUT, 'aborted');
      }
    }
  }

  /** How long to wait before the next attempt on the same route; `undefined` when that is longer than the call should wait. */
  #pause(error: unknown, attempt: number): number | undefined {
    const { backoffMs, maxBackoffMs } = this.#deps.config.limits;
    const asked = detail(error, 'retryAfterMs');
    if (typeof asked === 'number') return asked > maxBackoffMs ? undefined : asked;
    const longest = Math.min(maxBackoffMs, backoffMs * 2 ** (attempt - 1));
    return Math.round(longest / 2 + (longest / 2) * this.#deps.random());
  }

  async #reserve(route: RouteConfig): Promise<Reservation | 'budget' | 'no_price'> {
    const { budgets } = this.#job.settings;
    const limitsCost = budgets !== 'unlimited' && (budgets.daily?.cost !== undefined || budgets.monthly?.cost !== undefined);
    if (limitsCost && !route.price) return 'no_price';
    const { input, output } = this.#job.bound(route);
    return (await this.#deps.budget.reserve(this.#job.scope, budgets, this.#spendOf(route, { inputTokens: input, outputTokens: output }))) ?? 'budget';
  }

  #spendOf(route: RouteConfig, usage: ProviderUsage): Spend {
    return { tokens: usage.inputTokens + usage.outputTokens, cost: route.price ? costOf(route.price, usage) : '0' };
  }

  async *#attempt(route: RouteConfig, depth: number, reservation: Reservation, watch: RouteWatch): AsyncGenerator<string, Served<T>, undefined> {
    const startedAt = this.#deps.clock.now();
    const meter: Meter = {};
    const bound = this.#job.bound(route);
    const most: ProviderUsage = { inputTokens: bound.input, outputTokens: bound.output };
    // Where the caller stops reading, neither line below that sets it is reached.
    let ended: { outcome: UsageRecord['outcome']; failure?: string; used?: ProviderUsage } = { outcome: 'abandoned' };
    try {
      const steps = this.#job.attempt(route, meter);
      for (let begun = false; ; begun = true) {
        const step = await this.#next(steps, begun);
        if (step.done) {
          ended = { outcome: 'served' };
          return { value: step.value, usage: this.#usageOf(route, usedOf(meter, most).known ?? most), route: this.#routeOf(route, depth, false) };
        }
        this.#delivered = true;
        let resumed = false;
        try {
          yield step.value;
          resumed = true;
        } finally {
          if (!resumed) await steps.return(undefined as never).catch(() => undefined);
        }
      }
    } catch (error) {
      ended = { outcome: this.#job.signal.aborted ? 'abandoned' : 'failed', failure: reasonOf(error), ...(isCharged(error) ? {} : { used: NOTHING }) };
      throw error;
    } finally {
      const { known, anomaly } = usedOf(meter, most);
      const used = known ?? (anomaly ? undefined : ended.used);
      if (anomaly) await this.#deps.onAnomaly(this.#job.scope, this.#job.task, route, anomaly);
      if (used) await this.#settle(reservation, this.#spendOf(route, used));
      await this.#record(route, depth, ended.outcome, used ?? most, { watch, startedAt, estimated: used === undefined, ...(anomaly ? { anomaly } : {}), ...(ended.failure === undefined ? {} : { failure: ended.failure }) });
    }
  }

  async #next(steps: AsyncGenerator<string, T, undefined>, begun: boolean): Promise<IteratorResult<string, T>> {
    if (this.#job.signal.aborted) {
      await steps.return(undefined as never);
      throw fail(ErrorCodes.TIMEOUT, 'aborted', begun ? {} : { sent: false });
    }
    return steps.next();
  }

  /** A reservation that cannot be replaced stays as it is, which counts more than was used, never less. */
  async #settle(reservation: Reservation, used: Spend): Promise<void> {
    await this.#deps.budget.settle(this.#job.scope, reservation, used).catch(() => {
      this.#deps.health.settlementFailures += 1;
    });
  }

  async #record(route: RouteConfig, depth: number, outcome: UsageRecord['outcome'], usage: ProviderUsage, extra: { watch?: RouteWatch; startedAt: number; estimated?: boolean; cached?: boolean; failure?: string; anomaly?: UsageAnomaly }): Promise<void> {
    const { config, clock, health } = this.#deps;
    const { startedAt, estimated = false, cached = false, failure, anomaly } = extra;
    const record: UsageRecord = {
      task: this.#job.task, route: route.id, provider: route.provider, model: route.model, outcome,
      inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, estimated,
      ...(route.price ? { cost: costOf(route.price, usage), currency: config.currency.code } : {}),
      latencyMs: Math.max(0, clock.now() - startedAt), cached, fallbackDepth: depth, fallback: [...this.#fallback],
      ...(failure === undefined ? {} : { failure }),
      ...(anomaly === undefined ? {} : { anomaly }),
      trace: traceOf(this.#job.trace),
    };
    extra.watch?.used(record, usage);
    await this.#deps.usage.record(this.#job.scope, record).catch(() => {
      health.usageFailures += 1;
    });
  }

  #usageOf(route: RouteConfig, usage: ProviderUsage): ModelUsage {
    const { code, minorDigits } = this.#deps.config.currency;
    return { ...usage, ...(route.price ? { cost: { amount: minorUnits(costOf(route.price, usage), minorDigits), currency: code } } : {}) };
  }

  #routeOf(route: RouteConfig, fallbackDepth: number, cached: boolean): ModelRoute {
    const region = regionOf(this.#deps.config, route);
    return { providerRef: route.provider, modelRef: route.id, ...(region === undefined ? {} : { region }), fallbackDepth, cached };
  }

  /** Every route was tried or left out. What a provider last answered is more useful than a budget that ended beside it. */
  #refusal(): unknown {
    if (this.#lastError !== undefined) return this.#lastError;
    if (this.#rejected.some((rejection) => rejection.reason === 'budget')) return fail(ErrorCodes.BUDGET_EXHAUSTED, 'budget');
    return fail(ErrorCodes.UNAVAILABLE, 'no_price');
  }
}

export function startRun<T>(deps: AttemptDeps, job: Job<T>): { readonly rejected: readonly Rejection[]; readonly failures: readonly { readonly route: string; readonly reason: string }[]; readonly asked: readonly { readonly route: string }[]; serve(): AsyncGenerator<string, Served<T>, undefined> } {
  return new Run(deps, job);
}
