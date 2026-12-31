/**
 * An action step of a run. It is written down before it is sent, under a key nobody used, and what
 * became of it is written with the next step. Whoever finds a request written down and no outcome
 * closes its key first: only what can no longer be carried out is asked for again. Decision 0122.
 */
import { ErrorCodes, type ActionDef, type ActionOutcome, type JsonObject } from '@ameen/kernel';
import { consentTo } from '../act.js';
import { alwaysAsked, answerForRun, lookupForRun, requestForRun, withdrawForRun, type Answered } from '../gate.js';
import { say } from '../messages.js';
import { localized } from '../text.js';
import { BY_RULES, type TurnContext } from '../types.js';
import type { Move } from './moves.js';
import { BOUNDS, type Sending, type StepView } from './types.js';
import { RunFault, argumentsOf, digestOf, lasts, stepOf, worthKeeping } from './values.js';
import type { Walk } from './walk.js';

interface Asked {
  readonly step: StepView;
  readonly action: ActionDef;
  readonly args: JsonObject;
  readonly digest: string;
  readonly agentId: string;
}

const titleOf = (walk: Walk, action: ActionDef): string => localized(action.title, walk.locale) || action.id;

/** Answers that say that no action was started. */
const NOTHING_STARTED: ReadonlySet<Answered['status']> = new Set(['confirmation_required', 'step_up_required', 'denied', 'held']);

/** What an action step asks for, with the values as they are now. */
export function askedBy(walk: Walk, step: StepView): Asked {
  const { view } = walk.caller;
  const action = view.actions.get(step.action ?? '');
  const home = view.home(step.action ?? '');
  if (!action || !home) throw new RunFault('action_missing');
  const args = argumentsOf(walk.record.flow, step, action, walk.record.values);
  return { step, action, args, digest: digestOf(walk.stage.crypto, action, args), agentId: home.agent.id };
}

/** Whether the customer still has to say yes to this. Not for a read, and not where the gateway puts the question itself. */
export const needsYes = (walk: Walk, { action, digest, step }: Asked, covered: boolean): boolean =>
  action.access === 'write' && step.kind !== 'notify' && (covered || !alwaysAsked(action)) && walk.record.assent?.digest !== digest;

export const askYes = (walk: Walk, { digest, step }: Asked): Move => (walk.record.wait?.what === 'assent' && walk.record.wait.digest === digest ? walk.keep(walk.record.wait) : { to: 'wait', wait: { for: 'customer', what: 'assent', covers: step.id, digest, until: walk.patience } });

/** The step came to nothing. A notification that was not sent holds nothing up. */
function failure(walk: Walk, step: StepView, reason: string, line = true): Move {
  if (step.kind === 'notify') return { to: 'next', step: step.next, failed: reason };
  if (line) walk.tell({ text: say('failed', walk.locale, { title: titleOf(walk, walk.caller.view.actions.get(step.action ?? '') ?? ({ id: step.action ?? '', title: {} } as ActionDef)) }) });
  return { to: 'next', step: step.onFailure, failed: reason };
}

/** It was not sent. That is on record as for every other request. */
async function refused(walk: Walk, step: StepView, action: string, reason: string): Promise<Move> {
  await walk.audit('runtime.action.refused', { action, reason });
  return failure(walk, step, reason);
}

/** The run ends because its customer wants no more of it. What it asked for is closed first; where that was carried out, or may have been, the run goes on with it. */
export async function cancelled(walk: Walk): Promise<Move> {
  const end: Move = { to: 'end', end: 'cancelled', reason: 'customer' };
  return walk.record.sending ? closeFirst(walk, walk.record.sending, () => end) : end;
}

/** The step cannot be asked for without its customer: the run waits until they write again. */
const forCustomer = (walk: Walk, returned?: true): Move =>
  ({ to: 'wait', wait: { for: 'customer', what: 'presence', until: walk.until(BOUNDS.customerMs) }, changes: { sending: undefined, returned: returned ?? walk.record.returned } });

