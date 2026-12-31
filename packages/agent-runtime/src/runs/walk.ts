/**
 * Takes a run from step to step. Whoever does it holds the run; every state it comes to is written
 * before the next is begun. What an action step does is in `action.ts`, what staff decide on in
 * `approval.ts`. Decision 0122.
 */
import { AUTH_LEVELS, canonicalJson, withTenant, type ConfirmationRequest, type CryptoRegistry, type JsonObject, type JsonValue, type Locale } from '@ameen/kernel';
import type { Asked, Handed } from '../cases/cases.js';
import type { CaseWhy } from '../cases/types.js';
import type { Answered } from '../gate.js';
import { say } from '../messages.js';
import { localized } from '../text.js';
import type { Caller } from '../types.js';
import { atAction, cancelled, outcomeOf, resolveSending } from './action.js';
import { atApproval } from './approval.js';
import { changed, endState, nextState, withSaid, type Changes, type Move, type Said } from './moves.js';
import type { Held, RunStore } from './store.js';
import { BOUNDS, spanMs, type RunRecord, type StepView, type Wait } from './types.js';
import { RunFault, holds, lasts, stepOf, underWay } from './values.js';

export interface Stage {
  readonly caller: Caller;
  readonly runs: RunStore;
  readonly crypto: CryptoRegistry;
  /** The customer is there, in person: what the run asks them is shown now. */
  readonly here: boolean;
  /** Brings something to people. Without it the tenant has no queue. */
  readonly handOn?: (asked: Omit<Asked, 'message'>) => Promise<Handed>;
  /** The digest of what the customer said yes to with the message of this turn. */
  readonly yes?: string;
}

/** What the customer answered to the question of the run. */
export interface Answer {
  readonly values?: JsonObject;
  /** The gateway's answer to the yes to its question. */
  readonly outcome?: Answered;
  /** They want no more of it. */
  readonly cancel?: true;
}

/** A question of the gateway for the customer who is there. Its token goes to the session and to no run. */
export interface GatewayAsks {
  readonly confirmation: ConfirmationRequest;
  readonly key: string;
  readonly receiptId: string;
}

/** Every action a run may still come to. */
function ahead(record: RunRecord): string[] {
  const seen = new Set<string>();
  const found = new Set<string>();
  const queue = [record.at];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const step = seen.has(id) ? undefined : stepOf(record.flow, id);
    seen.add(id);
    if (!step) continue;
    if (step.action !== undefined) found.add(step.action);
    queue.push(...[step.next, step.onFailure, step.onRefused, step.onExpired, ...(step.cases ?? []).map(({ next }) => next)].filter((next) => next !== undefined));
  }
  return [...found];
}

export class Walk {
  readonly stage: Stage;
  held: Held;
  /** What is to be said, in order. */
  readonly said: Said[] = [];
  asks?: GatewayAsks;
  #fresh: Said[] = [];
  #handed = false;
  answer: Answer;
  /** A write or a yes was given to the gateway: whoever does not see the end of it cannot say that nothing was changed. */
  wrote = false;

  constructor(stage: Stage, held: Held, answer: Answer = {}) {
    this.stage = stage;
    const { record } = held;
    const { authLevel } = stage.caller.request.customer;
    this.held = stage.here && AUTH_LEVELS.indexOf(authLevel) > AUTH_LEVELS.indexOf(record.level) ? { ...held, record: { ...record, level: authLevel } } : held;
    this.answer = answer;
  }

  get record(): RunRecord {
    return this.held.record;
  }
  get caller(): Caller {
    return this.stage.caller;
  }
  get now(): number {
    return this.caller.now();
  }
  get title(): string {
    return localized(this.record.flow.title, this.locale) || this.record.flow.id;
  }
  /** The language of the turn, or the one the run began in. */
  get locale(): Locale {
    return this.stage.here ? ((this.caller as { locale?: Locale }).locale ?? this.record.locale) : this.record.locale;
  }

  tell(line: Said): void {
    this.said.push(line);
    this.#fresh.push(line);
  }

