/**
 * The gateway: the kernel's `ModelPort` over the operator's routes. Each call passes the same
 * steps whatever its kind: who asks, what is allowed, what may leave, and then the attempts. A step
 * that cannot be done refuses the call, with a record of it.
 */
import {
  ErrorCodes,
  PlatformError,
  bindTenantIterable,
  createIdGenerator,
  cryptoRegistry,
  currentTenant,
  isPlatformError,
  systemClock,
  tenantIdOf,
  type AuditLedgerPort,
  type Clock,
  type CryptoRegistry,
  type EmbeddingRequest,
  type EmbeddingResponse,
  type IdGenerator,
  type IdentityPort,
  type JsonObject,
  type ModelPort,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type StoragePort,
  type TelemetryPort,
  type Tenant,
  type TenantScope,
} from '@ameen/kernel';
import { createBackends, type GatewaySecrets } from './backends.js';
import { createBudgetBook, type Spent } from './budget.js';
import { createResponseCache, type ResponseCache } from './cache.js';
import { startRun, type AttemptDeps, type GatewayHealth, type HealthCounters, type Job, type Served } from './call/attempts.js';
import { Beside, type FinishedCall } from './call/beside.js';
import { ChatWork } from './call/chat.js';
import { checkEmbedding, checkRequest } from './call/check.js';
import { Deadline } from './call/deadline.js';
import { embedWork, sameModel } from './call/embed.js';
import { PreparedCall, type FinishedAnswer } from './call/prepare.js';
import { watchCall, type CallWatch } from './call/watching.js';
import { Breather, GATEWAY, createOutside, fail, iso, reasonOf, runtimeGiveWay, runtimeWait, type GiveWay, type Outside, type Wait } from './common.js';
import type { Fetcher } from './outbound/guard.js';
import type { Backend } from './providers/backend.js';
import type { MockScript } from './providers/mock.js';
import { ROUTED_TASKS, type GatewayConfig, type RouteConfig, type RoutedTask } from './routing/config.js';
import { nothingLeft, planRoutes, type Needs, type Plan, type Rejection } from './routing/plan.js';
import type { Rollout, RolloutView } from './routing/rollout.js';
import { createSettings, type ModelSettings, type TenantModelSettings } from './routing/settings.js';
import { createUsageLedger, type UsageLedger } from './usage.js';

export interface GatewayOptions {
  readonly config: GatewayConfig;
  readonly storage: Pick<StoragePort, 'kv' | 'documents' | 'events'>;
  readonly ledger: Pick<AuditLedgerPort, 'append' | 'appendPlatform'>;
  readonly identity: Pick<IdentityPort, 'authorize'>;
  /** Needed when a provider has a credential. */
  readonly secrets?: GatewaySecrets;
  /** The way to the network. Without it only the mock answers. */
  readonly fetcher?: Fetcher;
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  readonly crypto?: CryptoRegistry;
  readonly wait?: Wait;
  /** Called between the parts of a large call, so that others get their turn. */
  readonly giveWay?: GiveWay;
  readonly random?: () => number;
  /** Which routes are in service while models change. Without it every route of the configuration is. */
  readonly rollout?: Rollout;
  /** Decides what the mock answers, for tests and demonstrations. */
  readonly mock?: MockScript;
  readonly telemetry?: TelemetryPort;
}

export interface ModelGateway {
  readonly model: ModelPort;
  readonly settings: ModelSettings;
  readonly usage: UsageLedger;
  /** What the tenant has spent today and this month, running calls included. */
  spent(scope: TenantScope): Promise<Spent>;
  health(): GatewayHealth;
  /** When nothing runs any more beside the calls that were served. */
  settled(): Promise<void>;
}

interface Admitted {
  readonly tenant: Tenant;
  readonly settings: TenantModelSettings;
  readonly plan: Plan;
  readonly view?: RolloutView;
}

interface Parts extends AttemptDeps {
  readonly settings: ModelSettings;
  readonly backends: ReadonlyMap<string, Backend>;
  readonly cache: ResponseCache;
  readonly ids: IdGenerator;
  readonly ledger: GatewayOptions['ledger'];
  readonly outside: Outside;
  readonly giveWay: GiveWay;
  readonly rollout?: Rollout;
  readonly beside: Beside;
}

