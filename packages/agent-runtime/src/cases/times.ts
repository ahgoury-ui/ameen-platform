/** What the job of a case does: puts right what somebody left behind, sends what a channel can send by itself, and does what is due though nobody does anything. Decision 0123. */
import { isPlatformError, type HandoffMessage, type OutboundPort, type OutboundTarget, type TenantScope } from '@ameen/kernel';
import type { Switches } from '../switches.js';
import type { Cases } from './cases.js';
import { allGiven, dueOf, isGiven, levelThere, reaches } from './fold.js';
import type { CaseEvent, CaseState } from './types.js';
import { titled, wordsOf } from './words.js';

const TRIES = 5;
const FIRST_WAIT_MS = 1000;
/** How soon a message is tried again that could not go out because everything is stopped. */
const STOPPED_MS = 60_000;

export interface TimesDeps {
  readonly cases: Cases;
  readonly switches: Switches;
  readonly wait: (ms: number) => Promise<void>;
  readonly outbound?: OutboundPort;
}

/** Whether a channel of this conversation can be written to. */
export const canSend = ({ outbound }: Pick<TimesDeps, 'outbound'>, scope: TenantScope, { opening: { channel } }: CaseState): boolean => channel !== undefined && outbound?.canSend(scope, channel) === true;

/** Tries until it was sent, or the channel says that trying again is of no use. Gives why it was not. */
async function tried(deps: TimesDeps, send: () => Promise<void>): Promise<'sent' | { readonly why: string }> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await send();
      return 'sent';
    } catch (error) {
      const { final, reason } = (isPlatformError(error) ? error.details : undefined) ?? {};
      if (attempt >= TRIES || final === true) return { why: typeof reason === 'string' && /^[a-z_]{1,40}$/.test(reason) ? reason : 'failed' };
      await deps.wait(FIRST_WAIT_MS * 2 ** (attempt - 1));
    }
  }
}

/** What the customer does not have of their earlier cases, the first of each: whoever names a message that is sent now has none of that by it. */
async function waitingBefore(cases: Cases, scope: TenantScope, state: CaseState): Promise<string[]> {
  if (allGiven(state)) return [];
  const { ended } = await cases.store.of(scope, state.opening.key);
  return ended.filter(({ id }) => id !== state.id).flatMap((one) => one.said.filter(({ sequence }) => !isGiven(one, sequence)).slice(0, 1).map(({ sequence }) => `${one.id}.${sequence}`));
}

/**
 * Sends what the customer does not have yet, one after the other, each with its id. After each it
 * is noted, so that a process that dies in between sends one again and not all. What needs a
 * higher level than the conversation has is not sent, and nothing a person wrote after it. What
 * became of the case is: nobody is left to believe that a person answers.
 */
async function sendAll(deps: TimesDeps, scope: TenantScope, found: CaseState): Promise<CaseState> {
  let state = found;
  const { cases, outbound } = deps;
  const { channel, locale, customerId } = state.opening;
  if (!outbound || !channel || !canSend(deps, scope, state)) return state;
  const to: OutboundTarget = { channel, locale, ...(customerId === undefined ? {} : { customerId }) };
  // A level nobody can tell is the lowest: what needs more waits.
  const level = outbound.level ? await outbound.level(scope, to).catch(() => 'anonymous' as const) : undefined;
  const before = await waitingBefore(cases, scope, state);
  let behind: string | undefined;
  for (const said of state.said) {
    if (isGiven(state, said.sequence)) continue;
    if (state.stuck !== undefined && !isGiven(state, state.stuck)) break;
    // The customer reads on their channel that something waits, once a turn of theirs is answered there.
    if (behind === undefined && !reaches(level ?? levelThere(state), said.level)) {
      behind = `${state.id}.${said.sequence}`;
      await outbound.waits?.(scope, to, behind).catch(() => undefined);
    }
    if (behind !== undefined && said.what === 'message') continue;
    if ((await deps.switches.mode(scope).catch(() => 'stopped' as const)) === 'stopped') {
      await cases.store.soon(scope, state.id, cases.now + STOPPED_MS);
      break;
    }
    const message: HandoffMessage = { id: `${state.id}.${said.sequence}`, at: said.at, from: said.what === 'message' ? 'person' : 'platform', name: titled(said.title, locale, state.queue), text: wordsOf(said, state, locale) };
    const sent = await tried(deps, () => outbound.send(scope, to, message));
    const next = await cases.change(scope, state.id, (now) => (isGiven(now, said.sequence) ? undefined : [{ type: 'sent', data: { upTo: said.sequence, ...(sent === 'sent' ? {} : { failed: true as const, why: sent.why }), ...(behind === undefined ? {} : { alone: true as const }), ...(before.length === 0 && behind === undefined ? {} : { behind: [...before, ...(behind === undefined ? [] : [behind])] }) } }]));
    if (!next) return state;
    state = next;
  }
  if (state.phase === 'closed' && allGiven(state)) await cases.store.told(scope, state);
  return state;
}

/** What is due now is done, over the case as it is then: whoever did something in the same moment may have been first. */
async function doDue(cases: Cases, scope: TenantScope, id: string): Promise<CaseState | undefined> {
  const due = async (state: CaseState): Promise<readonly CaseEvent[] | undefined> => {
    const next = dueOf(state);
    if (!next || next.at > cases.now || next.what === 'emptied') return undefined;
    const at = cases.at();
    if (next.what === 'not_in_time') {
      const record = await cases.audit(scope, id, 'runtime.case.released', { how: 'not_in_time', queue: state.queue, had: state.holder?.id ?? '' });
      return [{ type: 'released', data: { at, how: 'not_in_time', queue: state.queue, title: state.title, record } }];
    }
    return [{ type: 'closed', data: { at, end: next.what, record: await cases.audit(scope, id, 'runtime.case.closed', { end: next.what, was: state.phase }) } }];
  };
  return cases.change(scope, id, due);
}

/**
 * Looks at a case. A job that comes early does nothing but see to it that another comes in time;
 * one that comes late changes only what is due then.
 */
export async function lookAt(deps: TimesDeps, scope: TenantScope, { caseId, at }: { readonly caseId: string; readonly at?: number }): Promise<'done' | 'nothing' | 'gone'> {
  const { cases } = deps;
  const { store } = cases;
  const found = await store.settle(scope, caseId);
  if (!found) return 'gone';
  const state = await sendAll(deps, scope, found);
  const due = dueOf(state);
  if (!due) return 'nothing';
  if (due.at > cases.now) {
    // A clock that was set back, or another node's: this is the job for that very time, and there is no other.
    await store.wake(scope, state, at === due.at);
    return 'nothing';
  }
  if (due.what === 'emptied') {
    await store.empty(scope, state);
    return 'done';
  }
  const after = await doDue(cases, scope, caseId);
  if (after) await sendAll(deps, scope, after);
  return 'done';
}
