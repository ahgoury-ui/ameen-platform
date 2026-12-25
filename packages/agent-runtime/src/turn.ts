/**
 * What one turn does with a message: what the way in found, then the answer to whatever waits, or
 * the message as a new one. It runs inside the turn's record: taken up again, it takes the same
 * way and every recorded step gives its recorded answer.
 */
import { ErrorCodes, publicMessageFor, type ActionDef } from '@ameen/kernel';
import { basePart, carryOutProposal, executeReads, executeWrite, partOf, prepare, withoutFilling, type Intent } from './act.js';
import { intentsOf } from './decompose.js';
import { confirmationIn, continueFilling, routeOfAction, saidOf, type Said } from './dialogue.js';
import { answering, type Answered } from './gate.js';
import { approvedFor } from './knowledge.js';
import { say, sayings } from './messages.js';
import { openTexts } from './patterns.js';
import { noteSignals } from './signals.js';
import { APPROVED_CONFIDENCE } from './strategies/fast.js';
import { pickStrategy, type Plan } from './strategies/index.js';
import { settled } from './strategies/strategy.js';
import type { Part, TurnContext } from './types.js';

const NOWHERE: Intent = { text: '', route: { decidedBy: 'none', confidence: 0 }, slots: {} };
const fixed = (ctx: TurnContext, id: Parameters<typeof say>[0], fields: Partial<Part> = {}): Part => basePart(NOWHERE, { outcome: 'answered', status: 'answered', text: say(id, ctx.locale), ...fields });
const open = (parts: readonly Part[]): boolean => parts.some(({ outcome }) => outcome === 'asked' || outcome === 'confirmation');

async function planOf(ctx: TurnContext, text: string): Promise<Plan> {
  if (sayings.greeting(text)) return { text, intents: [], saying: 'greeting' };
  if (sayings.thanks(text)) return { text, intents: [], saying: 'thanks' };
  const intents = await intentsOf(ctx, text);
  noteSignals(ctx, intents);
  const [only] = intents;
  // Rules and patterns come first: an approved answer is looked for only when they do not place the message.
  const approved = intents.length === 1 && only && !settled(only) ? await approvedFor(ctx, text) : undefined;
  return { text, intents, ...(approved && approved.confidence >= APPROVED_CONFIDENCE ? { approved } : {}) };
}

async function byStrategy(ctx: TurnContext, plan: Plan): Promise<Part[]> {
  const strategy = pickStrategy(ctx, plan);
  ctx.strategy = strategy.name;
  return strategy.run(ctx, plan);
}

/**
 * Requests of the same message that waited for the one just settled. They are read again as the
 * customer wrote them, so a write among them is shown and waits for its own yes.
 */
async function takeQueue(ctx: TurnContext): Promise<Part[]> {
  const texts = ctx.dialogue.queue;
  if (texts.length === 0 || ctx.dialogue.filling || ctx.dialogue.pending || ctx.dialogue.proposal) return [];
  ctx.dialogue = { ...ctx.dialogue, queue: [] };
  const intents: Intent[] = [];
  for (const text of texts) intents.push(...(await intentsOf(ctx, text)));
  return intents.length === 0 ? [] : byStrategy(ctx, { text: texts.join(' '), intents });
}

/** One request the dialogue held, with what is known now: asked further, or carried out. */
async function carry(ctx: TurnContext, intent: Intent, bad?: string): Promise<Part> {
  const prepared = await prepare(ctx, intent, 'L0', bad);
  if ('part' in prepared) return prepared.part;
  return prepared.ready.action.access === 'read' ? (await executeReads(ctx, [prepared.ready]))[0] as Part : executeWrite(ctx, prepared.ready);
}

/** A request that waited for a value, with the value, and then what waited behind it. */
async function goOn(ctx: TurnContext, intent: Intent, bad?: string): Promise<Part[]> {
  ctx.strategy = (intent.route.action as ActionDef).minStrategyLevel === 'L0' ? 'fast' : 'routed';
  const part = await carry(ctx, intent, bad);
  return open([part]) ? [part] : [part, ...(await takeQueue(ctx))];
}