  /**
   * Gives the run to people, and tells the customer what is true of that then. A step that is taken
   * again after a stop finds the case it opened: its id is made from the run and the place of the step.
   */
  async handOn(why: CaseWhy, queue?: string, about: { readonly action?: string; readonly receipt?: string } = {}): Promise<void> {
    const { id, taken } = this.record;
    const handed = await this.stage.handOn?.({ seed: `run:${id}:${taken}`, why, ...(queue === undefined ? {} : { queue }), about: { run: id, ...about } });
    // Said once, however many steps of one go come to people.
    if (!this.#handed) this.tell({ text: handed?.text ?? say('nobodyTold', this.locale), handedOff: true });
    this.#handed = true;
  }

  /** A time limit of the run, which is never past the end of the run itself. */
  until(ms: number): number {
    return Math.min(this.now + ms, Date.parse(this.record.startedAt) + BOUNDS.runMs);
  }

  /** For how long the customer is waited for. While nothing has happened yet, for as long as any question of a conversation is open. */
  get patience(): number {
    return this.until(underWay(this.record) ? BOUNDS.customerMs : this.caller.limits.dialogueMs);
  }

  async audit(type: string, data: JsonObject): Promise<number> {
    const { options, scope } = this.caller;
    const { id, flow } = this.record;
    const ref = await options.ledger.append(scope, { type, actor: { kind: 'system', id: 'agent-runtime' }, subject: `run:${id}`, data: { workflow: flow.id, step: this.record.at, ...data }, occurredAt: new Date(this.now).toISOString() });
    return ref.sequence;
  }

  /** Writes a state in the middle of a step. */
  async save(changes: Changes): Promise<void> {
    await this.#write(changed(this.record, changes), (next) => this.stage.runs.save(this.caller.scope, this.held, next), changes.sending === undefined);
  }

  /**
   * Writes a state, with what is to be said. Nothing is sent, asked or waited for that would leave no
   * room to write what comes of it: only the answer to a request may take the last of the space.
   */
  async #write(record: RunRecord, how: (next: RunRecord) => Promise<Held>, answered = this.record.sending !== undefined): Promise<void> {
    const next = withSaid(record, this.#fresh);
    if (!answered && next.waitsFor !== 'ended' && canonicalJson(next as unknown as JsonObject).length > BOUNDS.runChars - BOUNDS.roomChars) throw new RunFault('too_large');
    this.held = await how(next);
    this.#fresh = [];
  }

  /** Goes on until the run waits, ends, or has taken as many steps as it may at one go. */
  async go(): Promise<void> {
    await withTenant(this.caller.tenant, async () => {
      for (let count = 1; ; count += 1) {
        const move = await this.#moved();
        if (await this.#settle(move, count).catch((error: unknown) => (error instanceof RunFault ? this.#settle(this.#unwritten(error, move), count) : Promise.reject(error)))) return;
      }
    });
  }

  fault({ reason }: RunFault, facts: Changes = {}): Move {
    // After something was carried out it is not said that all of it was not.
    this.tell({ text: say(facts.acted === true || this.record.acted === true ? 'runEnded' : 'failed', this.locale, { title: this.title }) });
    return { to: 'end', end: 'failed', reason, changes: facts };
  }

  /** What a step came to cannot be written as it is. The run ends, and what the gateway answered stays with it. */
  #unwritten(error: RunFault, move: Move): Move {
    const { receipts, acted } = 'changes' in move ? (move.changes ?? {}) : {};
    const facts: Changes = { ...(receipts ? { receipts } : {}), ...(acted ? { acted } : {}) };
    // It waits for the end of a request: that is not known, and not "failed".
    if (move.to === 'wait' && this.record.sending && !('sending' in (move.changes ?? {}))) return { to: 'end', end: 'unknown', reason: error.reason, changes: { ...facts, acted: true } };
    return this.fault(error, facts);
  }

  async #moved(): Promise<Move> {
    try {
      return await this.#move();
    } catch (error) {
      if (error instanceof RunFault) return this.fault(error);
      throw error;
    }
  }

  /** Writes what a step came to. `true` when the run is left. */
  async #settle(move: Move, count: number): Promise<boolean> {
    const { runs, caller } = { ...this.stage };
    const { scope } = caller;
    const at = new Date(this.now).toISOString();
    if (move.to === 'again') return this.save(move.changes).then(() => count >= BOUNDS.atOnce && this.#leave(this.record, this.now));
    if (move.to === 'stay') return this.#leave(changed(this.record, move.changes ?? {}), move.look);
    if (move.to === 'wait') return this.#leave(changed(this.record, { ...move.changes, wait: move.wait, waitsFor: move.wait.for }), move.look);
    if (move.to === 'end') {
      await this.audit('runtime.run.ended', { end: move.end, ...(move.reason === undefined ? {} : { reason: move.reason }) });
      return this.#leave(endState(this.record, move, at));
    }
    const { least } = move;
    const go = async (record: RunRecord): Promise<boolean> => {
      if (count >= BOUNDS.atOnce) return this.#leave(record, this.now);
      await this.#write(record, (next) => runs.save(scope, this.held, next));
      return false;
    };
    return go(nextState(this.record, move, at)).catch((error: unknown) => (error instanceof RunFault && least ? go(nextState(this.record, { ...move, changes: least, notKept: true }, at)) : Promise.reject(error)));
  }

