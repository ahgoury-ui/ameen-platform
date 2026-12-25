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
import { compose, draftOf } from './compose.js';
import { Halted, createContext, endingOf, fixedEnding, traceData, type Ending, type Fixed } from './context.js';
import { brokenParts, withNotices, withoutUnseen } from './ending.js';
import { takeIn, type Findings } from './intake.js';
import { TurnLost, abandon, openJournal, receivedOf, turnStream, type Journal } from './journal.js';
import { say } from './messages.js';
import { loadPackView } from './pack-view.js';
import { openSession, sessionKeyOf, type SessionRecord, type SessionStore } from './session.js';
import { suggestionAfter } from './signals.js';
import { createSwitches, type Switches } from './switches.js';
import { conduct } from './turn.js';
import { DEFAULT_LIMITS, EMPTY_DIALOGUE, type Dialogue, type RuntimeLimits, type RuntimeMode, type RuntimeOptions, type TurnContext } from './types.js';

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
  /** As the way in left it. */
  readonly request: TurnRequest;
  readonly findings: Findings;
  readonly turnId: string;
  readonly startedAt: number;
}

interface Outcome {
  readonly ending: Ending;
  readonly dialogue: Dialogue;
}

const NOTHING_FOUND: Findings = { cards: 0, secrets: 0 };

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
    // A deployment that leaves its kill switch out does not start.
    if (typeof options?.platformMode !== 'function') throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'runtime: platformMode is required');
    const clock = options.clock ?? systemClock;
    this.#options = options;
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.#now = () => clock.now();
    this.#wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const ids = options.ids ?? createIdGenerator({ clock });
    this.#newId = () => ids.next('turn');
    this.#holder = options.nodeId ?? ids.next('node');
    this.switches = createSwitches({ kv: options.storage.kv, ledger: options.ledger, clock, platformMode: options.platformMode });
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

  async #serve(scope: TenantScope, tenant: Tenant, raw: TurnRequest): Promise<TurnResponse> {
    const turnId = this.#newId();
    const startedAt = this.#now();
    const locale = typeof raw.locale === 'string' ? raw.locale : 'en';
    if (!soundRequest(raw)) return this.#refusal(scope, raw, turnId, startedAt, 'invalid', { status: 'refused', text: say('refusedInput', locale), code: ErrorCodes.VALIDATION_FAILED });
    // From here on nothing sees what the customer sent but as the way in left it.
    const { request, findings } = takeIn(raw, this.#limits.maxInputChars);
    const mode = await this.switches.mode(scope).catch((): RuntimeMode => 'stopped');
    if (mode === 'stopped' || tenant.status !== 'active') return this.#refusal(scope, request, turnId, startedAt, 'stopped', { status: 'refused', text: say('stopped', locale), code: ErrorCodes.UNAVAILABLE, guard: 'stopped' });
    const session = this.#session(scope, sessionKeyOf(this.#options.crypto ?? cryptoRegistry, request));
    try {
      if (request.idempotencyKey !== undefined) {
        const owner = await session.claimKey(request.idempotencyKey, turnId);
        if (owner !== turnId) {
          const earlier = await this.#resultOf(scope, tenant, session, owner);
          // The answer of the earlier delivery reaches the customer here: it is not told once more with the next.
          if (earlier) return (await session.delivered(owner), earlier);
          // The earlier delivery left no record and holds nothing: its node stopped before the turn began. This delivery is the turn.
          const began = (await receivedOf(this.#options.storage.events, scope, owner)) !== undefined || (await session.read()).record.active?.turnId === owner;
          if (began || !(await session.moveKey(request.idempotencyKey, owner, turnId))) return await this.#refusal(scope, request, turnId, startedAt, 'busy', { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE });
        }
      }
      const record = await this.#take(scope, tenant, session, turnId);
      if (!record) return await this.#refusal(scope, request, turnId, startedAt, 'busy', { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE });
      return await this.#perform({ scope, tenant, session, record, request, findings, turnId, startedAt }, false);
    } catch (error) {
      if (error instanceof TurnLost) return (await this.#told(scope, tenant, session, turnId)) ?? fixedEnding(request, turnId, locale, startedAt, this.#now(), { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE }).response;
      // The store or the ledger did not answer. Nothing can be recorded, so nothing was done past the last record.
      const code: ErrorCode = isPlatformError(error) && error.code !== ErrorCodes.INTERNAL ? ErrorCodes.UNAVAILABLE : ErrorCodes.INTERNAL;
      return fixedEnding(request, turnId, locale, startedAt, this.#now(), { status: 'failed', text: say('interrupted', locale), code }).response;
    }
  }

  /** The answer of this turn as another node ended it, given to the caller who is still there. */
  async #told(scope: TenantScope, tenant: Tenant, session: SessionStore, turnId: string): Promise<TurnResponse | undefined> {
    const found = await this.#resultOf(scope, tenant, session, turnId).catch(() => undefined);
    if (found) await session.delivered(turnId).catch(() => undefined);
    return found;
  }

  /** The recorded answer of a turn another node or an earlier delivery ran, waited for while it runs. */
  async #resultOf(scope: TenantScope, tenant: Tenant, session: SessionStore, turnId: string): Promise<TurnResponse | undefined> {
    for (let attempt = 0; attempt <= this.#limits.busyRetries; attempt += 1) {
      const { record, version } = await session.read();
      // While the turn holds the session it has not ended, whatever answer it may have kept on its way.
      const found = record.active?.turnId === turnId ? undefined : await session.result(turnId);
      if (found) return found.response;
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
    const log = this.#options.storage.events;
    let received = await receivedOf(log, scope, turnId);
    // No record of it. Its record is closed before the session is given back, so that a node that was only slow cannot begin it now.
    if (!received && !(await abandon(log, scope, turnId, this.#holder))) received = await receivedOf(log, scope, turnId);
    const request = received?.['request'] as unknown as TurnRequest | undefined;
    if (!received || !request) {
      // Either it stopped before its first record and did nothing, so the session is as it was; or it had ended, and its record was cut down to how it was handled.
      const done = await session.result(turnId);
      await session.release(turnId, done ? done.dialogue : record.dialogue);
      return;
    }
    const findings = (received['findings'] as unknown as Findings | undefined) ?? NOTHING_FOUND;
    try {
      await this.#perform({ scope, tenant, session, record, request, findings, turnId, startedAt: Number(received['startedAt'] ?? this.#now()) }, true);
    } catch (error) {
      if (!(error instanceof TurnLost)) throw error;
    }
  }

  async #perform(work: Work, again: boolean): Promise<TurnResponse> {
    const { scope, request, turnId, session } = work;
    const log = this.#options.storage.events;
    const first = { request: storedRequest(request), findings: { ...work.findings }, startedAt: work.startedAt, sessionKey: session.key };
    const { journal, completed } = await openJournal(log, scope, turnId, again ? { resume: this.#holder } : { first });
    const kept = completed ? await session.result(turnId) : undefined;
    if (kept) {
      // It had its answer and its node stopped before it gave the session back. Nobody may have read the answer: it is kept for the next.
      const own = (completed?.['trace'] as unknown as TurnTrace | undefined)?.resumed === 0;
      const notice = { turnId, text: kept.response.text, receiptIds: [...kept.response.receiptIds] };
      await session.release(turnId, kept.dialogue, { add: notice, ...(own ? { told: (work.record.notices ?? []).map((one) => one.turnId) } : {}) });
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
    const again = journal.resumed > 0;
    const { ending, dialogue } = journal.resumed > this.#limits.maxResumes ? await this.#givenUp(work, journal) : await this.#conducted(work, journal);
    // The answer of a turn that was taken up again is kept for the next answer of the session. Every other answer begins with what was kept.
    const earlier = again ? [] : (record.notices ?? []);
    const whole = withNotices(ending, earlier, ending.response.locale);
    await session.keepResult(turnId, whole.response, dialogue);
    await journal.complete(traceData(whole.trace, request.sessionId));
    const { text, receiptIds } = ending.response;
    await session.release(turnId, dialogue, again ? { add: { turnId, text, receiptIds: [...receiptIds] } } : { told: earlier.map((one) => one.turnId) });
    // What the turn read and was told is not kept past its end: only how it was handled stays.
    await log.trim(scope, turnStream(turnId), (await log.bounds(scope, turnStream(turnId))).last).catch(() => undefined);
    this.#options.telemetry?.counter?.('runtime.turns', 1, { status: whole.response.status, strategy: whole.trace.strategy });
    return whole.response;
  }

  async #note(work: Work, reason: string): Promise<void> {
    const { scope, turnId } = work;
    await this.#options.ledger.append(scope, { type: 'runtime.turn.failed', actor: { kind: 'system', id: 'agent-runtime' }, subject: `turn:${turnId}`, data: { requestId: turnId, reason }, occurredAt: new Date(this.#now()).toISOString() });
  }

  /** A turn that was taken up too often is ended, and that is written down. */
  async #givenUp(work: Work, journal: Journal): Promise<Outcome> {
    await this.#note(work, 'resumes');
    return { ending: this.#failed(work, journal), dialogue: closed(work.record.dialogue) };
  }

  /** The turn, from the message to its answer. However it ends, what the gateway did in it is in the answer. */
  async #conducted(work: Work, journal: Journal): Promise<Outcome> {
    const { request, turnId, record } = work;
    const again = journal.resumed > 0;
    const firstOfSession = record.turns === 0;
    let ctx: TurnContext | undefined;
    try {
      ctx = await this.#context(work, journal);
      const { parts, text } = await conduct(ctx);
      const extra = await suggestionAfter(ctx, parts);
      const said = extra ? [...parts, extra] : parts;
      // A turn that is taken up again leaves nothing open: the customer has not seen its questions.
      const all = again ? await withoutUnseen(ctx, said) : said;
      if ((await ctx.modeNow()) === 'stopped') throw new Halted();
      const ending = endingOf(ctx, all, await compose(ctx, all, text), firstOfSession);
      if (ending.response.disclosure?.show) await ctx.audit('runtime.disclosure.shown', `session:${request.sessionId}`, { requestId: turnId, version: ending.response.disclosure.version, locale: ending.response.disclosure.locale });
      await ctx.audit('runtime.turn.completed', `turn:${turnId}`, { requestId: turnId, sessionId: request.sessionId, status: ending.response.status, strategy: ending.trace.strategy, strategyLevel: ending.trace.strategyLevel, grounding: ending.trace.grounding, receipts: [...ending.response.receiptIds] });
      return { ending, dialogue: { ...(again ? closed(ctx.dialogue) : ctx.dialogue), expiresAt: work.startedAt + this.#limits.dialogueMs } };
    } catch (error) {
      if (error instanceof TurnLost) throw error;
      const halted = error instanceof Halted;
      await this.#note(work, halted ? 'stopped' : isPlatformError(error) ? error.code : 'internal');
      if (!ctx) return { ending: halted ? fixedEnding(request, turnId, request.locale, work.startedAt, this.#now(), { status: 'refused', text: say('stopped', request.locale), code: ErrorCodes.UNAVAILABLE, guard: 'stopped', resumed: journal.resumed }) : this.#failed(work, journal), dialogue: closed(record.dialogue) };
      // No model words this: it is built from what the gateway answered.
      const parts = brokenParts(ctx, halted ? 'stopped' : 'failed');
      if (halted) ctx.guard = 'stopped';
      ctx.grounding = parts.some((part) => part.result !== undefined) ? 'template' : 'static';
      return { ending: endingOf(ctx, parts, draftOf(ctx, parts), firstOfSession), dialogue: closed(ctx.dialogue) };
    }
  }

  /** The end of a turn of which nothing is at hand but its record. It says that nothing changed only when no write was ever started. */
  #failed(work: Work, journal: Journal): Ending {
    const wrote = journal.steps().some(({ kind }) => kind === 'action.write' || kind === 'action.confirm');
    const { request } = work;
    return fixedEnding(request, work.turnId, request.locale, work.startedAt, this.#now(), {
      status: 'failed', text: say(wrote ? 'interruptedUnknown' : 'interrupted', request.locale), code: wrote ? ErrorCodes.OUTCOME_UNKNOWN : ErrorCodes.UNAVAILABLE, resumed: journal.resumed,
    });
  }

  async #context(work: Work, journal: Journal): Promise<TurnContext> {
    const { scope, tenant, request, turnId, startedAt, record, findings } = work;
    const mode = await this.switches.mode(scope).catch((): RuntimeMode => 'stopped');
    // A turn that is taken up again while everything is stopped still says what it did: its record is read, and its first new step stops it.
    if (mode === 'stopped' && journal.resumed === 0) throw new Halted();
    const view = await loadPackView(this.#options.packs, scope);
    // Without the customer's name it cannot be kept from a model: then no model is called.
    let noModel = false;
    const name = request.customer.id === undefined ? undefined : await this.#options.customerName?.(scope, request).catch(() => ((noModel = true), undefined));
    const dialogue = record.dialogue.expiresAt >= startedAt ? record.dialogue : { ...EMPTY_DIALOGUE, offered: record.dialogue.offered, signals: record.dialogue.signals };
    return createContext({ options: this.#options, limits: this.#limits, scope, tenant, request, turnId, journal, view, mode: mode === 'stopped' ? 'safe' : mode, startedAt, dialogue, switches: this.switches, now: this.#now, findings, noModel, ...(name ? { customerName: name } : {}) });
  }
}

export function createAgentRuntime(options: RuntimeOptions): AgentRuntime {
  return new Engine(options);
}