const customerInPerson = (ctx: TurnContext): boolean => {
  const { customer, actor } = ctx.request;
  return customer.id !== undefined && (actor === undefined || (actor.kind === 'customer' && actor.id === customer.id));
};

async function notTheCustomer(ctx: TurnContext): Promise<Part> {
  await ctx.audit('runtime.confirmation.refused', `session:${ctx.request.sessionId}`, { requestId: ctx.turnId, reason: 'not_the_customer' });
  const message = publicMessageFor(ErrorCodes.FORBIDDEN);
  ctx.evidence.addText(message);
  return basePart(NOWHERE, { outcome: 'refused', status: 'refused', text: say('notAllowed', ctx.locale, { title: message }), error: { code: ErrorCodes.FORBIDDEN, message, retryable: false } });
}

/** The answer to the gateway's confirmation that waits. A yes is carried to the gateway only when the customer in person gives it. */
async function answerPending(ctx: TurnContext, accepted: boolean): Promise<Part> {
  const pending = ctx.dialogue.pending as NonNullable<TurnContext['dialogue']['pending']>;
  const action = ctx.view.actions.get(pending.action);
  const { pending: _answered, ...rest } = ctx.dialogue;
  ctx.tokens.push(pending.token);
  if (!action) {
    ctx.dialogue = rest;
    return fixed(ctx, 'staleConfirmation');
  }
  if (accepted && !customerInPerson(ctx)) return notTheCustomer(ctx);
  const intent: Intent = { text: '', route: routeOfAction(ctx, action), slots: {} };
  const waiting = { token: pending.token, ...(pending.key === undefined ? {} : { key: pending.key }), action, level: pending.level };
  const answer = (await ctx.journal.step('action.confirm', answering(ctx, waiting, accepted))) as unknown as Answered;
  // Held back by the mode or a ceiling: the question stays open, for when that has passed.
  if (answer.status !== 'held') ctx.dialogue = rest;
  return partOf(ctx, { intent, action, args: {}, level: pending.level, agentId: ctx.view.home(action.id)?.agent.id ?? 'agent' }, answer);
}

/** The answer to a write the runtime showed and has not sent. */
async function answerProposal(ctx: TurnContext, accepted: boolean): Promise<Part> {
  const proposal = ctx.dialogue.proposal as NonNullable<TurnContext['dialogue']['proposal']>;
  const action = ctx.view.actions.get(proposal.action);
  const { proposal: _answered, ...rest } = ctx.dialogue;
  ctx.dialogue = rest;
  if (!action) return fixed(ctx, 'staleConfirmation');
  if (!accepted) return fixed(ctx, 'declined', { route: routeOfAction(ctx, action) });
  if (!customerInPerson(ctx)) return notTheCustomer(ctx);
  if (proposal.text !== undefined) {
    // Only the action was shown. Its values are looked for in the message it came from, and asked for; a change with values is shown once more with them.
    const matcher = await ctx.texts?.part(proposal.text);
    return carry(ctx, { text: proposal.text, ...(matcher ? { matcher } : {}), route: routeOfAction(ctx, action, proposal.decidedBy, proposal.ruleId), slots: {}, pressed: true });
  }
  return carryOutProposal(ctx, { text: '', route: routeOfAction(ctx, action, proposal.decidedBy, proposal.ruleId), slots: {} }, proposal.args, proposal.level);
}

/** A yes or a no to what waits, and then what waited behind it. */
async function settle(ctx: TurnContext, accepted: boolean): Promise<Part[]> {
  ctx.strategy = 'confirmation';
  const part = ctx.dialogue.pending ? await answerPending(ctx, accepted) : await answerProposal(ctx, accepted);
  ctx.level = part.level;
  return open([part]) || part.status === 'refused' ? [part] : [part, ...(await takeQueue(ctx))];
}

/** Another message came while a write waited for its yes: the write is given up, with everything that waited behind it. */
async function giveUp(ctx: TurnContext): Promise<Part> {
  const part = ctx.dialogue.pending ? await answerPending(ctx, false) : await answerProposal(ctx, false);
  const { pending: _closed, ...rest } = ctx.dialogue;
  ctx.dialogue = { ...rest, queue: [] };
  return { ...part, text: say('replaced', ctx.locale) };
}

