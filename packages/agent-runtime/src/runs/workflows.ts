/**
 * The runs of a tenant's workflows, as the rest of the platform reaches them: begun and stepped in
 * a turn, looked at by the worker, decided on and ended by staff. Decision 0122.
 */
import { ErrorCodes, PlatformError, autonomyCeiling, isPlatformError, type ActorRef, type CryptoRegistry, type JsonObject, type Principal, type Tenant, type TenantScope } from '@ameen/kernel';
import type { Cases } from '../cases/cases.js';
import { withdrawForRun } from '../gate.js';
import { say } from '../messages.js';
import { loadPackView, type PackView } from '../pack-view.js';
import type { Switches } from '../switches.js';
import { localized } from '../text.js';
import type { Caller, RuntimeLimits, RuntimeMode, RuntimeOptions } from '../types.js';
import { decisionOf } from './approval.js';
import { endState, withSaid } from './moves.js';
import { RunLost, type Held, type RunStore } from './store.js';
import { BOUNDS, type RunRecord } from './types.js';
import { detailOf, queryOf, viewOf, type RunDetail, type RunListOptions, type RunView } from './view.js';
import { Walk } from './walk.js';

export const DECIDE_PERMISSION = 'actions.confirm';
export const HANDLE_PERMISSION = 'conversations.handle';

export interface WorkflowDeps {
  readonly options: RuntimeOptions;
  readonly limits: RuntimeLimits;
  readonly runs: RunStore;
  readonly switches: Switches;
  readonly crypto: CryptoRegistry;
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
  readonly tenantOf: (scope: TenantScope) => Promise<Tenant>;
  readonly cases: Cases;
}

export interface RunPage {
  readonly items: readonly RunView[];
  readonly cursor?: string;
}
export interface ByStaff {
  readonly principal: Principal;
}
export interface DecideInput extends ByStaff {
  /** Of what was shown: the action with its values. */
  readonly digest: string;
  readonly accepted: boolean;
}

/** What staff may do about the runs, and the worker. */
export interface WorkflowRuns {
  /** Looks at a run and brings it on as far as it goes with nobody there. `gone`: it ended or is no more; `nothing`: its time has not come. */
  look(scope: TenantScope, job: { readonly runId: string; /** The time the job is for, as it was queued with. */ readonly at?: number }): Promise<'done' | 'nothing' | 'busy' | 'gone'>;
  /** The runs of a tenant, a page at a time. Who may see them is asked before this is called. */
  list(scope: TenantScope, options?: RunListOptions): Promise<RunPage>;
  get(scope: TenantScope, runId: string): Promise<RunDetail>;
  /** A member of staff says yes or no to what an approval covers. */
  decide(scope: TenantScope, runId: string, input: DecideInput): Promise<void>;
  /** A member of staff reports that something happened that the run waits for, or will. */
  report(scope: TenantScope, runId: string, input: ByStaff & { readonly event: string }): Promise<void>;
  /** A member of staff ends a run. Nothing that was carried out is called back. */
  end(scope: TenantScope, runId: string, input: ByStaff & { readonly reason: string }): Promise<void>;
}

const fail = (code: ErrorCodes, reason: string): PlatformError => new PlatformError(code, `runtime: ${reason}`, { details: { reason } });
type ErrorCodes = (typeof ErrorCodes)[keyof typeof ErrorCodes];
/** Everyone a caller counts as: themselves, and the person behind them. */
export const personsOf = ({ id, responsible }: Pick<Principal, 'id' | 'responsible'>): string[] => (responsible === undefined ? [id] : [id, responsible.id]);
const actorOf = ({ kind, id }: Principal): ActorRef => ({ kind, id });

/** For a tenant whose packs cannot be served any more: nothing is offered. */
const NOTHING: PackView = { agents: [], rules: [], tools: new Map(), actions: new Map(), ceiling: 'L0', disclosures: [], retention: {}, rulebook: [], flows: [], patterns: [], home: () => undefined };