export async function atAction(walk: Walk, step: StepView): Promise<Move> {
  const { record, stage, caller } = walk;
  const asked = askedBy(walk, step);
  const { action, args, digest, agentId } = asked;
  const covered = record.approved?.step === step.id;
  // Staff approved something, and it is no longer that: another version of the action.
  if (covered && (record.approved?.digest !== digest || needsYes(walk, asked, true))) return failure(walk, step, 'changed');
  const consent = await consentTo(caller, action);
  if (consent === 'unknown') return { to: 'stay', look: walk.now + BOUNDS.lookAgainMs };
  if (consent === 'missing') return refused(walk, step, action.id, 'consent');
  if (needsYes(walk, asked, false)) return askYes(walk, asked);
  if (action.access === 'write' && step.kind !== 'notify' && alwaysAsked(action) && !stage.here) return record.wait ? walk.keep(record.wait) : forCustomer(walk);
  // It needed the customer before, and they are not there.
  if (record.wait?.what === 'presence' && !stage.here) return walk.keep(record.wait);
  const attempt = (record.tries ?? 0) + 1;
  const sending: Sending = { step: step.id, taken: record.taken, attempt, key: `run:${record.id}:${record.taken}:${attempt}`, action: action.id, digest, args, since: new Date(walk.now).toISOString(), ...(stage.here ? { present: true } : {}) };
  await walk.save({ sending, tries: attempt, wait: undefined, waitsFor: 'nobody' });
  const before = walk.wrote;
  walk.wrote = before || action.access === 'write';
  const answer = await requestForRun(caller, { action, args, level: action.minStrategyLevel, agentId, ...(walk.record.assent ? { yes: walk.record.assent.digest } : {}) }, sending.key);
  if (NOTHING_STARTED.has(answer.status)) walk.wrote = before;
  return outcomeOf(walk, answer);
}

/** A question of the gateway that a second person has to answer. */
const forSecond = (answer: ActionOutcome): boolean => answer.status === 'confirmation_required' && answer.confirmation.summary.props['dualControl'] === true;

/** The gateway wants a yes to what was requested. */
async function confirming(walk: Walk, answer: Extract<ActionOutcome, { status: 'confirmation_required' }>, step: StepView, action: ActionDef, sending: Sending): Promise<Move> {
  const { stage, caller } = walk;
  if (step.kind === 'notify') return closeFirst(walk, sending, () => failure(walk, step, 'confirmation'));
  if (forSecond(answer)) return walk.keep({ for: 'second', until: Math.max(walk.now + BOUNDS.lookAgainMs, Math.min(walk.until(BOUNDS.customerMs), Date.parse(answer.confirmation.expiresAt))) }, walk.now + BOUNDS.lookAgainMs);
  if (!stage.here) return closeFirst(walk, sending, () => forCustomer(walk));
  const waiting = { token: answer.confirmation.token, key: sending.key, action, level: action.minStrategyLevel, chosenBy: BY_RULES };
  // The very question the customer has just answered. They are not asked it twice.
  if (stage.yes === sending.digest && answer.confirmation.summary.props['prompt'] === undefined) {
    // The question was no write. The yes to it may be one, whatever is heard of it.
    walk.wrote = true;
    return outcomeOf(walk, await answerForRun(caller as TurnContext, waiting, true));
  }
  walk.asks = { confirmation: answer.confirmation, key: sending.key, receiptId: answer.receiptId };
  return { to: 'wait', wait: { for: 'customer', what: 'presence', until: walk.patience } };
}

