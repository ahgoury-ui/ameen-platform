/**
 * The turn engine. A turn is a record of events in the tenant's store; one turn of a session runs
 * at a time; a turn whose node stopped is taken up again by the next message of the session or by
 * the job that was queued for it, and after too many tries it is ended as failed, in words that
 * say what is known.
 */
import {
  ErrorCodes, PlatformError, createIdGenerator, cryptoRegistry, isPlatformError, systemClock, tryCurrentTenantContext, withTenant,
  type ErrorCode, type JsonObject, type Tenant, type TenantScope, type TurnEvent, type TurnRequest, type TurnResponse, type TurnRunnerPort, type TurnTrace, type TurnTracePort,
} from '@ameen/kernel';
import { compose } from './compose.js';
import { Halted, createContext, endingOf, fixedEnding, traceData, type Ending, type Fixed } from './context.js';
import { TurnLost, openJournal, receivedOf, turnStream, type Journal } from './journal.js';
import { say } from './messages.js';
import { loadPackView } from './pack-view.js';
import { openSession, sessionKeyOf, type SessionRecord, type SessionStore } from './session.js';
import { suggestionAfter } from './signals.js';
import { createSwitches, type Switches } from './switches.js';
import { conduct } from './turn.js';
import { DEFAULT_LIMITS, EMPTY_DIALOGUE, type Dialogue, type RuntimeLimits, type RuntimeMode, type RuntimeOptions } from './types.js';

/** The queue of jobs that take up turns whose node stopped. The server runs a worker for it. */
export const RESUME_QUEUE = 'runtime.resume';
const DAY_MS = 86_400_000;

export interface ResumeJob {
  readonly sessionKey: string;
  readonly turnId: string;
}

export interface AgentRuntime extends TurnRunnerPort, TurnTracePort {
  /** Takes up a turn whose node stopped. `busy`: its node still holds it; `gone`: it has ended. */
  resume(scope: TenantScope, job: ResumeJob): Promise<'done' | 'busy' | 'gone'>;
  /** The tenant's kill switch and safe mode. */
  readonly switches: Switches;
}

interface Work {
  readonly scope: TenantScope;
  readonly tenant: Tenant;
  readonly session: SessionStore;
  readonly record: SessionRecord;
  readonly request: TurnRequest;
  readonly turnId: string;
  readonly startedAt: number;
}

/** The request as it is kept in the record: without the caller's token, which lives for the turn only. */
function storedRequest(request: TurnRequest): JsonObject {
  const { principal, ...rest } = request;
  const { subjectToken: _never, ...who } = principal ?? ({} as NonNullable<TurnRequest['principal']>);
  return JSON.parse(JSON.stringify({ ...rest, ...(principal ? { principal: who } : {}) })) as JsonObject;
}

function soundRequest(request: TurnRequest): boolean {
  const { input } = request;
  const text = (value: unknown, most: number): boolean => typeof value === 'string' && value.length > 0 && value.length <= most;
  if (!text(request.sessionId, 256) || !text(request.locale, 35) || typeof request.customer !== 'object' || request.customer === null || typeof input !== 'object' || input === null) return false;
  if (input.kind === 'text') return typeof input.text === 'string';
  if (input.kind === 'confirmation') return text(input.token, 1024) && typeof input.accepted === 'boolean';
  return input.kind === 'ui_action' && text(input.actionId, 256);
}

/** What stays of a dialogue when its turn failed: nothing that waits for an answer. */
const closed = (dialogue: Dialogue): Dialogue => ({ expiresAt: dialogue.expiresAt, queue: [], given: dialogue.given, offered: dialogue.offered, signals: dialogue.signals });

class Engine implements AgentRuntime {
  readonly switches: Switches;
  readonly #options: RuntimeOptions;
  readonly #limits: RuntimeLimits;
  readonly #now: () => number;
  readonly #holder: string;
  readonly #wait: (ms: number) => Promise<void>;

  constructor(options: RuntimeOptions) {
    const clock = options.clock ?? systemClock;
    this.#options = options;
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.#now = () => clock.now();
    this.#wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const ids = options.ids ?? createIdGenerator({ clock });
    this.#newId = () => ids.next('turn');
    this.#holder = options.nodeId ?? ids.next('node');
    this.switches = createSwitches({ kv: options.storage.kv, ledger: options.ledger, clock, ...(options.platformMode ? { platformMode: options.platformMode } : {}) });
  }

  readonly #newId: () => string;

