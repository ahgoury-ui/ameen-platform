/**
 * What happens beside a call while a new model is brought in. A sample is told to whoever counts
 * them. A shadow call asks the new model the same, after the customer's answer was given: nobody
 * waits for it, its answer goes nowhere, no tool it names is run, and it is paid from the
 * platform's account and not from the tenant's.
 */
import { ErrorCodes, canonicalJson, isPlatformError, type ModelRequest, type Tenant } from '@ameen/kernel';
import type { ResponseCache } from '../cache.js';
import { Breather, reasonOf, type GiveWay, type Outside, type Wait } from '../common.js';
import type { Backend } from '../providers/backend.js';
import { rejectionOf, type Needs } from '../routing/plan.js';
import type { Rollout, RolloutView } from '../routing/rollout.js';
import type { TenantModelSettings } from '../routing/settings.js';
import { startRun, type AttemptDeps, type Served } from './attempts.js';
import { ChatWork } from './chat.js';
import { Deadline } from './deadline.js';
import { PreparedCall, type FinishedAnswer } from './prepare.js';

/** At most so many shadow calls at once in a process. Another is left out, not queued. */
const AT_ONCE = 4;
/** Failures that say nothing about the model: the call could not be paid, or was not fit to be sent. */
const NOT_THE_MODEL: ReadonlySet<string> = new Set(['budget', 'no_price', 'personal_data_in_request']);

export interface BesideDeps extends AttemptDeps {
  readonly rollout?: Rollout;
  readonly backends: ReadonlyMap<string, Backend>;
  readonly cache: ResponseCache;
  readonly outside: Outside;
  readonly giveWay: GiveWay;
  readonly wait: Wait;
  readonly newId: () => string;
}

export interface FinishedCall {
  readonly view: RolloutView;
  readonly tenant: Tenant;
  readonly settings: TenantModelSettings;
  readonly request: ModelRequest;
  readonly needs: Needs;
  readonly startedAt: number;
  /** The answer that was given, when there was one. */
  readonly served?: Served<FinishedAnswer>;
  readonly failures: readonly { readonly route: string; readonly reason: string }[];
}

/** Whether two answers decide the same: the same form filled the same way, or the same tools. Two texts are not compared. */
export function agree(request: Pick<ModelRequest, 'output'>, a: FinishedAnswer, b: FinishedAnswer): boolean {
  if (request.output) return a.structured !== undefined && b.structured !== undefined && canonicalJson(a.structured) === canonicalJson(b.structured);
  const tools = ({ toolCalls }: FinishedAnswer): string => toolCalls.map(({ name }) => name).sort().join('\n');
  return tools(a) === tools(b) && (a.content.trim() === '') === (b.content.trim() === '');
}

/** An answer that says and decides nothing. A model that refuses at its provider gives such. */
const isEmpty = ({ content, toolCalls, structured, finishReason }: FinishedAnswer): boolean => finishReason === 'filtered' || (content.trim() === '' && toolCalls.length === 0 && structured === undefined);

export class Beside {
  readonly #deps: BesideDeps;
  readonly #running = new Set<Promise<void>>();

  constructor(deps: BesideDeps) {
    this.#deps = deps;
  }

  /** Called when a call has ended, however it ended. Takes no time of whoever called. */
  after(call: FinishedCall): void {
    const { sample } = call.view;
    const { rollout, clock } = this.#deps;
    if (!rollout) return;
    if (sample) {
      const failure = call.failures.find(({ route }) => route === sample.route);
      const answered = call.served?.route.modelRef === sample.route;
      // An answer that was kept from before is no work of the model now.
      const counts = failure ? !NOT_THE_MODEL.has(failure.reason) : answered && call.served?.route.cached === false;
      if (counts) rollout.note({ rollout: sample.rollout, arm: sample.arm, tenant: call.tenant.id, failed: failure !== undefined, latencyMs: Math.max(0, clock.now() - call.startedAt), empty: !failure && call.served !== undefined && isEmpty(call.served.value) });
    }
    this.#shadow(rollout, call);
  }

  #shadow(rollout: Rollout, call: FinishedCall): void {
    const { config } = this.#deps;
    const { view: { shadow }, served, tenant, settings, needs } = call;
    const route = shadow && config.routes.find(({ id }) => id === shadow.route);
    if (!shadow || !route || !served || served.route.modelRef !== shadow.beside || served.route.cached || this.#running.size >= AT_ONCE) return;
    // What may not go to a route for this tenant does not go there in the shadow either.
    if (rejectionOf(config, route, tenant, settings, needs)) return;
    const run = this.#deps.outside(() => this.#ask(rollout, call, served.value)).catch(() => undefined).finally(() => void this.#running.delete(run));
    this.#running.add(run);
  }

  async #ask(rollout: Rollout, { view, request, settings, tenant }: FinishedCall, answer: FinishedAnswer): Promise<void> {
    const { config, backends, cache, clock, giveWay, wait, newId } = this.#deps;
    const { shadow } = view;
    const route = config.routes.find(({ id }) => id === shadow?.route);
    if (!shadow || !route) return;
    // The customer's answer goes first, and everything else that waits.
    await giveWay();
    const deadline = new Deadline(wait, config.limits.callTimeoutMs, []);
    const startedAt = clock.now();
    const { signal: _theirs, ...asked } = request;
    // Limits on the answer are the tenant's; the account is the platform's. Always without personal data, whatever the tenant said about the model it knows.
    const own: TenantModelSettings = { ...settings, allowedRoutes: [route.id], budgets: { daily: shadow.daily }, cache: false };
    try {
      const prepared = await PreparedCall.prepare(asked, { personalFields: settings.personalFields ?? [] }, new Breather(giveWay));
      const work = new ChatWork({ scope: shadow.account, request: asked, prepared, settings: own, config, backends, cache, newId, signal: deadline.signal, streaming: false });
      const run = startRun<FinishedAnswer>(this.#deps, {
        scope: shadow.account, task: request.task, settings: own, candidates: [route], rejected: [], signal: deadline.signal, trace: { shadow: shadow.rollout },
        bound: (one) => work.bound(one), attempt: (one, meter) => work.attempt(one, meter),
      });
      const found = await last(run.serve());
      rollout.note({ rollout: shadow.rollout, arm: 'shadow', tenant: tenant.id, failed: false, latencyMs: Math.max(0, clock.now() - startedAt), empty: isEmpty(found.value), agreed: agree(request, answer, found.value) });
    } catch (error) {
      if (NOT_THE_MODEL.has(reasonOf(error)) || (isPlatformError(error) && error.code === ErrorCodes.BUDGET_EXHAUSTED)) return;
      rollout.note({ rollout: shadow.rollout, arm: 'shadow', tenant: tenant.id, failed: true, latencyMs: Math.max(0, clock.now() - startedAt), agreed: false });
    } finally {
      deadline.end();
    }
  }

  /** When no shadow call is under way any more. */
  async settled(): Promise<void> {
    while (this.#running.size > 0) await Promise.all(this.#running);
  }
}

async function last<T>(steps: AsyncGenerator<string, T, undefined>): Promise<T> {
  for (;;) {
    const step = await steps.next();
    if (step.done) return step.value;
  }
}
