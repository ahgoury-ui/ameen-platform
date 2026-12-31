/**
 * The turn engine. A turn is a record of events in the tenant's store; one turn of a session runs
 * at a time; a turn whose node stopped is taken up again by the next message of the session or by
 * the job that was queued for it, and after too many tries it is ended as failed, in words that
 * say what is known.
 */
import {
  ErrorCodes, PlatformError, createIdGenerator, cryptoRegistry, isPlatformError, nameOfSession, sessionName, systemClock, tenantIdOf, tryCurrentTenantContext, withTenant,
  type CryptoRegistry, type DataSubjectSource, type ErrorCode, type HandoffView, type JsonObject, type RetentionTarget, type Tenant, type TenantScope, type TurnEvent, type TurnRequest, type TurnResponse, type TurnRunnerPort, type TurnTrace, type TurnTracePort,
} from '@ameen/kernel';
import { fixedEnding, traceData, type Fixed } from './context.js';
import { onRecord, withNotices, withStanding } from './ending.js';
import { takeIn, type Findings } from './intake.js';
import { TurnLost, abandon, neverBegins, openJournal, receivedOf, turnStream, type Journal } from './journal.js';
import { say } from './messages.js';
import { Ends, sessionOf, type Work } from './outcome.js';
import { createPeople, type People } from './people.js';
import { closed } from './question.js';
import { Cases } from './cases/cases.js';
import { deedsOf } from './cases/history.js';
import { casesTarget, withCases } from './cases/personal.js';
import { createHandoff, type Handoff } from './cases/settings.js';
import { createDesk, type CaseDesk } from './cases/desk.js';
import { CaseStore } from './cases/store.js';
import { caseOfTurn } from './cases/turn.js';
import { NOT_KNOWN, messagesOf, type MessagesAsked, type Shown } from './cases/view.js';
import { withRuns, workflowsTarget } from './runs/personal.js';
import { RunStore } from './runs/store.js';
import { Workflows, type WorkflowRuns } from './runs/workflows.js';
import { openSession, sessionKeyOf, type Kept, type SessionRecord, type SessionStore } from './session.js';
import { createSwitches, type Switches } from './switches.js';
import { listTurns, type TurnListOptions, type TurnPage } from './turn-list.js';
import { transcriptsTarget } from './turn-purge.js';
import { DEFAULT_LIMITS, type RuntimeLimits, type RuntimeMode, type RuntimeOptions } from './types.js';
import { watchCheck, watchTurn, type TurnWatch } from './watching.js';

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
  /** How the tenant's turns were handled, newest first. */
  turns(scope: TenantScope, options?: TurnListOptions): Promise<TurnPage>;
  /** The answer of a turn as it was given, for whoever has its session: to be spoken. For as long as it is kept. */
  answer(scope: TenantScope, asked: Pick<TurnRequest, 'sessionId' | 'customer'> & { readonly turnId: string }): Promise<TurnResponse | undefined>;
  /** What people wrote to a customer who waits, and where their request stands. Not a turn. Rejects while the tenant is stopped. */
  messages(scope: TenantScope, asked: MessagesAsked): Promise<HandoffView>;
  /** The runs of the tenant's workflows. */
  readonly runs: WorkflowRuns;
  /** The queues in which people answer customers. None is named until two people agreed to it. */
  readonly handoff: Handoff;
  /** The requests that wait for a person, and what staff may do with one. */
  readonly desk: CaseDesk;
  /** What the runtime keeps about people, for the requests register, the retention schedule and the search of the ledger. */
  readonly personal: { readonly source: DataSubjectSource; readonly targets: readonly RetentionTarget[]; turnsOf(scope: TenantScope, subjectId: string): Promise<readonly string[]> };
}

const isLost = (error: unknown): boolean => error instanceof TurnLost;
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