  async #tenantOf(scope: TenantScope): Promise<Tenant> {
    const tenant = tryCurrentTenantContext()?.tenant ?? (await this.#options.tenant?.(scope));
    if (!tenant || tenant.id !== scope.tenantId) throw new PlatformError(ErrorCodes.TENANT_MISSING, 'runtime: the turn has no tenant');
    return tenant;
  }

  #session(scope: TenantScope, key: string, view?: { readonly retention: Readonly<Record<string, number>> }): SessionStore {
    const days = view?.retention['memory'];
    const sessionMs = days === undefined ? this.#limits.sessionMs : Math.min(this.#limits.sessionMs, days * DAY_MS);
    return openSession({ kv: this.#options.storage.kv, crypto: this.#options.crypto ?? cryptoRegistry, now: this.#now, holder: this.#holder, leaseMs: this.#limits.leaseMs, sessionMs }, scope, key);
  }

  async run(scope: TenantScope, request: TurnRequest): Promise<TurnResponse> {
    if (request?.tenantId !== scope.tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'runtime: the request names another tenant than its scope');
    const tenant = await this.#tenantOf(scope);
    return withTenant(tenant, () => this.#serve(scope, tenant, request));
  }

  async *stream(scope: TenantScope, request: TurnRequest): AsyncIterable<TurnEvent> {
    // Nothing of an answer is sent before the whole of it was checked: the text arrives in one piece.
    const response = await this.run(scope, request);
    const { turnId } = response;
    yield { kind: 'status', turnId, stage: response.status };
    if (response.text !== '') yield { kind: 'text_delta', turnId, text: response.text };
    for (const payload of response.ui) yield { kind: 'ui', turnId, payload };
    yield { kind: 'done', turnId, response };
  }

  async trace(scope: TenantScope, sessionId: string, turnId: string): Promise<TurnTrace | undefined> {
    if (typeof turnId !== 'string' || !/^[a-z0-9_]{1,64}$/.test(turnId)) return undefined;
    const { completed } = await openJournal(this.#options.storage.events, scope, turnId, 'read');
    return completed && completed['sessionId'] === sessionId ? (completed['trace'] as unknown as TurnTrace) : undefined;
  }

  async resume(scope: TenantScope, job: ResumeJob): Promise<'done' | 'busy' | 'gone'> {
    const tenant = await this.#tenantOf(scope);
    return withTenant(tenant, async () => {
      const session = this.#session(scope, job.sessionKey);
      const { record, version } = await session.read();
      if (record.active?.turnId !== job.turnId) return 'gone';
      if (record.active.leaseUntil > this.#now()) return 'busy';
      const taken = await session.take(job.turnId, version, record, record.active);
      if (!taken) return 'busy';
      await this.#takeUp(scope, tenant, session, taken, job.turnId);
      return 'done';
    });
  }

  /** A fixed answer outside any session: the request is refused before anything of it is kept. */
  async #refusal(scope: TenantScope, request: TurnRequest, turnId: string, startedAt: number, reason: string, fixed: Fixed): Promise<TurnResponse> {
    const occurredAt = new Date(this.#now()).toISOString();
    await this.#options.ledger.append(scope, { type: 'runtime.turn.refused', actor: { kind: 'system', id: 'agent-runtime' }, subject: `turn:${turnId}`, data: { requestId: turnId, reason }, occurredAt });
    return fixedEnding(request, turnId, typeof request.locale === 'string' ? request.locale : 'en', startedAt, this.#now(), fixed).response;
  }

  async #serve(scope: TenantScope, tenant: Tenant, request: TurnRequest): Promise<TurnResponse> {
    const turnId = this.#newId();
    const startedAt = this.#now();
    const locale = typeof request.locale === 'string' ? request.locale : 'en';
    if (!soundRequest(request)) return this.#refusal(scope, request, turnId, startedAt, 'invalid', { status: 'refused', text: say('refusedInput', locale), code: ErrorCodes.VALIDATION_FAILED });
    const mode = await this.switches.mode(scope).catch((): RuntimeMode => 'stopped');
    if (mode === 'stopped' || tenant.status !== 'active') return this.#refusal(scope, request, turnId, startedAt, 'stopped', { status: 'refused', text: say('stopped', locale), code: ErrorCodes.UNAVAILABLE, guard: 'stopped' });
    const session = this.#session(scope, sessionKeyOf(this.#options.crypto ?? cryptoRegistry, request));
    try {
      if (request.idempotencyKey !== undefined) {
        const owner = await session.claimKey(request.idempotencyKey, turnId);
        if (owner !== turnId) {
          const earlier = await this.#resultOf(scope, tenant, session, owner);
          if (earlier) return earlier;
          // The earlier delivery left no record and holds nothing: its node stopped before the turn began. This delivery is the turn.
          const began = (await receivedOf(this.#options.storage.events, scope, owner)) !== undefined || (await session.read()).record.active?.turnId === owner;
          if (began || !(await session.moveKey(request.idempotencyKey, owner, turnId))) return await this.#refusal(scope, request, turnId, startedAt, 'busy', { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE });
        }
      }
      const record = await this.#take(scope, tenant, session, turnId);
      if (!record) return await this.#refusal(scope, request, turnId, startedAt, 'busy', { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE });
      return await this.#perform({ scope, tenant, session, record, request, turnId, startedAt }, false);
    } catch (error) {
      if (error instanceof TurnLost) return (await this.#resultOf(scope, tenant, session, turnId)) ?? fixedEnding(request, turnId, locale, startedAt, this.#now(), { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE }).response;
      // The store or the ledger did not answer. Nothing can be recorded, so nothing was done past the last record.
      const code: ErrorCode = isPlatformError(error) && error.code !== ErrorCodes.INTERNAL ? ErrorCodes.UNAVAILABLE : ErrorCodes.INTERNAL;
      return fixedEnding(request, turnId, locale, startedAt, this.#now(), { status: 'failed', text: say('interrupted', locale), code }).response;
    }
  }

  /** The recorded answer of a turn another node or an earlier delivery ran, waited for while it runs. */
  async #resultOf(scope: TenantScope, tenant: Tenant, session: SessionStore, turnId: string): Promise<TurnResponse | undefined> {
    for (let attempt = 0; attempt <= this.#limits.busyRetries; attempt += 1) {
      const found = await session.result(turnId);
      if (found) return found.response;
      const { record, version } = await session.read();
      const stale = record.active?.turnId === turnId && record.active.leaseUntil <= this.#now() ? await session.take(turnId, version, record, record.active) : undefined;
      if (stale) await this.#takeUp(scope, tenant, session, stale, turnId);
      else await this.#wait(this.#limits.busyWaitMs);
    }
    return undefined;
  }

  /** Takes the session for a turn. A turn before it that still runs is waited for; one whose node stopped is ended first. */
  async #take(scope: TenantScope, tenant: Tenant, session: SessionStore, turnId: string): Promise<SessionRecord | undefined> {
    for (let attempt = 0; attempt <= this.#limits.busyRetries; attempt += 1) {
      const { record, version } = await session.read();
      const { active } = record;
      if (!active) {
        const taken = await session.take(turnId, version, record);
        if (taken) {
          await this.#options.storage.jobs.enqueue(scope, { queue: RESUME_QUEUE, payload: { sessionKey: session.key, turnId }, runAt: new Date(taken.active?.leaseUntil ?? this.#now()).toISOString(), dedupeKey: turnId });
          return taken;
        }
      } else if (active.leaseUntil <= this.#now()) {
        const stale = await session.take(active.turnId, version, record, active);
        if (stale) await this.#takeUp(scope, tenant, session, stale, active.turnId);
      } else await this.#wait(this.#limits.busyWaitMs);
    }
    return undefined;
  }

  /** Ends a turn whose node stopped: with its recorded answer, by running it on from its record, or as failed. */
  async #takeUp(scope: TenantScope, tenant: Tenant, session: SessionStore, record: SessionRecord, turnId: string): Promise<void> {
    const received = await receivedOf(this.#options.storage.events, scope, turnId);
    const request = received?.['request'] as unknown as TurnRequest | undefined;
    if (!request) {
      // No record of it: either it stopped before its first record and did nothing, so the session is as it was; or it had ended, and its record was cut down to how it was handled.
      const done = await session.result(turnId);
      await session.release(turnId, done ? done.dialogue : record.dialogue);
      return;
    }
    try {
      await this.#perform({ scope, tenant, session, record, request, turnId, startedAt: Number(received?.['startedAt'] ?? this.#now()) }, true);
    } catch (error) {
      if (!(error instanceof TurnLost)) throw error;
    }
  }

  async #perform(work: Work, again: boolean): Promise<TurnResponse> {
    const { scope, request, turnId, session } = work;
    const log = this.#options.storage.events;
    const { journal, completed } = await openJournal(log, scope, turnId, again ? { resume: this.#holder } : { first: { request: storedRequest(request), startedAt: work.startedAt, sessionKey: session.key } });
    const kept = completed ? await session.result(turnId) : undefined;
    if (kept) {
      await session.release(turnId, kept.dialogue);
      return kept.response;
    }
    try {
      return await this.#finish(work, journal);
    } catch (error) {
      if (error instanceof TurnLost) throw error;
      // The store or the ledger stopped answering in the middle. Nothing more can be recorded; what is said is what the record so far allows.
      return this.#failed(work, journal).response;
    }
  }

  async #finish(work: Work, journal: Journal): Promise<TurnResponse> {
    const { scope, request, turnId, session, record } = work;
    const log = this.#options.storage.events;
    const firstOfSession = record.turns === 0;
    let ending: Ending;
    let dialogue = closed(record.dialogue);
    if (journal.resumed > this.#limits.maxResumes) ending = this.#failed(work, journal);
    else {
      try {
        const ctx = await this.#context(work, journal);
        const { parts, text } = await conduct(ctx);
        const extra = await suggestionAfter(ctx, parts);
        const all = extra ? [...parts, extra] : parts;
        ending = endingOf(ctx, all, await compose(ctx, all, text), firstOfSession);
        if (ending.response.disclosure?.show) await ctx.audit('runtime.disclosure.shown', `session:${request.sessionId}`, { requestId: turnId, version: ending.response.disclosure.version, locale: ending.response.disclosure.locale });
        await ctx.audit('runtime.turn.completed', `turn:${turnId}`, { requestId: turnId, sessionId: request.sessionId, status: ending.response.status, strategy: ending.trace.strategy, strategyLevel: ending.trace.strategyLevel, grounding: ending.trace.grounding, receipts: [...ending.response.receiptIds] });
        dialogue = { ...ctx.dialogue, expiresAt: work.startedAt + this.#limits.dialogueMs };
      } catch (error) {
        if (error instanceof TurnLost) throw error;
        ending = error instanceof Halted
          ? fixedEnding(request, turnId, request.locale, work.startedAt, this.#now(), { status: 'refused', text: say('stopped', request.locale), code: ErrorCodes.UNAVAILABLE, guard: 'stopped', resumed: journal.resumed })
          : this.#failed(work, journal);
        await this.#options.ledger.append(scope, { type: 'runtime.turn.failed', actor: { kind: 'system', id: 'agent-runtime' }, subject: `turn:${turnId}`, data: { requestId: turnId, reason: error instanceof Halted ? 'stopped' : isPlatformError(error) ? error.code : 'internal' }, occurredAt: new Date(this.#now()).toISOString() });
      }
    }
    await session.keepResult(turnId, ending.response, dialogue);
    await journal.complete(traceData(ending.trace, request.sessionId));
    await session.release(turnId, dialogue);
    // What the turn read and was told is not kept past its end: only how it was handled stays.
    await log.trim(scope, turnStream(turnId), (await log.bounds(scope, turnStream(turnId))).last).catch(() => undefined);
    this.#options.telemetry?.counter?.('runtime.turns', 1, { status: ending.response.status, strategy: ending.trace.strategy });
    return ending.response;
  }

  /** The end of a turn that cannot be finished. It says that nothing changed only when no write was ever started. */
  #failed(work: Work, journal: Journal): Ending {
    const wrote = journal.steps().some(({ kind }) => kind === 'action.write' || kind === 'action.confirm');
    const { request } = work;
    return fixedEnding(request, work.turnId, request.locale, work.startedAt, this.#now(), {
      status: 'failed', text: say(wrote ? 'interruptedUnknown' : 'interrupted', request.locale), code: wrote ? ErrorCodes.OUTCOME_UNKNOWN : ErrorCodes.UNAVAILABLE, resumed: journal.resumed,
    });
  }

  async #context(work: Work, journal: Journal) {
    const { scope, tenant, request, turnId, startedAt, record } = work;
    const mode = await this.switches.mode(scope).catch((): RuntimeMode => 'stopped');
    if (mode === 'stopped') throw new Halted();
    const view = await loadPackView(this.#options.packs, scope);
    const name = request.customer.id === undefined ? undefined : await this.#options.customerName?.(scope, request).catch(() => undefined);
    const dialogue = record.dialogue.expiresAt >= startedAt ? record.dialogue : { ...EMPTY_DIALOGUE, offered: record.dialogue.offered, signals: record.dialogue.signals };
    return createContext({ options: this.#options, limits: this.#limits, scope, tenant, request, turnId, journal, view, mode, startedAt, dialogue, switches: this.switches, now: this.#now, ...(name ? { customerName: name } : {}) });
  }
}

export function createAgentRuntime(options: RuntimeOptions): AgentRuntime {
  return new Engine(options);
}