/** What a call of any kind brings with it. */
interface Asked<T> {
  readonly scope: TenantScope;
  readonly task: RoutedTask;
  readonly request: Pick<ModelRequest, 'timeoutMs' | 'signal' | 'trace' | 'session'>;
  readonly needs: Needs;
  readonly stop?: AbortSignal;
  check(): void;
  after?(admitted: Admitted, ended: Pick<FinishedCall, 'startedAt' | 'failures'> & { readonly served?: Served<T> }): void;
  work(admitted: Admitted, signal: AbortSignal): Promise<Pick<Job<T>, 'bound' | 'cached' | 'attempt'> & { readonly candidates?: readonly RouteConfig[] }>;
}

const NEEDS_NOTHING: Needs = Object.freeze({ tools: false, forcedTools: false, schema: false, stops: 0, outputWithTools: false });

function needsOf(request: ModelRequest): Needs {
  const tools = (request.tools?.length ?? 0) > 0;
  const stops = request.stop?.length ?? 0;
  return { tools, stops, outputWithTools: tools && request.output !== undefined, forcedTools: tools && (request.toolChoice === 'required' || typeof request.toolChoice === 'object'), schema: request.output !== undefined };
}

/** Anonymised unless the tenant's record says plainly that it need not be. */
const anonymises = (tenant: Tenant): boolean => (tenant.privacy as Tenant['privacy'] | undefined)?.anonymiseModelInput !== false;

class Gateway implements ModelPort {
  readonly #parts: Parts;

  constructor(parts: Parts) {
    this.#parts = parts;
  }

