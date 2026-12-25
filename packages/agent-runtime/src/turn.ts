/**
 * What one turn does with a message, from the input guard to the parts of its answer. It runs
 * inside the turn's record: taken up again, it takes the same way and every recorded step gives
 * its recorded answer.
 */
import type { ActionDef } from '@ameen/kernel';
import { basePart, executeReads, executeWrite, prepare, withoutFilling, type Intent } from './act.js';
import { intentsOf } from './decompose.js';
import { answerConfirmation, confirmationIn, continueFilling, routeOfAction, saidOf, type Said } from './dialogue.js';
import { guardInput } from './guards.js';
import { approvedFor } from './knowledge.js';
import { say, sayings } from './messages.js';
import { createMessageTexts } from './patterns.js';
import { noteSignals } from './signals.js';
import { APPROVED_CONFIDENCE } from './strategies/fast.js';
import { pickStrategy, type Plan } from './strategies/index.js';
import { settled } from './strategies/strategy.js';
import { cut } from './text.js';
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

/** Requests of an earlier message that waited for the one just settled. */
async function takeQueue(ctx: TurnContext): Promise<Part[]> {
  const texts = ctx.dialogue.queue;
  if (texts.length === 0 || ctx.dialogue.filling || ctx.dialogue.pending) return [];
  ctx.dialogue = { ...ctx.dialogue, queue: [] };
  const intents: Intent[] = [];
  for (const text of texts) intents.push(...(await intentsOf(ctx, text)));
  return intents.length === 0 ? [] : byStrategy(ctx, { text: texts.join(' '), intents });
}

/** A request that waited for a value, with the value: asked further, or carried out. */
async function goOn(ctx: TurnContext, intent: Intent, bad: boolean): Promise<Part[]> {
  const prepared = await prepare(ctx, intent, 'L0', bad);
  ctx.strategy = (intent.route.action as ActionDef).minStrategyLevel === 'L0' ? 'fast' : 'routed';
  if ('part' in prepared) return [prepared.part];
  const part = prepared.ready.action.access === 'read' ? (await executeReads(ctx, [prepared.ready]))[0] as Part : await executeWrite(ctx, prepared.ready);
  return open([part]) ? [part] : [part, ...(await takeQueue(ctx))];
}

async function confirmation(ctx: TurnContext, accepted: boolean): Promise<Part[]> {
  const { input } = ctx.request;
  const pending = ctx.dialogue.pending;
  const token = input.kind === 'confirmation' ? input.token : pending?.token;
  if (token === undefined) return [fixed(ctx, 'nothingOpen')];
  const known = pending?.token === token ? pending : undefined;
  ctx.strategy = 'confirmation';
  const part = await answerConfirmation(ctx, token, accepted, known?.action, known?.level);
  ctx.level = part.level;
  return [part, ...(await takeQueue(ctx))];
}

/** A press on one of several requests that were offered. */
async function chosen(ctx: TurnContext, actionId: string): Promise<Part[]> {
  const action = ctx.view.actions.get(actionId);
  if (!action) return [fixed(ctx, 'nothingOpen')];
  return byStrategy(ctx, { text: '', intents: [{ text: '', route: routeOfAction(ctx, action), slots: {} }] });
}

async function guarded(ctx: TurnContext, said: Said): Promise<{ readonly text: string; readonly refused?: Part }> {
  const check = guardInput(cut(said.text, ctx.limits.maxInputChars));
  if (check.removedCards > 0) await ctx.audit('runtime.guard.input', `session:${ctx.request.sessionId}`, { requestId: ctx.turnId, category: 'card_number', removed: check.removedCards });
  if (!check.blocked) return { text: check.text };
  ctx.guard = check.blocked.category;
  await ctx.audit('runtime.guard.input', `session:${ctx.request.sessionId}`, { requestId: ctx.turnId, category: check.blocked.category });
  return { text: check.text, refused: basePart(NOWHERE, { outcome: 'refused', status: 'refused', text: say('refusedInput', ctx.locale), error: { code: 'policy_denied', message: say('refusedInput', ctx.locale), retryable: false } }) };
}

/** The parts of the turn's answer, in the order of what was asked. */
export async function conduct(ctx: TurnContext): Promise<{ readonly parts: Part[]; readonly text: string }> {
  const said = saidOf(ctx);
  const { text, refused } = await guarded(ctx, said);
  if (refused) return { parts: [refused], text: '' };
  ctx.texts = createMessageTexts(text, ctx.options.giveWay);
  ctx.evidence.addText(text);
  const parts: Part[] = [];
  const answer = confirmationIn(ctx, said);
  if (answer !== undefined) return { parts: await confirmation(ctx, answer), text };
  if (ctx.dialogue.pending) {
    // Anything but a yes or a no while a write waits: the write is given up, and the message is taken as it is.
    const { pending } = ctx.dialogue;
    const declined = await answerConfirmation(ctx, pending.token, false, pending.action, pending.level);
    parts.push({ ...declined, text: say('replaced', ctx.locale) });
  }
  if (said.press?.cancel || sayings.cancel(text)) {
    const had = ctx.dialogue.filling !== undefined || ctx.dialogue.queue.length > 0 || parts.length > 0;
    ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
    return { parts: parts.length > 0 ? parts : [fixed(ctx, had ? 'cancelled' : 'nothingOpen')], text };
  }
  if (said.press?.choose !== undefined) return { parts: [...parts, ...(await chosen(ctx, said.press.choose))], text };
  if (ctx.dialogue.filling) {
    const continued = continueFilling(ctx, said);
    if ('intent' in continued) return { parts: [...parts, ...(await goOn(ctx, continued.intent, continued.bad))], text };
    ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
  }
  if (text.trim() === '') return { parts: parts.length > 0 ? parts : [fixed(ctx, 'nothingOpen')], text };
  return { parts: [...parts, ...(await byStrategy(ctx, await planOf(ctx, text)))], text };
}