/** What an answer of the gateway means for the run. */
export async function outcomeOf(walk: Walk, answer: Answered): Promise<Move> {
  const { record, stage, caller } = walk;
  const { sending, flow } = record;
  const step = stepOf(flow, sending?.step ?? '');
  const action = caller.view.actions.get(sending?.action ?? '');
  if (!sending || !step) throw new RunFault('step_missing');
  if (answer.status === 'unknown' || answer.status === 'interrupted') return closed(walk, sending, step);
  if (answer.status === 'error') {
    // The turn has no time left: nothing was sent, and the job goes on with it.
    if (walk.now - caller.attemptAt > caller.limits.turnTimeoutMs) return closeFirst(walk, sending, () => ({ to: 'stay', look: walk.now, changes: { sending: undefined } }));
    return closed(walk, sending, step);
  }
  // The gate let nothing out.
  if (answer.status === 'held') {
    const later = (): Move => ({ to: 'stay', look: walk.now + BOUNDS.lookAgainMs, changes: { sending: undefined } });
    // It may be the yes to a question of the gateway that was held, and that question is closed.
    if (answer.reason === 'mode') return sending.present ? closeFirst(walk, sending, later) : later();
    return refused(walk, step, sending.action, answer.reason);
  }
  if (answer.status === 'confirmation_required' && action) return confirming(walk, answer, step, action, sending);
  if ('error' in answer && answer.error.code === ErrorCodes.OUTCOME_UNKNOWN) return unknown(walk, sending, step);
  const about = action ? { about: { action, args: sending.args, level: action.minStrategyLevel, agentId: caller.view.home(action.id)?.agent.id ?? '', answer } } : {};
  const receipts = { receipts: [...record.receipts, answer.receiptId] };
  if (answer.status === 'executed') {
    const write = action?.access !== 'read';
    const own = localized(step.text, walk.locale);
    if (step.kind !== 'notify') walk.tell({ text: own || (write ? say('done', walk.locale, { title: action ? titleOf(walk, action) : sending.action }) : ''), ...(own ? { own: true as const } : {}), ...about });
    const facts = { ...receipts, ...(write ? { acted: true as const } : {}) };
    if (step.kind === 'notify') return { to: 'next', step: step.next, changes: facts };
    const { values, whole } = worthKeeping(flow, step.id, answer.result);
    // What an earlier visit of the step gave is not what it gives now.
    return { to: 'next', step: step.next, ...(whole ? {} : { notKept: true as const }), changes: { ...facts, values: { ...record.values, [step.id]: values } }, least: { ...facts, values: { ...record.values, [step.id]: {} } } };
  }
  const missing = (answer.status === 'denied' || answer.status === 'failed') && answer.error.code === ErrorCodes.CREDENTIAL_MISSING;
  if (step.kind !== 'notify' && (answer.status === 'step_up_required' || missing)) {
    if (!stage.here) return forCustomer(walk);
    if (answer.status === 'step_up_required' && !record.returned) {
      walk.tell({ text: say('stepUp', walk.locale, { title: action ? titleOf(walk, action) : sending.action }), ...about });
      return forCustomer(walk, true);
    }
  }
  if (step.kind !== 'notify') walk.tell({ text: say(answer.status === 'escalated' ? 'escalated' : 'failed', walk.locale, { title: action ? titleOf(walk, action) : sending.action }), ...about });
  if (step.kind !== 'notify' && answer.status === 'escalated') await walk.handOn('policy', answer.queue, { action: sending.action, receipt: answer.receiptId });
  const move = failure(walk, step, 'error' in answer ? answer.error.code : answer.status, false);
  return { ...move, changes: { ...receipts, ...(answer.status === 'escalated' ? { acted: true } : {}) } } as Move;
}

/** Nobody knows whether it was carried out. Staff find out, and the run waits for what they record. */
function unknown(walk: Walk, sending: Sending, step: StepView): Move {
  if (step.kind === 'notify') return failure(walk, step, ErrorCodes.OUTCOME_UNKNOWN);
  const { wait } = walk.record;
  if (wait?.for === 'outcome') return walk.now >= wait.until ? notKnown(walk, sending) : walk.keep(wait, walk.now + BOUNDS.outcomeLookMs);
  const action = walk.caller.view.actions.get(sending.action);
  walk.tell({ text: say('unknownOutcome', walk.locale, { title: action ? titleOf(walk, action) : walk.title }) });
  return { ...walk.keep({ for: 'outcome', until: walk.now + BOUNDS.outcomeMs }, walk.now + BOUNDS.outcomeLookMs), changes: { acted: true } } as Move;
}