  async #leave(record: RunRecord, look?: number): Promise<true> {
    await this.#write(record, (next) => this.stage.runs.leave(this.caller.scope, this.held, next, look));
    return true;
  }

  async #move(): Promise<Move> {
    const { record, now } = this;
    const { outcome, values, cancel } = this.answer;
    this.answer = {};
    if (cancel) return cancelled(this);
    const mode = await this.caller.modeNow();
    if (outcome !== undefined && record.sending) return outcomeOf(this, outcome);
    if (mode === 'stopped') return { to: 'stay', look: now + BOUNDS.lookAgainMs };
    // What was on its way comes first: whatever else is to be said, that may have happened.
    const settled = record.sending ? await resolveSending(this) : undefined;
    if (settled) return settled;
    if (now >= Date.parse(record.startedAt) + BOUNDS.runMs) throw new RunFault('too_long');
    if (record.taken >= BOUNDS.steps) throw new RunFault('too_many_steps');
    const { view } = this.caller;
    if (!view.flows.some(({ id, pack }) => id === record.flow.id && pack === record.flow.pack) || ahead(record).some((id) => !view.home(id))) return this.over('withdrawn', 'runEnded');
    if (record.wait?.for === 'customer' && now >= record.wait.until) return this.over('expired', 'runTooLate', lasts(record));
    const step = stepOf(record.flow, record.at);
    if (!step) throw new RunFault('step_missing');
    return this.#at(step, mode === 'safe', values);
  }

  /** The end of a run that did not come to its last step. */
  over(end: 'withdrawn' | 'expired', id: 'runEnded' | 'runTooLate', aloud = true): Move {
    if (aloud) this.tell({ text: say(id, this.locale, { title: this.title }) });
    return { to: 'end', end };
  }

  #at(step: StepView, safe: boolean, values: JsonObject | undefined): Move | Promise<Move> {
    const text = localized(step.text, this.locale);
    // Safe mode asks nothing and changes nothing. A read passes where the gate lets it.
    if (safe && (['ask', 'approval', 'notify'].includes(step.kind) || this.caller.view.actions.get(step.action ?? '')?.access === 'write')) return { to: 'stay', look: this.now + BOUNDS.lookAgainMs };
    switch (step.kind) {
      case 'ask': return this.#atAsk(step, values, text);
      case 'action':
      case 'notify': return atAction(this, step);
      case 'approval': return atApproval(this, step, text);
      case 'wait': return this.#atWait(step, text);
      case 'branch': return { to: 'next', step: (step.cases ?? []).find((one) => holds(one, this.record.values, this.record.flow))?.next ?? step.next };
      case 'say':
        this.tell({ text });
        return { to: 'next', step: step.next };
      case 'handoff':
        this.tell({ text: text || say('needsPerson', this.locale, { title: this.title }) });
        return this.handOn('workflow', step.queue).then((): Move => ({ to: 'end', end: 'handed_off', ...(step.queue === undefined ? {} : { queue: step.queue }) }));
      case 'end':
        this.tell({ text });
        return { to: 'end', end: 'completed' };
      default: throw new RunFault('step_unknown');
    }
  }

  /** Values are asked for one after the other. Those of an earlier visit do not count. */
  #atAsk(step: StepView, given: JsonObject | undefined, text: string): Move {
    const { record } = this;
    if (record.wait && given === undefined) return this.keep(record.wait);
    const known: Record<string, JsonValue> = { ...(record.wait ? record.values[step.id] : {}), ...given };
    const values = { ...record.values, [step.id]: known };
    const missing = (step.slots ?? []).find(({ name, required }) => required && known[name] === undefined);
    if (!missing) return { to: 'next', step: step.next, changes: { values } };
    if (!record.wait && text !== '') this.tell({ text });
    return { to: 'wait', wait: { for: 'customer', what: 'value', slot: missing.name, until: this.patience }, changes: { values } };
  }

  #atWait(step: StepView, text: string): Move {
    const { record, now } = this;
    const { event } = step;
    if (event !== undefined && record.events.includes(event)) return { to: 'next', step: step.next, changes: { events: record.events.filter((one) => one !== event) } };
    if (!record.wait) {
      this.tell({ text });
      return { to: 'wait', wait: { for: event === undefined ? 'time' : 'event', until: this.until(spanMs(step.within ?? '')), ...(event === undefined ? {} : { event }) } };
    }
    if (now < record.wait.until) return this.keep(record.wait);
    return { to: 'next', step: event === undefined ? step.next : step.onExpired, ...(event === undefined ? {} : { failed: 'expired' }) };
  }

  /** The run goes on waiting for what it waits for. */
  keep(wait: Wait, look?: number): Move {
    return { to: 'wait', wait, ...(look === undefined ? {} : { look }) };
  }
}