  /** Records what was refused. The refusal stands whether or not that worked. */
  async #audit(scope: TenantScope, type: string, task: string, data: JsonObject): Promise<void> {
    const { ledger, outside, health, clock } = this.#parts;
    const entry = { type, actor: GATEWAY, subject: `model:${task}`, data: { task, ...data }, occurredAt: iso(clock.now()) };
    try {
      // A call without a tenant of its own has no ledger but the platform's.
      if (data['reason'] === ErrorCodes.TENANT_MISSING || data['reason'] === ErrorCodes.TENANT_SCOPE_VIOLATION) await outside((platform) => ledger.appendPlatform(platform, entry));
      else await ledger.append(scope, entry);
    } catch {
      health.auditFailures += 1;
    }
  }

  async #refused(scope: TenantScope, task: string, error: unknown, rejected: readonly Rejection[]): Promise<PlatformError> {
    const known = isPlatformError(error) ? error : new PlatformError(ErrorCodes.INTERNAL, 'model gateway: internal');
    await this.#audit(scope, 'model.refused', task, { reason: reasonOf(known), code: known.code, rejected: rejected.map(({ route, reason }) => ({ route, reason })) });
    return known;
  }

  async #admit(scope: TenantScope, task: RoutedTask, needs: Needs, session: ModelRequest['session']): Promise<Admitted> {
    const tenant = currentTenant();
    if (tenant.status === 'suspended' || tenant.status === 'deleted') throw fail(ErrorCodes.POLICY_DENIED, 'tenant_inactive');
    const { settings } = await this.#parts.settings.get(scope).catch(() => {
      throw fail(ErrorCodes.UNAVAILABLE, 'settings_unavailable');
    });
    // What a passage was found with stays what new ones are found with: embeddings are not changed this way.
    const view = task === 'embed' ? undefined : await this.#parts.rollout?.view(tenant, session).catch(() => {
      throw fail(ErrorCodes.UNAVAILABLE, 'routes_in_service_unknown');
    });
    return { tenant, settings, plan: planRoutes(this.#parts.config, task, tenant, settings, needs, view), ...(view ? { view } : {}) };
  }

  /** A call of any kind, counted however it ends. */
  async *#serve<T>(input: Asked<T>): AsyncGenerator<string, Served<T>, undefined> {
    const watch = watchCall(this.#parts.telemetry, this.#parts.config, input.task);
    try {
      const served = yield* this.#answer(input, watch);
      watch.served(served.route);
      return served;
    } finally {
      watch.end();
    }
  }

  /** From the first check to the answer. */
  async *#answer<T>(input: Asked<T>, watch: CallWatch): AsyncGenerator<string, Served<T>, undefined> {
    const { scope, task, request } = input;
    const { limits } = this.#parts.config;
    let rejected: readonly Rejection[] = [];
    let deadline: Deadline | undefined;
    try {
      tenantIdOf(scope);
      currentTenant();
      input.check();
      const ms = Math.min(request.timeoutMs ?? limits.callTimeoutMs, limits.callTimeoutMs);
      deadline = new Deadline(this.#parts.wait, ms, [request.signal, input.stop].filter((signal) => signal !== undefined));
      const admitted = await this.#admit(scope, task, input.needs, request.session);
      rejected = admitted.plan.rejected;
      if (admitted.plan.candidates.length === 0) throw nothingLeft(admitted.plan);
      const work = await input.work(admitted, deadline.signal);
      const run = startRun<T>(this.#parts, {
        scope, task, settings: admitted.settings, candidates: work.candidates ?? admitted.plan.candidates, rejected, signal: deadline.signal,
        ...(request.trace ? { trace: request.trace } : {}),
        bound: (route) => work.bound(route),
        cached: async (route) => work.cached?.(route),
        attempt: (route, meter) => work.attempt(route, meter),
      });
      const startedAt = this.#parts.clock.now();
      let served: Served<T> | undefined;
      try {
        return (served = yield* run.serve());
      } finally {
        rejected = run.rejected;
        watch.tried(run.asked);
        // A call that was given up says nothing about the model.
        if (!deadline.abandoned) input.after?.(admitted, { startedAt, failures: run.failures, ...(served ? { served } : {}) });
      }
    } catch (error) {
      if (deadline?.abandoned) throw deadline.explain(error);
      watch.failed(deadline?.explain(error) ?? error);
      throw await this.#refused(scope, ROUTED_TASKS.includes(task) ? task : 'unknown', deadline?.explain(error) ?? error, rejected);
    } finally {
      deadline?.end();
    }
  }

  #chat(scope: TenantScope, request: ModelRequest, streaming: boolean, stop?: AbortSignal): AsyncGenerator<string, Served<FinishedAnswer>, undefined> {
    const { config, backends, cache, ids } = this.#parts;
    return this.#serve<FinishedAnswer>({
      scope, task: request.task, request, needs: needsOf(request), ...(stop ? { stop } : {}),
      check: () => checkRequest(request, config.limits.maxRequestBytes),
      after: ({ view, tenant, settings }, ended) => view && this.#parts.beside.after({ view, tenant, settings, request, needs: needsOf(request), ...ended }),
      work: async ({ tenant, settings }, signal) => new ChatWork({ scope, request, prepared: await PreparedCall.prepare(request, anonymises(tenant) ? { personalFields: settings.personalFields ?? [] } : undefined, new Breather(this.#parts.giveWay)), settings, config, backends, cache, newId: () => ids.next('call'), signal, streaming }),
    });
  }

  async generate(scope: TenantScope, request: ModelRequest): Promise<ModelResponse> {
    return responseOf(await drained(this.#chat(scope, request, false)));
  }

  stream(scope: TenantScope, request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const stop = new AbortController();
    const events = eventsOf(this.#chat(scope, request, true, stop.signal), request.output !== undefined);
    // Whoever stops reading may do so while a part is awaited. The call is then ended, not waited for.
    const iterator: AsyncIterableIterator<ModelStreamEvent> = {
      next: () => events.next(),
      return: () => {
        stop.abort();
        return events.return(undefined);
      },
      throw: (error) => {
        stop.abort();
        return events.throw(error);
      },
      [Symbol.asyncIterator]: () => iterator,
    };
    return bindTenantIterable(iterator);
  }

  async embed(scope: TenantScope, request: EmbeddingRequest): Promise<EmbeddingResponse> {
    const { config, backends } = this.#parts;
    const { value, usage, route } = await drained(
      this.#serve<EmbeddingResponse['vectors']>({
        scope, task: 'embed', request, needs: NEEDS_NOTHING,
        check: () => checkEmbedding(request, config.limits.maxRequestBytes),
        work: async ({ tenant, plan }, signal) => ({ ...(await embedWork({ request, anonymise: anonymises(tenant), config, backends, signal, breather: new Breather(this.#parts.giveWay) })), candidates: sameModel(plan.candidates) }),
      }),
    );
    return { vectors: value, usage, route };
  }
}

async function drained<T>(steps: AsyncGenerator<string, T, undefined>): Promise<T> {
  for (;;) {
    const step = await steps.next();
    if (step.done) return step.value;
  }
}

const responseOf = ({ value, usage, route }: Served<FinishedAnswer>): ModelResponse => ({ ...value, usage, route });

async function* eventsOf(steps: AsyncGenerator<string, Served<FinishedAnswer>, undefined>, structured: boolean): AsyncGenerator<ModelStreamEvent, undefined, undefined> {
  const served = yield* textsOf(steps);
  const response = responseOf(served);
  if (response.route.cached && !structured && response.content !== '') yield { kind: 'text_delta', text: response.content };
  for (const toolCall of response.toolCalls) yield { kind: 'tool_call', toolCall };
  yield { kind: 'done', response };
  return undefined;
}

async function* textsOf<T>(steps: AsyncGenerator<string, T, undefined>): AsyncGenerator<ModelStreamEvent, T, undefined> {
  let finished = false;
  try {
    for (;;) {
      const step = await steps.next();
      finished = step.done === true;
      if (step.done) return step.value;
      yield { kind: 'text_delta', text: step.value };
    }
  } finally {
    if (!finished) await steps.return(undefined as never).catch(() => undefined);
  }
}

function randomOf(crypto: CryptoRegistry): () => number {
  return () => new DataView(Uint8Array.from(crypto.randomBytes(4)).buffer).getUint32(0) / 2 ** 32;
}

/** Everything the gateway offers, over one storage port, one ledger and one identity port. Called by the composition root, outside any tenant's flow. */
export function createModelGateway(options: GatewayOptions): ModelGateway {
  const { config, storage, ledger, clock = systemClock, crypto = cryptoRegistry, wait = runtimeWait } = options;
  const outside = createOutside();
  const settings = createSettings({ storage, ledger, identity: options.identity, clock }, (tenant) => (Object.hasOwn(config.tenants, tenant) ? config.tenants[tenant] : undefined) ?? config.defaults);
  const budget = createBudgetBook({ kv: storage.kv, clock });
  const usage = createUsageLedger({ events: storage.events, clock });
  const health: HealthCounters = { auditFailures: 0, usageFailures: 0, settlementFailures: 0 };
  const shared = {
    config, settings, budget, usage, clock, wait, ledger, outside, health, giveWay: options.giveWay ?? runtimeGiveWay, ...(options.rollout ? { rollout: options.rollout } : {}), ...(options.telemetry ? { telemetry: options.telemetry } : {}),
    backends: createBackends(config, { fetcher: options.fetcher, secrets: options.secrets, outside, wait, ...(options.mock ? { mock: options.mock } : {}) }),
    cache: createResponseCache({ kv: storage.kv, crypto }),
    ids: options.ids ?? createIdGenerator({ clock }),
    random: options.random ?? randomOf(crypto),
    async onAnomaly(scope: TenantScope, task: RoutedTask, route: RouteConfig, anomaly: string) {
      const entry = { type: 'model.usage_anomaly', actor: GATEWAY, subject: `model.route:${route.id}`, data: { task, route: route.id, provider: route.provider, anomaly }, occurredAt: iso(clock.now()) };
      await ledger.append(scope, entry).catch(() => {
        health.auditFailures += 1;
      });
    },
    async onFailure(scope: TenantScope, task: RoutedTask, route: RouteConfig, error: unknown) {
      if (!isPlatformError(error) || error.code !== ErrorCodes.CREDENTIAL_MISSING) return;
      const entry = { type: 'model.credential_missing', actor: GATEWAY, subject: `model.route:${route.id}`, data: { task, route: route.id, provider: route.provider, reason: reasonOf(error) }, occurredAt: iso(clock.now()) };
      await ledger.append(scope, entry).catch(() => {
        health.auditFailures += 1;
      });
    },
  };
  const beside = new Beside({ ...shared, newId: () => shared.ids.next('call') });
  const model = new Gateway({ ...shared, beside });
  return { model, settings, usage, settled: () => beside.settled(), spent: async (scope) => budget.spent(scope, (await settings.get(scope)).settings.budgets), health: () => ({ ...health }) };
}