function notKnown(walk: Walk, sending: Sending): Move {
  const action = walk.caller.view.actions.get(sending.action);
  walk.tell({ text: say('unknownOutcome', walk.locale, { title: action ? titleOf(walk, action) : walk.title }) });
  return { to: 'end', end: 'unknown', reason: ErrorCodes.OUTCOME_UNKNOWN };
}

const agentFor = (walk: Walk, sending: Sending): string => walk.caller.view.home(sending.action)?.agent.id ?? 'agent-runtime';

/** Closes the key, and goes on only when nothing can come of it any more. */
async function closeFirst(walk: Walk, sending: Sending, then: () => Move): Promise<Move> {
  const { caller, record: { flow } } = walk;
  const step = stepOf(flow, sending.step);
  if (!step) throw new RunFault('step_missing');
  const found = await withdrawForRun(caller, { key: sending.key, action: sending.action, args: sending.args, agentId: agentFor(walk, sending) });
  if (found.state === 'settled') return outcomeOf(walk, found.outcome);
  // Of a read that is still under way nothing can come but an answer nobody waits for.
  const read = caller.view.actions.get(sending.action)?.access === 'read';
  if (found.state === 'in_progress' && !read) return unknown(walk, sending, step);
  return then();
}

/** A request that was cut off: it is made again under another key, three times at most. */
const closed = (walk: Walk, sending: Sending, step: StepView): Promise<Move> =>
  closeFirst(walk, sending, () => {
    const cut = (walk.record.cut ?? 0) + 1;
    return cut >= BOUNDS.attempts ? failure(walk, step, 'interrupted') : { to: 'again', changes: { sending: undefined, cut, wait: undefined, waitsFor: 'nobody' } };
  });

/** What became of the request a run was left with. `undefined`: nothing, and the step begins anew. */
export async function resolveSending(walk: Walk): Promise<Move | undefined> {
  const { record, caller, now } = walk;
  const { wait } = record;
  const sending = record.sending as Sending;
  const step = stepOf(record.flow, sending.step);
  if (!step) throw new RunFault('step_missing');
  // The gateway keeps its records for days, not for ever. An old one is asked about before anything is concluded from it.
  const old = now - Date.parse(sending.since) > BOUNDS.resendMs;
  if (old || wait?.for === 'outcome' || (wait?.for === 'second' && now < wait.until)) {
    const found = await lookupForRun(caller, sending.key);
    if (found.state === 'settled') return outcomeOf(walk, found.outcome);
    if (wait?.for === 'second' && now < wait.until) return walk.keep(wait, now + BOUNDS.lookAgainMs);
    const read = caller.view.actions.get(sending.action)?.access === 'read';
    // The gateway asked the customer, and they did not answer: a yes takes the wait away before it is sent, so nothing was started. That the gateway forgot its question says no more than that.
    const unanswered = wait?.for === 'customer' && wait.what === 'presence';
    if (!read && (found.state === 'in_progress' || (found.state === 'none' && !unanswered))) return unknown(walk, sending, step);
  }
  if (wait?.for === 'second') return closeFirst(walk, sending, () => failure(walk, step, 'second_person'));
  if (wait?.for !== 'customer') return closed(walk, sending, step);
  // The question of the gateway was not answered in its session.
  if (now >= wait.until) return closeFirst(walk, sending, () => walk.over('expired', 'runTooLate', lasts(record)));
  if (!walk.stage.here) return walk.keep(wait);
  return closeFirst(walk, sending, () => ({ to: 'again', changes: { sending: undefined } }));
}
