/**
 * What a session has open: a request that waits for a value, a write that waits for a yes, and
 * requests that wait for those. This file takes the customer's next message as the answer it is:
 * a value, a choice, a correction, a cancellation, a yes or a no.
 */
import { ErrorCodes, isPlatformError, publicMessageFor, withTenant, type ActionDef, type ActionOutcome, type AutonomyLevel, type JsonValue, type PublicError, type SlotDef } from '@ameen/kernel';
import { basePart, partOf, remember, withoutFilling, type Intent, type Ready } from './act.js';
import { say, sayings } from './messages.js';
import { createMatcher } from './patterns.js';
import { routeByData, type Route } from './router.js';
import { askable, choiceFor, fromHints, valueFor } from './slots.js';
import { isRecord } from './text.js';
import type { Filling, Part, SlotValue, TurnContext } from './types.js';

const CORRECTION = /^(no|not|nope|actually|sorry|i meant|i mean|change|make it|rather|لا|بل|أقصد|اقصد|غيّر|غير)\b/iu;
const OTHER = /^(no[, ]+)?(the )?other( one)?[.! ]*$|^(لا[، ]+)?(الآخر|الأخرى|الاخر|الاخرى)[.! ]*$/iu;

export function routeOfAction(ctx: TurnContext, action: ActionDef, decidedBy: Route['decidedBy'] = 'dialogue', ruleId?: string): Route {
  const home = ctx.view.home(action.id);
  return { ...(home ? { agent: home.agent, subAgent: home.subAgent } : {}), action, decidedBy, ...(ruleId ? { ruleId } : {}), confidence: 1 };
}

/** What the customer sent, as a text and as the press it may have been. */
export interface Said {
  readonly text: string;
  readonly press?: { readonly slot?: string; readonly value?: JsonValue; readonly cancel?: boolean; readonly choose?: string; readonly confirm?: boolean };
}

export function saidOf(ctx: TurnContext): Said {
  const { input } = ctx.request;
  if (input.kind === 'text') return { text: input.text };
  if (input.kind === 'confirmation') return { text: '', press: { confirm: input.accepted } };
  const value = input.value;
  if (input.actionId === 'cancel' && ctx.dialogue.pending) return { text: '', press: { confirm: false } };
  if (input.actionId === 'confirm' && ctx.dialogue.pending) return { text: '', press: { confirm: true } };
  if (isRecord(value)) {
    if (value['cancel'] === true) return { text: '', press: { cancel: true } };
    if (typeof value['choose'] === 'string') return { text: '', press: { choose: value['choose'] } };
    if (typeof value['slot'] === 'string') return { text: '', press: { slot: value['slot'], ...(value['value'] === undefined ? {} : { value: value['value'] }) } };
  }
  return { text: typeof value === 'string' ? value : '' };
}

function fits(slot: SlotDef, filling: Filling, written: string): SlotValue | undefined {
  const options = filling.asked === slot.name ? (filling.options ?? []) : [];
  const chosen = options.length > 0 ? choiceFor(options, written) : undefined;
  return chosen ?? valueFor(slot, written);
}

/**
 * A typed answer to a question. Where choices were offered for a text, a typed answer has to be one
 * of them or something the pack's hints for the slot know: any other text is not taken for a value.
 */
function typedValue(ctx: TurnContext, action: ActionDef, slot: SlotDef, filling: Filling, written: string): SlotValue | undefined {
  const offered = filling.asked === slot.name && (filling.options ?? []).length > 0;
  if (!offered || slot.type !== 'string') return fits(slot, filling, written);
  const hinted = ctx.texts ? fromHints(action, ctx.view.tools.get(action.id), ctx.texts.whole, {}, [slot.name])[slot.name] : undefined;
  return choiceFor(filling.options ?? [], written) ?? hinted;
}

/**
 * A typed answer that is clearly another request. Where the answer had to be one of the choices
 * offered, any request the packs' rules or patterns place counts; where any text could be the
 * answer, only a rule does.
 */
function isAnotherRequest(ctx: TurnContext, filling: Filling, text: string, free: boolean): boolean {
  const matcher = ctx.texts?.whole ?? createMatcher(text);
  const route = routeByData(ctx.view, matcher);
  const placed = route.decidedBy === 'rule' || (!free && route.decidedBy === 'score' && route.unsure === undefined);
  return placed && route.action !== undefined && route.action.id !== filling.action;
}

export type Continued =
  /** The request, with what is known now: to be asked further or carried out. */
  | { readonly intent: Intent; readonly bad: boolean }
  /** The message is something else: the open request is dropped. */
  | { readonly dropped: true }
  | { readonly part: Part };