export class Workflows implements WorkflowRuns {
  readonly #deps: WorkflowDeps;

  constructor(deps: WorkflowDeps) {
    this.#deps = deps;
  }

  /** The packs as they are now. Where they cannot be served because the pack of the run is no longer installed, that is an answer; where nobody answers, it is none. */
  async #view(scope: TenantScope, record: RunRecord): Promise<PackView> {
    const { packs } = this.#deps.options;
    try {
      return await loadPackView(packs, scope);
    } catch (error) {
      if ((await packs.packs(scope)).some(({ id }) => id === record.flow.pack)) throw error;
      return NOTHING;
    }
  }

  /** On whose behalf a run asks with nobody there: the customer is known, and is not signed in. */
  async #alone(scope: TenantScope, tenant: Tenant, held: Held): Promise<Caller> {
    const { options, limits, switches, now } = this.#deps;
    const { record, stamp } = held;
    const view = await this.#view(scope, record);
    const modeNow = (): Promise<RuntimeMode> => switches.mode(scope).catch((): RuntimeMode => 'stopped');
    const caller = {
      options, limits, scope, tenant, view, modeNow, now, noModel: true, nobodyThere: true as const, mode: await modeNow(), ceiling: autonomyCeiling(tenant.autonomyCeiling, view.ceiling), ...(stamp === undefined ? {} : { erasureStamp: stamp }),
      turnId: record.id, request: { customer: { id: record.customerId, authLevel: 'identified' as const }, channel: { kind: 'workflow' }, sessionId: record.id },
      // Nobody waits for an answer. A step has the time a turn has, and the next one has it again.
      get attemptAt() { return now(); },
    };
    return caller;
  }

  async look(scope: TenantScope, { runId, at }: { readonly runId: string; readonly at?: number }): Promise<'done' | 'nothing' | 'busy' | 'gone'> {
    const { runs, now, crypto } = this.#deps;
    const seen = await runs.read(scope, runId);
    if (!seen || seen.record.waitsFor === 'ended') return 'gone';
    const { lease, lookAt } = seen.record;
    // Whoever holds it may stop as well: it is looked at again when its lease is over. A job from before it was taken leaves that to the one that was queued then.
    if (lease && lease.until > now()) {
      if (at === undefined || lease.job === undefined || at >= lease.job) await runs.look(scope, runId, lease.until);
      return 'busy';
    }
    if (lookAt !== undefined && now() < lookAt) {
      // A clock that was set back, or another node's: this is the job for that time, and there is no other.
      if (at !== undefined && at >= lookAt) await runs.look(scope, runId, lookAt);
      return 'nothing';
    }
    const tenant = await this.#deps.tenantOf(scope);
    const held = await runs.take(scope, seen);
    if (!held) return 'busy';
    try {
      const { customerId, persons, level, locale } = held.record;
      // Nobody is there, so what was said in the conversations of the customer goes along, as far as it is kept.
      const whose = { customerId, persons, level, locale, ...(held.stamp === undefined ? {} : { stamp: held.stamp }) };
      await new Walk({ caller: await this.#alone(scope, tenant, held), runs, crypto, here: false, handOn: (asked) => this.#deps.cases.handOn(scope, tenant, asked, whose) }, held).go();
      return 'done';
    } catch (error) {
      if (error instanceof RunLost) return 'busy';
      throw error;
    }
  }

  /** What the actions are called now. Without packs that can be served, runs are shown without it. */
  async #names(scope: TenantScope): Promise<PackView> {
    return loadPackView(this.#deps.options.packs, scope).catch(() => NOTHING);
  }

  async list(scope: TenantScope, options: RunListOptions = {}): Promise<RunPage> {
    const { records, cursor } = await this.#deps.runs.list(scope, queryOf(options));
    const view = records.length > 0 ? await this.#names(scope) : NOTHING;
    return { items: records.map((record) => viewOf(this.#deps.crypto, view, record)), ...(cursor === undefined ? {} : { cursor }) };
  }

  async get(scope: TenantScope, runId: string): Promise<RunDetail> {
    const held = await this.#deps.runs.read(scope, runId);
    if (!held) throw fail(ErrorCodes.NOT_FOUND, 'run_unknown');
    return detailOf(this.#deps.crypto, await this.#names(scope), held.record);
  }

  async #audit(scope: TenantScope, record: RunRecord, type: string, actor: ActorRef, data: JsonObject): Promise<number> {
    const { sequence } = await this.#deps.options.ledger.append(scope, { type, actor, subject: `run:${record.id}`, data: { workflow: record.flow.id, step: record.at, ...data }, occurredAt: new Date(this.#deps.now()).toISOString() });
    return sequence;
  }

  /** Only a member of staff who signed in themselves and has the permission. A refusal is on record. */
  async #staff(scope: TenantScope, record: RunRecord, principal: Principal, permission: string): Promise<void> {
    const { identity } = this.#deps.options;
    try {
      if (!identity || principal?.kind !== 'staff' || principal.tenantId !== scope.tenantId) throw fail(ErrorCodes.FORBIDDEN, 'not_staff');
      await identity.authorize(scope, principal, permission);
    } catch (error) {
      if (isPlatformError(error) && error.code === ErrorCodes.FORBIDDEN && typeof principal?.id === 'string') await this.#audit(scope, record, 'runtime.run.refused', actorOf(principal), { permission });
      throw error;
    }
  }

  /** The run as it is while nobody steps it. One that is stepped is waited for, not long. */
  async #still(scope: TenantScope, runId: string): Promise<Held> {
    const { runs, now, limits, wait } = this.#deps;
    for (let attempt = 0; ; attempt += 1) {
      const held = await runs.read(scope, runId);
      if (!held) throw fail(ErrorCodes.NOT_FOUND, 'run_unknown');
      if (!held.record.lease || held.record.lease.until <= now()) return held;
      if (attempt >= limits.busyRetries) throw fail(ErrorCodes.CONFLICT, 'run_busy');
      await wait(limits.busyWaitMs);
    }
  }

  /** Writes something beside the steps, and has the run looked at. The job is there first. */
  async #noted(scope: TenantScope, held: Held, changes: Partial<RunRecord>): Promise<void> {
    const { runs, now } = this.#deps;
    const { lease: _over, ...record } = held.record;
    const at = now();
    await runs.look(scope, record.id, at);
    try {
      await runs.note(scope, held, { ...record, ...changes, lookAt: at });
    } catch (error) {
      throw error instanceof RunLost ? fail(ErrorCodes.CONFLICT, 'run_changed') : error;
    }
    // The first job may have come before the write, and found nothing to do.
    await runs.look(scope, record.id, at);
  }

  async decide(scope: TenantScope, runId: string, { principal, digest, accepted }: DecideInput): Promise<void> {
    const { switches, now } = this.#deps;
    if (typeof accepted !== 'boolean' || typeof digest !== 'string') throw fail(ErrorCodes.VALIDATION_FAILED, 'decision_invalid');
    const held = await this.#still(scope, runId);
    const { record } = held;
    await this.#staff(scope, record, principal, DECIDE_PERMISSION);
    const { wait } = record;
    if (wait?.for !== 'approval' || decisionOf(record)) throw fail(ErrorCodes.CONFLICT, 'nothing_to_decide');
    // What they decide on is what they were shown.
    if (wait.digest !== digest) throw fail(ErrorCodes.CONFLICT, 'shown_otherwise');
    const persons = personsOf(principal);
    const refuse = async (reason: string): Promise<never> => {
      await this.#audit(scope, record, 'runtime.run.refused', actorOf(principal), { permission: DECIDE_PERMISSION, reason });
      throw fail(ErrorCodes.FORBIDDEN, reason);
    };
    if (persons.some((id) => record.persons.includes(id))) await refuse('own_run');
    if (persons.some((id) => record.decisions.some((one) => one.accepted && one.persons.includes(id)))) await refuse('approved_before');
    if (accepted && (await switches.mode(scope).catch((): RuntimeMode => 'stopped')) !== 'normal') throw fail(ErrorCodes.UNAVAILABLE, 'not_now');
    if (now() >= wait.until) throw fail(ErrorCodes.CONFLICT, 'too_late');
    const at = new Date(now()).toISOString();
    const covers = wait.covers ?? '';
    const sequence = await this.#audit(scope, record, 'runtime.run.approval.decided', actorOf(principal), { covers, digest, accepted, persons });
    // The ledger may have taken its time. A yes that is written too late is none.
    if (now() >= wait.until) throw fail(ErrorCodes.CONFLICT, 'too_late');
    // Nobody is asked again for what was decided, though the run has not gone on yet.
    await this.#noted(scope, held, { waitsFor: 'nobody', decisions: [...record.decisions, { step: record.at, taken: record.taken, covers, digest, accepted, by: principal.id, persons, record: sequence, at }] });
  }

  async report(scope: TenantScope, runId: string, { principal, event }: ByStaff & { readonly event: string }): Promise<void> {
    const held = await this.#still(scope, runId);
    const { record } = held;
    await this.#staff(scope, record, principal, HANDLE_PERMISSION);
    if (record.waitsFor === 'ended') throw fail(ErrorCodes.CONFLICT, 'run_ended');
    if (typeof event !== 'string' || !record.flow.steps.some((step) => step.kind === 'wait' && step.event === event)) throw fail(ErrorCodes.VALIDATION_FAILED, 'event_unknown');
    if (record.events.includes(event)) return;
    if (record.events.length >= BOUNDS.events) throw fail(ErrorCodes.CONFLICT, 'too_many_events');
    if (record.wait?.for === 'event' && record.wait.event === event && this.#deps.now() >= record.wait.until) throw fail(ErrorCodes.CONFLICT, 'too_late');
    await this.#audit(scope, record, 'runtime.run.event', actorOf(principal), { event });
    await this.#noted(scope, held, { events: [...record.events, event], ...(record.waitsFor === 'event' && record.wait?.event === event ? { waitsFor: 'nobody' as const } : {}) });
  }

  async end(scope: TenantScope, runId: string, { principal, reason }: ByStaff & { readonly reason: string }): Promise<void> {
    const { runs, now } = this.#deps;
    const held = await this.#still(scope, runId);
    const { record } = held;
    await this.#staff(scope, record, principal, HANDLE_PERMISSION);
    if (typeof reason !== 'string' || reason.trim().length < 10 || reason.length > 500) throw fail(ErrorCodes.VALIDATION_FAILED, 'reason_invalid');
    if (record.waitsFor === 'ended') throw fail(ErrorCodes.CONFLICT, 'run_ended');
    // Whether that was carried out is not known, and with the run nobody would ask any more.
    if (record.sending && !(await this.#closed(scope, held))) throw fail(ErrorCodes.CONFLICT, 'action_under_way');
    await this.#audit(scope, record, 'runtime.run.ended', actorOf(principal), { end: 'cancelled', reason: reason.trim() });
    const ended = endState(record, { to: 'end', end: 'cancelled', reason: 'staff' }, new Date(now()).toISOString());
    const title = localized(record.flow.title, record.locale) || record.flow.id;
    await runs.leave(scope, held, withSaid(ended, [{ text: say('runEnded', record.locale, { title }) }])).catch((error: unknown) => Promise.reject(error instanceof RunLost ? fail(ErrorCodes.CONFLICT, 'run_changed') : error));
  }

  /** Whether nothing can come any more of what the run asked for. */
  async #closed(scope: TenantScope, held: Held): Promise<boolean> {
    const { sending } = held.record;
    if (!sending) return true;
    const caller = await this.#alone(scope, await this.#deps.tenantOf(scope), held);
    return (await withdrawForRun(caller, { key: sending.key, action: sending.action, args: sending.args, agentId: caller.view.home(sending.action)?.agent.id ?? 'agent-runtime' })).state === 'withdrawn';
  }
}