/** A press on one of several requests that were offered. */
async function chosen(ctx: TurnContext, actionId: string): Promise<Part[]> {
  const action = ctx.view.actions.get(actionId);
  if (!action) return [fixed(ctx, 'nothingOpen')];
  return byStrategy(ctx, { text: '', intents: [{ text: '', route: routeOfAction(ctx, action), slots: {}, pressed: true }] });
}

/** Writes down what the way in found, and refuses a message it marked. */
async function admitted(ctx: TurnContext): Promise<Part | undefined> {
  const { cards, secrets, blocked } = ctx.findings;
  const subject = `session:${ctx.request.sessionId}`;
  if (cards > 0) await ctx.audit('runtime.guard.input', subject, { requestId: ctx.turnId, category: 'card_number', removed: cards });
  if (secrets > 0) await ctx.audit('runtime.guard.input', subject, { requestId: ctx.turnId, category: 'secret', removed: secrets });
  if (blocked === undefined) return undefined;
  ctx.guard = blocked;
  await ctx.audit('runtime.guard.input', subject, { requestId: ctx.turnId, category: blocked });
  return basePart(NOWHERE, { outcome: 'refused', status: 'refused', text: say('refusedInput', ctx.locale), error: { code: 'policy_denied', message: say('refusedInput', ctx.locale), retryable: false } });
}

/** A confirmation that names a token: it answers the confirmation that waits when it is that one, and changes nothing otherwise. */
function staleToken(ctx: TurnContext, said: Said): boolean {
  return said.press?.token !== undefined && said.press.token !== ctx.dialogue.pending?.token;
}

async function asNewMessage(ctx: TurnContext, said: Said, text: string, parts: Part[]): Promise<Part[]> {
  if (said.press?.cancel || sayings.cancel(text)) {
    const had = ctx.dialogue.filling !== undefined || ctx.dialogue.queue.length > 0 || parts.length > 0;
    ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
    return parts.length > 0 ? parts : [fixed(ctx, had ? 'cancelled' : 'nothingOpen')];
  }
  if (said.press?.choose !== undefined) {
    ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
    return [...parts, ...(await chosen(ctx, said.press.choose))];
  }
  if (ctx.dialogue.filling) {
    const continued = continueFilling(ctx, said);
    if ('intent' in continued) return [...parts, ...(await goOn(ctx, continued.intent, continued.bad))];
  }
  // A message of its own: nothing of an earlier message waits behind it.
  ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
  if (text.trim() === '') return parts.length > 0 ? parts : [fixed(ctx, 'nothingOpen')];
  return [...parts, ...(await byStrategy(ctx, await planOf(ctx, text)))];
}

/** The parts of the turn's answer, in the order of what was asked. */
export async function conduct(ctx: TurnContext): Promise<{ readonly parts: Part[]; readonly text: string }> {
  const refused = await admitted(ctx);
  if (refused) return { parts: [refused], text: '' };
  const said = saidOf(ctx);
  const { text } = said;
  // A pressed value is matched like a typed one: the pack's hints for the slot read it too.
  const pressed = said.press?.slot !== undefined && said.press.value !== undefined && typeof said.press.value !== 'object' ? String(said.press.value) : undefined;
  ctx.texts = await openTexts(pressed ?? text, ctx.view.patterns, ctx.options.giveWay);
  ctx.evidence.addText(text);
  if (staleToken(ctx, said)) return { parts: [fixed(ctx, 'staleConfirmation', { outcome: 'none' })], text };
  const waits = ctx.dialogue.pending !== undefined || ctx.dialogue.proposal !== undefined;
  const answer = confirmationIn(said);
  if (waits && answer !== undefined) return { parts: await settle(ctx, answer), text };
  if (said.press?.confirm !== undefined) return { parts: [fixed(ctx, 'nothingOpen')], text };
  // Anything but a yes or a no while a write waits: the write is given up, and the message is taken as it is.
  const parts = waits ? [await giveUp(ctx)] : [];
  return { parts: await asNewMessage(ctx, said, text, parts), text };
}