/** Takes a message as the answer to the question that is open. */
export function continueFilling(ctx: TurnContext, said: Said): Continued {
  const filling = ctx.dialogue.filling as Filling;
  const action = ctx.view.actions.get(filling.action);
  if (!action) return { dropped: true };
  const intent = (slots: Filling['slots']): Intent => ({ text: said.text, route: routeOfAction(ctx, action, 'dialogue', filling.ruleId), slots });
  const slotsOfAction = askable(action);
  const asked = slotsOfAction.find((slot) => slot.name === filling.asked);
  let slots = { ...filling.slots };
  let chosen = filling.chosen;
  if (said.press?.slot !== undefined) {
    const slot = slotsOfAction.find(({ name }) => name === said.press?.slot);
    const value = slot && said.press.value !== undefined && typeof said.press.value !== 'object' ? fits(slot, filling, String(said.press.value)) : undefined;
    if (!slot || value === undefined) return { intent: intent(slots), bad: true };
    slots[slot.name] = value;
    if (filling.options && filling.asked === slot.name) chosen = { slot: slot.name, options: filling.options };
  } else if (chosen && chosen.options.length === 2 && OTHER.test(said.text.trim())) {
    const other = chosen.options.find((option) => option !== String(slots[chosen?.slot ?? '']));
    if (other !== undefined) slots[chosen.slot] = other;
  } else if (CORRECTION.test(said.text.trim()) && ctx.texts) {
    const corrected = fromHints(action, ctx.view.tools.get(action.id), ctx.texts.whole, {});
    if (Object.keys(corrected).length === 0) return { intent: intent(slots), bad: true };
    slots = { ...slots, ...corrected };
  } else {
    const value = asked ? typedValue(ctx, action, asked, filling, said.text) : undefined;
    const typed = asked?.type === 'string' && !(filling.options ?? []).some((option) => option === value);
    if ((value === undefined || typed) && isAnotherRequest(ctx, filling, said.text, value !== undefined)) return { dropped: true };
    if (!asked || value === undefined) return { intent: intent(slots), bad: true };
    slots[asked.name] = value;
    if (filling.options) chosen = { slot: asked.name, options: filling.options };
  }
  remember(ctx, Object.values(slots));
  ctx.dialogue = { ...ctx.dialogue, filling: { ...filling, slots, ...(chosen ? { chosen } : {}) } };
  return { intent: intent(slots), bad: false };
}

type Confirmed = ActionOutcome | { readonly status: 'unknown' } | { readonly status: 'interrupted' } | { readonly status: 'error'; readonly error: PublicError };

/**
 * Carries the customer's yes or no to the gateway. Only the customer in person can answer: the
 * gateway holds the answer against the customer and the session the question was asked in. The
 * caller of this turn is passed on, because nothing stored can run a confirmed action as anybody.
 */
export async function answerConfirmation(ctx: TurnContext, token: string, accepted: boolean, actionId?: string, level: AutonomyLevel = 'L3'): Promise<Part> {
  const { request } = ctx;
  const action = actionId === undefined ? undefined : ctx.view.actions.get(actionId);
  const intent: Intent = { text: '', route: action ? routeOfAction(ctx, action) : { decidedBy: 'dialogue', confidence: 1 }, slots: {} };
  const { pending: _answered, ...rest } = ctx.dialogue;
  ctx.dialogue = rest;
  ctx.tokens.push(token);
  const customerId = request.customer.id;
  if (customerId === undefined || (request.actor !== undefined && (request.actor.kind !== 'customer' || request.actor.id !== customerId))) {
    await ctx.audit('runtime.confirmation.refused', `session:${request.sessionId}`, { requestId: ctx.turnId, reason: 'not_the_customer' });
    return basePart(intent, { outcome: 'refused', status: 'refused', text: say('notAllowed', ctx.locale, { title: publicMessageFor(ErrorCodes.FORBIDDEN) }), error: { code: ErrorCodes.FORBIDDEN, message: publicMessageFor(ErrorCodes.FORBIDDEN), retryable: false } });
  }
  const answer = (await ctx.journal.step('action.confirm', async (info) => {
    await ctx.live();
    // Taken up again before the answer was ever sent on: it is not sent now, with nobody there. A no needs nobody.
    if (accepted && ctx.journal.resumed > 0 && !info.interrupted) return { status: 'interrupted' } as unknown as JsonValue;
    let outcome: Confirmed;
    try {
      outcome = await withTenant(ctx.tenant, () => ctx.options.actions.confirm(ctx.scope, {
        token, accepted, actor: { kind: 'customer', id: customerId }, customer: request.customer, ...(request.principal ? { principal: request.principal } : {}), sessionId: request.sessionId, turnId: ctx.turnId,
      }));
    } catch (error) {
      outcome = { status: 'error', error: isPlatformError(error) ? error.toPublic() : { code: ErrorCodes.INTERNAL, message: publicMessageFor(ErrorCodes.INTERNAL), retryable: false } };
    }
    // Taken up again and the gateway cannot say what became of the first answer: nobody knows whether the yes was carried out.
    const lost = info.interrupted && accepted && (outcome.status === 'failed' || outcome.status === 'error') && outcome.error.code === ErrorCodes.CONFLICT;
    return (lost ? { status: 'unknown' } : outcome) as unknown as JsonValue;
  })) as unknown as Confirmed;
  if (!action) {
    if (answer.status === 'declined') return basePart(intent, { outcome: 'answered', status: 'answered', text: say('declined', ctx.locale), level, receiptIds: [answer.receiptId] });
    const error = 'error' in answer ? answer.error : { code: ErrorCodes.CONFIRMATION_INVALID, message: publicMessageFor(ErrorCodes.CONFIRMATION_INVALID), retryable: false };
    ctx.evidence.addText(error.message);
    return basePart(intent, { outcome: answer.status === 'executed' ? 'answered' : 'failed', status: answer.status === 'executed' ? 'answered' : 'failed', text: answer.status === 'executed' ? say('done', ctx.locale, { title: '' }) : error.message, ...(answer.status === 'executed' ? {} : { error }), level, receiptIds: 'receiptId' in answer ? [answer.receiptId] : [] });
  }
  const ready: Ready = { intent, action, args: {}, level, agentId: ctx.view.home(action.id)?.agent.id ?? 'agent' };
  return partOf(ctx, ready, answer);
}

/** Whether a message answers the write that waits: yes, no, or neither. */
export function confirmationIn(ctx: TurnContext, said: Said): boolean | undefined {
  if (said.press?.confirm !== undefined) return said.press.confirm;
  if (!ctx.dialogue.pending) return undefined;
  if (sayings.yes(said.text)) return true;
  if (sayings.no(said.text) || sayings.cancel(said.text) || said.press?.cancel) return false;
  return undefined;
}

export { withoutFilling };
