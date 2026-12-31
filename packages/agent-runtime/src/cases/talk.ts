/**
 * A turn that is not the assistant's to answer: the message goes to the person who has the case,
 * or the customer leaves it. No route, no model, no action and no document, and nothing that
 * waited for an answer can be answered by it. Decision 0123.
 */
import { ErrorCodes, publicMessageFor, type ErrorCode, type JsonObject } from '@ameen/kernel';
import { basePart } from '../act.js';
import { closeAtGateway } from '../ending.js';
import { say, type MessageId } from '../messages.js';
import { closed } from '../question.js';
import { BY_RULES, type Part, type TurnContext } from '../types.js';
import { hasRoom } from './fold.js';
import type { CaseEvent, CaseState } from './types.js';
import type { CaseOfTurn } from './turn.js';
import { LEAVE, wordsOf } from './words.js';

const NOWHERE = { text: '', route: { decidedBy: 'none' as const, confidence: 0 }, slots: {}, chosenBy: BY_RULES };
const part = (status: Part['status'], text: string, code?: ErrorCode): Part =>
  basePart(NOWHERE, { outcome: status === 'refused' ? 'refused' : status === 'failed' ? 'failed' : 'none', status, text, ...(code === undefined ? {} : { error: { code, message: publicMessageFor(code), retryable: false } }) });

/** Nothing stays open, here or at the gateway. Says so when there was something. */
async function close(ctx: TurnContext): Promise<string[]> {
  const { question, filling, queue, pending } = ctx.dialogue;
  const had = question !== undefined || filling !== undefined || queue.length > 0;
  await closeAtGateway(ctx, pending).catch(() => undefined);
  ctx.dialogue = closed(ctx.dialogue);
  return had ? [say('caseClosing', ctx.locale)] : [];
}

type Given = 'given' | 'full' | 'gone' | 'lost' | 'unknown';

/** Adds the message to the case, when the person still has it. What became of it when the store failed in between is looked up. */
async function give({ cases, of: { scope }, line }: CaseOfTurn, { id }: CaseState): Promise<Given> {
  let how: Given = 'gone';
  const there = (state: CaseState | undefined): boolean => state?.lines.some(({ key }) => key === line.key) === true;
  try {
    await cases.change(scope, id, (state): CaseEvent[] | undefined => {
      how = there(state) ? 'given' : state.phase !== 'taken' ? 'gone' : hasRoom(state, 'customer', line.text) ? 'given' : 'full';
      return how === 'given' && !there(state) ? [{ type: 'line', data: line }] : undefined;
    });
    return how;
  } catch {
    return cases.store.read(scope, id).then((state) => (there(state) ? 'given' : state ? 'lost' : 'gone'), () => 'unknown' as const);
  }
}

const SAID: Readonly<Record<Exclude<Given, 'gone' | 'given'>, readonly [Part['status'], MessageId, ErrorCode]>> = {
  full: ['refused', 'caseNoRoom', ErrorCodes.UNAVAILABLE], lost: ['failed', 'caseNotGiven', ErrorCodes.UNAVAILABLE], unknown: ['failed', 'caseGivenUnknown', ErrorCodes.OUTCOME_UNKNOWN],
};

/** The message to the person who has the case. Nothing when nobody has it: then the assistant answers. */
async function relay(ctx: TurnContext, own: CaseOfTurn): Promise<Part[] | undefined> {
  const { before } = own;
  const { how } = (await ctx.journal.step('person', async () => ({ how: before ? await give(own, before) : 'gone' }))) as { readonly how: Given };
  if (how === 'gone') return undefined;
  own.aside = true;
  // A yes or a press was meant for something on a card. Nobody but the assistant could have carried it out.
  const pressed = ctx.request.input.kind === 'text' ? [] : [say('caseNotAnswered', ctx.locale)];
  const after = await close(ctx);
  if (how === 'given') return [part('with_person', [...pressed, ...after].join(' '))];
  const [status, id, code] = SAID[how];
  return [part(status, [say(id, ctx.locale), ...after].join(' '), code)];
}

type Left = { readonly how: 'left'; readonly caseId: string; readonly sequence: number; readonly text: string } | { readonly how: 'none' } | { readonly how: 'unknown' };
const leftOf = (state: CaseState, locale: string): Left => {
  const said = state.said.at(-1);
  return said?.end === 'left' ? { how: 'left', caseId: state.id, sequence: said.sequence, text: wordsOf(said, state, locale) } : { how: 'none' };
};

async function end(ctx: TurnContext, own: CaseOfTurn): Promise<Left> {
  const { cases, of: { scope, request, turnId }, before, ended } = own;
  // This turn ended it before it was taken up again.
  if (!before) return ctx.journal.resumed > 0 && ended.length > 0 ? leftOf(ended.at(-1) as CaseState, ctx.locale) : { how: 'none' };
  let record: number | undefined;
  try {
    const state = await cases.change(scope, before.id, async (now): Promise<CaseEvent[] | undefined> => {
      if (now.phase === 'closed') return undefined;
      const { customer } = request;
      record ??= await cases.audit(scope, now.id, 'runtime.case.closed', { end: 'left', turn: turnId, was: now.phase }, customer.id === undefined ? undefined : { kind: 'customer', id: customer.id });
      return [{ type: 'closed', data: { at: cases.at(), end: 'left', record } }];
    });
    return state ? leftOf(state, ctx.locale) : { how: 'none' };
  } catch (error) {
    const state = await cases.store.read(scope, before.id).catch(() => 'unknown' as const);
    if (state === 'unknown') return { how: 'unknown' };
    if (state?.phase === 'closed') return leftOf(state, ctx.locale);
    throw error;
  }
}

/** The customer no longer wants a person. Only they themselves say so. */
async function leave(ctx: TurnContext, own: CaseOfTurn): Promise<Part[]> {
  own.aside = true;
  if (!own.inPerson) {
    await ctx.audit('runtime.case.refused', `session:${ctx.sessionName}`, { requestId: ctx.turnId, act: 'leave', reason: 'not_the_customer' });
    return [part('refused', `${say('notAllowed', ctx.locale, { title: say('caseLeave', ctx.locale) })} ${publicMessageFor(ErrorCodes.FORBIDDEN)}`, ErrorCodes.FORBIDDEN)];
  }
  const left = (await ctx.journal.step('leave', async () => (await end(ctx, own)) as unknown as JsonObject)) as unknown as Left;
  if (left.how === 'unknown') return [part('failed', say('caseLeaveUnknown', ctx.locale), ErrorCodes.OUTCOME_UNKNOWN)];
  if (left.how === 'none') return [part('answered', say('nothingOpen', ctx.locale))];
  own.left = `${left.caseId}.${left.sequence}`;
  return [part('answered', [left.text, ...(await close(ctx))].join(' '))];
}

/**
 * The answer of a turn that a person is to give, or `undefined` for one of the assistant's. A turn
 * that is taken up again goes the way it went: its record says which, and not where the case
 * stands now.
 */
export async function toPerson(ctx: TurnContext): Promise<Part[] | undefined> {
  const own = ctx.cases;
  if (!own) return undefined;
  const { input } = ctx.request;
  if (input.kind === 'ui_action' && input.actionId === LEAVE) return leave(ctx, own);
  const next = ctx.journal.comes();
  if (next === undefined ? own.before?.phase !== 'taken' : next !== 'person') return undefined;
  return relay(ctx, own);
}