class Engine implements AgentRuntime {
  readonly switches: Switches;
  readonly #options: RuntimeOptions;
  readonly #limits: RuntimeLimits;
  readonly #now: () => number;
  readonly #holder: string;
  readonly #wait: (ms: number) => Promise<void>;
  readonly #ends: Ends;
  readonly #crypto: CryptoRegistry;
  readonly #people: People;
  readonly runs: Workflows;
  readonly handoff: Handoff;
  readonly desk: CaseDesk;
  readonly #cases: Cases;
  readonly personal: AgentRuntime['personal'];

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
    this.#crypto = options.crypto ?? cryptoRegistry;
    const { kv, events, holdings, jobs, documents } = options.storage;
    const erasures = options.erasures ? { erasures: options.erasures } : {};
    const runs = new RunStore({ documents, jobs, kv, crypto: this.#crypto, now: this.#now, holder: this.#holder, leaseMs: this.#limits.leaseMs, ...erasures });
    this.#people = createPeople({ kv, events, crypto: this.#crypto, sessionMs: this.#limits.sessionMs, ...erasures });
    this.handoff = createHandoff({ kv, ledger: options.ledger, now: this.#now });
    const cases = new CaseStore({ kv, events, documents, jobs, crypto: this.#crypto, now: this.#now, ...erasures });
    this.#cases = new Cases({ options, store: cases, handoff: this.handoff, kv, crypto: this.#crypto, now: this.#now });
    this.runs = new Workflows({ options, limits: this.#limits, runs, switches: this.switches, crypto: this.#crypto, now: this.#now, wait: this.#wait, tenantOf: (scope) => this.#tenantOf(scope), cases: this.#cases });
    this.desk = createDesk({ options, limits: this.#limits, tenantOf: (scope) => this.#tenantOf(scope), cases: this.#cases, switches: this.switches, wait: this.#wait, runs, ...(options.identity ? { identity: options.identity } : {}), ...(options.outbound ? { outbound: options.outbound } : {}) });
    this.personal = Object.freeze({ source: withCases(withRuns(this.#people.source, runs), cases), targets: [transcriptsTarget({ kv, events, holdings, people: this.#people }), workflowsTarget(runs), casesTarget(cases)], turnsOf: this.#people.turnsOf });
    this.#ends = new Ends({ options, limits: this.#limits, now: this.#now, switches: this.switches, runs });
  }

  readonly #newId: () => string;
  readonly answer: AgentRuntime['answer'] = async (scope, asked) => (await this.#session(scope, sessionKeyOf(this.#crypto, asked)).result(asked.turnId))?.response;

  async #tenantOf(scope: TenantScope): Promise<Tenant> {
    const tenant = tryCurrentTenantContext()?.tenant ?? (await this.#options.tenant?.(scope));
    if (!tenant || tenant.id !== scope.tenantId) throw new PlatformError(ErrorCodes.TENANT_MISSING, 'runtime: the turn has no tenant');
    return tenant;
  }

  #session(scope: TenantScope, key: string, view?: { readonly retention: Readonly<Record<string, number>> }): SessionStore {
    const days = view?.retention['memory'];
    const sessionMs = days === undefined ? this.#limits.sessionMs : Math.min(this.#limits.sessionMs, days * DAY_MS);
    return openSession({ kv: this.#options.storage.kv, crypto: this.#crypto, now: this.#now, holder: this.#holder, leaseMs: this.#limits.leaseMs, sessionMs }, scope, key);
  }

  async run(scope: TenantScope, request: TurnRequest): Promise<TurnResponse> {
    if (request?.tenantId !== scope.tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'runtime: the request names another tenant than its scope');
    const tenant = await this.#tenantOf(scope);
    return withTenant(tenant, () => watchTurn(this.#options.telemetry, request, isLost, (watch) => this.#serve(scope, tenant, request, watch)));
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
    return completed && [nameOfSession(this.#crypto, tenantIdOf(scope), sessionId), sessionId].includes(String(completed['sessionId'])) ? (completed['trace'] as unknown as TurnTrace) : undefined;
  }

  async turns(scope: TenantScope, options: TurnListOptions = {}): Promise<TurnPage> {
    const { events, holdings } = this.#options.storage;
    if (!holdings) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'runtime: this store does not list what a tenant holds');
    // Turns from before records had a name for a session have its id, until retention takes them.
    const { sessionId, ...rest } = options;
    return listTurns({ events, holdings, now: this.#now }, scope, { ...rest, ...(sessionId === undefined ? {} : { sessions: [nameOfSession(this.#crypto, tenantIdOf(scope), sessionId), sessionId] }) });
  }

  async messages(scope: TenantScope, asked: MessagesAsked): Promise<HandoffView> {
    return messagesOf(this.#cases, this.switches, scope, asked);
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

  async #serve(scope: TenantScope, tenant: Tenant, raw: TurnRequest, watch: TurnWatch): Promise<TurnResponse> {
    const turnId = this.#newId();
    const startedAt = this.#now();
    const locale = typeof raw.locale === 'string' ? raw.locale : 'en';
    if (!soundRequest(raw)) return this.#refusal(scope, raw, turnId, startedAt, 'invalid', { status: 'refused', text: say('refusedInput', locale), code: ErrorCodes.VALIDATION_FAILED });
    // From here on nothing sees what the customer sent but as the way in left it.
    const { request, findings } = watchCheck(this.#options.telemetry, 'input', () => takeIn(raw, this.#limits.maxInputChars), (taken) => taken.findings.blocked);
    const mode = await this.switches.mode(scope).catch((): RuntimeMode => 'stopped');
    if (mode === 'stopped' || tenant.status !== 'active') return this.#refusal(scope, request, turnId, startedAt, 'stopped', { status: 'refused', text: say('stopped', locale), code: ErrorCodes.UNAVAILABLE, guard: 'stopped' });
    const session = this.#session(scope, sessionKeyOf(this.#crypto, request));
    try {
      const stamp = request.erasureStamp ?? (await this.#people.stamp(scope, request.customer.id));
      // What had ended when this message arrived: an answer counts only for a question that was shown by then.
      const sawLast = (await session.read()).record.last;
      if (request.idempotencyKey !== undefined) {
        const owner = await session.claimKey(request.idempotencyKey, turnId);
        if (owner !== turnId) {
          const earlier = await this.#resultOf(scope, tenant, session, owner);
          // The answer of the earlier delivery reaches the customer here: it is not told once more with the next.
          if (earlier) return (await session.delivered(owner), (watch.repeated = true), earlier);
          const began = (await receivedOf(this.#options.storage.events, scope, owner)) !== undefined || (await session.read()).record.active?.turnId === owner;
          // It may have ended since it was last looked for: then its record was cut down, and its answer, which is kept before that, is there.
          const ended = began ? undefined : await session.result(owner);
          if (ended) return (await session.delivered(owner), (watch.repeated = true), ended.response);
          // It left no record and holds nothing: its node stopped before the turn began, or is slow. Its record is closed first, so that it cannot begin later. Then this delivery is the turn.
          const closedFirst = !began && (await neverBegins(this.#options.storage.events, scope, owner, this.#holder));
          // The turn of this message runs elsewhere and is counted there, so this delivery is no failure of its own.
          if (!closedFirst || !(await session.moveKey(request.idempotencyKey, owner, turnId))) return (watch.repeated = true), await this.#refusal(scope, request, turnId, startedAt, 'runs_elsewhere', { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE });
        }
      }
      const record = await this.#take(scope, tenant, session, turnId);
      if (!record) return await this.#refusal(scope, request, turnId, startedAt, 'busy', { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE });
      await this.#people.enter(scope, { customerId: request.customer.id, session, turnId, stamp });
      return await this.#perform({ scope, tenant, session, record, request, findings, turnId, startedAt, watch, ...(stamp === undefined ? {} : { stamp }), ...(sawLast === undefined ? {} : { sawLast }) }, false);
    } catch (error) {
      const told = error instanceof TurnLost ? await this.#told(scope, tenant, session, turnId) : undefined;
      if (told) return ((watch.repeated = true), told);
      if (error instanceof TurnLost) return fixedEnding(request, turnId, locale, startedAt, this.#now(), { status: 'failed', text: say('busy', locale), code: ErrorCodes.UNAVAILABLE }).response;
      // The store or the ledger did not answer before this turn had its first record: the message was not taken in. The session is as it was,
      // with whatever the customer was shown still open, and the reply says no more than that: send it again.
      const code: ErrorCode = isPlatformError(error) && error.code !== ErrorCodes.INTERNAL ? ErrorCodes.UNAVAILABLE : ErrorCodes.INTERNAL;
      return fixedEnding(request, turnId, locale, startedAt, this.#now(), { status: 'failed', text: say('notTaken', locale), code }).response;
    }
  }

  /** The answer of this turn as another node ended it, given to the caller who is still there. */
  async #told(scope: TenantScope, tenant: Tenant, session: SessionStore, turnId: string): Promise<TurnResponse | undefined> {
    // Without a session nobody runs it any more: it was erased, and there is nothing to wait for.
    const gone = await session.read().then(({ version }) => version === 0, () => false);
    const found = gone ? (await session.result(turnId).catch(() => undefined))?.response : await this.#resultOf(scope, tenant, session, turnId).catch(() => undefined);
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
      // Either it stopped before its first record and did nothing, so the session is as it was, with whatever an earlier turn left open; or it had ended, and its record was cut down to how it was handled: then nothing of it stays open.
      const done = await session.result(turnId);
      await session.release(turnId, done ? closed(done.dialogue) : record.dialogue);
      return;
    }
    const findings = (received['findings'] as unknown as Findings | undefined) ?? NOTHING_FOUND;
    const sawLast = typeof received['sawLast'] === 'string' ? { sawLast: received['sawLast'] } : {};
    try {
      const startedAt = Number(received['startedAt'] ?? this.#now());
      const stamp = request.erasureStamp ?? (await this.#people.stamp(scope, request.customer.id));
      await session.place(turnId);
      await watchTurn(this.#options.telemetry, request, isLost, (watch) => this.#perform({ scope, tenant, session, record, request, findings, turnId, startedAt, watch, ...(stamp === undefined ? {} : { stamp }), ...sawLast }, true));
    } catch (error) {
      if (!(error instanceof TurnLost)) throw error;
    }
  }

  async #perform(work: Work, again: boolean): Promise<TurnResponse> {
    const { scope, request, turnId, session } = work;
    const log = this.#options.storage.events;
    const first = { request: storedRequest(request), findings: { ...work.findings }, startedAt: work.startedAt, sessionKey: session.key, ...(work.sawLast === undefined ? {} : { sawLast: work.sawLast }) };
    const { journal, completed } = await openJournal(log, scope, turnId, again ? { resume: this.#holder } : { first }).catch(async (error: unknown) => {
      // Its record was closed before it began: it did nothing, and gives the session back as it was.
      if (error instanceof TurnLost && !again) await session.release(turnId, work.record.dialogue);
      throw error;
    });
    const kept = completed ? await session.result(turnId) : undefined;
    if (kept) {
      const trace = completed?.['trace'] as unknown as TurnTrace | undefined;
      if (trace) work.watch.trace = trace;
      return this.#unread(work, journal, kept, trace?.resumed === 0);
    }
    try {
      return await this.#finish(work, journal);
    } catch (error) {
      if (error instanceof TurnLost) throw error;
      // The store or the ledger stopped answering in the middle. Nothing more can be recorded; what is said is what the record so far allows.
      return this.#ends.failed(work, journal).response;
    }
  }

  /**
   * A turn that had its answer and did not give the session back: its node stopped, or the store
   * did not take the last write. Nobody may have read the answer, so nothing it asked stays open:
   * the session is given back with nothing waiting, a confirmation is closed at the gateway, and
   * what is kept for the next answer is the reply without its question.
   */
  async #unread(work: Work, journal: Journal, kept: Kept, own: boolean): Promise<TurnResponse> {
    const { turnId, session } = work;
    const seen = kept.unseen ?? kept.response;
    const dialogue = closed(kept.dialogue);
    await this.#ends.close(work, journal, kept.dialogue.pending);
    // A later delivery of the same message is given this reply too, not the one with the question.
    if (kept.unseen) await session.keepResult(turnId, { response: seen, dialogue, ...(kept.message ? { message: kept.message } : {}), ...(kept.deeds ? { deeds: kept.deeds } : {}) });
    const notice = { turnId, text: seen.text, receiptIds: [...seen.receiptIds] };
    await session.release(turnId, dialogue, { add: notice, ...(own ? { told: (work.record.notices ?? []).map((one) => one.turnId) } : {}) });
    if (kept.message && !kept.aside) await caseOfTurn(this.#cases, work).then(({ cases }) => cases?.noteAnswer(seen.text, kept.deeds ?? [])).catch(() => undefined);
    return seen;
  }

  async #finish(received: Work, journal: Journal): Promise<TurnResponse> {
    const work = { ...received, ...(await caseOfTurn(this.#cases, received)) };
    const { scope, request, turnId, session, record, cases } = work;
    const log = this.#options.storage.events;
    const again = journal.resumed > 0;
    const { ending, dialogue, ordinary, unseen, runs, told, aside } = journal.resumed > this.#limits.maxResumes ? await this.#ends.givenUp(work, journal) : await this.#ends.conducted(work, journal);
    // The answer of a turn that was taken up again is kept for the next answer of the session. Every other answer begins with what was kept.
    const notices = again ? [] : (record.notices ?? []);
    const earlier = again ? [] : [...notices, ...(runs?.news() ?? []).map((text) => ({ turnId: '', text, receiptIds: [] }))];
    const whole = withNotices(ending, earlier, ending.response.locale);
    const stands = (await cases?.standing(ending.response.locale))?.text;
    // Should it not be known what there is, the answer says so: whoever waits for a person goes on waiting.
    const shown = await cases?.shown(ending.response.locale).catch((): Shown => NOT_KNOWN);
    const response = { ...onRecord(withStanding(whole.response, stands)), ...(shown?.view ? { handoff: shown.view } : {}) };
    const deeds = deedsOf(told ?? [], dialogue, response.timings.finishedAt);
    await session.keepResult(turnId, { response, dialogue, ...(unseen ? { unseen: onRecord(withStanding(withNotices(unseen, earlier, ending.response.locale).response, stands)) } : {}), ...(cases?.of.settings ? { message: cases.of.message, deeds } : {}), ...(aside ? { aside } : {}) });
    await journal.complete(traceData(whole.trace, sessionName(this.#crypto, tenantIdOf(scope), request.sessionId), this.#people.keyOf(scope, request.customer.id)));
    const { text, receiptIds } = ending.response;
    // Giving the session back is what ends the turn the ordinary way: only then is its question open.
    const released = await session.release(turnId, dialogue, again ? { add: { turnId, text, receiptIds: [...receiptIds] }, ...(aside ? { aside } : {}) } : { ...(aside ? { aside } : {}),  told: notices.map((one) => one.turnId), ordinary }).catch(async (error: unknown) => {
      // The store reported an error for the last write. Whether the write took effect is read back: if it did, the turn ended the ordinary way and its
      // reply is the one to give. If that cannot be read, a confirmation is declined at the gateway, and the customer is told that the turn was interrupted.
      const now = await session.read().catch(() => undefined);
      if (now && now.record.active?.turnId !== turnId && (again || !ordinary || now.record.last === turnId)) return true;
      if (!now) await this.#ends.close(work, journal, dialogue.pending);
      throw error;
    });
    // Another node holds the turn by now and ends it its own way: the answer is that node's.
    if (!released) throw new TurnLost();
    // Should this fail, the person does not see this one answer. What it says was given all the same.
    await cases?.noteAnswer(ending.response.text, deeds).catch(() => undefined);
    if (shown && !again) await cases?.fetched(shown).catch(() => undefined);
    await runs?.settle(scope, !again);
    // What the turn read and was told is not kept past its end: only how it was handled stays.
    await log.trim(scope, turnStream(turnId), (await log.bounds(scope, turnStream(turnId))).last).catch(() => undefined);
    work.watch.trace = whole.trace;
    // Counting never changes how a turn ends.
    try {
      if (!again) this.#options.onTurn?.(work.tenant, { ...sessionOf(work), trace: whole.trace });
    } catch { /* not counted */ }
    return response;
  }
}

export function createAgentRuntime(options: RuntimeOptions): AgentRuntime {
  return new Engine(options);
}
