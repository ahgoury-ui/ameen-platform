/**
 * What is going on in a conversation, for the packs' suggestion action: the signals packs put on
 * their agents, and three the engine knows by itself. A suggestion is asked for only when the
 * deployment switched that on, after a plain answer, and it goes through the action gateway like
 * every other request, so policy decides whether and how often one is made.
 */
import type { ActionDef, JsonObject } from '@ameen/kernel';
import { allowedAt, executeReads, levelFor, type Intent, type Ready } from './act.js';
import { routeOfAction } from './dialogue.js';
import { say } from './messages.js';
import { SIGNALS_SLOT } from './slots.js';
import { isRecord } from './text.js';
import { BY_RULES, type Part, type TurnContext } from './types.js';

/** A write was asked for in this session. */
export const WRITE_FLOW = 'write_flow';
/** Something is open: a question, a confirmation, or requests that wait. */
export const ACTIVE_GOAL = 'active_goal';
export const FRUSTRATED = 'frustrated';
/** Nothing speaks against a suggestion. */
export const QUIET = 'none';

const UPSET = /\b(ridiculous|useless|terrible|awful|angry|furious|fed up|worst|unacceptable|frustrat\w*|annoy\w*|disappointed)\b|(?<![\p{L}])(غاضب|مستاء|سيئ جدا|سيء جدا|غير مقبول|محبط)(?![\p{L}])/iu;
const MAX_SIGNALS = 16;

/** Keeps for the session what the requests of a message say is going on. */
export function noteSignals(ctx: TurnContext, intents: readonly Intent[]): void {
  const found = new Set(ctx.dialogue.signals);
  for (const { route, text } of intents) {
    for (const signal of [route.agent?.signal, route.subAgent?.signal]) if (signal) found.add(signal);
    if (route.action?.access === 'write') found.add(WRITE_FLOW);
    if (UPSET.test(text)) found.add(FRUSTRATED);
  }
  if (found.size !== ctx.dialogue.signals.length) ctx.dialogue = { ...ctx.dialogue, signals: [...found].slice(0, MAX_SIGNALS) };
}

/** The signals of the session now, or the one word that says there are none. */
export function signalsOf(ctx: TurnContext): string[] {
  const { filling, pending, queue, signals } = ctx.dialogue;
  const all = [...signals, ...(filling || pending || queue.length > 0 ? [ACTIVE_GOAL] : [])];
  return all.length === 0 ? [QUIET] : all;
}

/** The action that takes the signals: a read with a required slot of that name. */
export function suggestionAction(ctx: TurnContext): ActionDef | undefined {
  return [...ctx.view.actions.values()].find((action) => action.access === 'read' && action.slots.some((slot) => slot.name === SIGNALS_SLOT && slot.required));
}

/** At most one suggestion after a plain answer. Nothing when it is switched off, refused, or the pack has none to make. */
export async function suggestionAfter(ctx: TurnContext, parts: readonly Part[]): Promise<Part | undefined> {
  const plain = parts.length > 0 && parts.every((part) => part.outcome === 'answered' && part.status === 'answered' && part.result !== undefined);
  const action = ctx.options.suggestions === true && plain && ctx.mode === 'normal' && ctx.request.customer.id !== undefined ? suggestionAction(ctx) : undefined;
  const home = action ? ctx.view.home(action.id) : undefined;
  if (!action || !home) return undefined;
  const level = levelFor('L1', action);
  if (!allowedAt(ctx, action, level)) return undefined;
  const offered = ctx.dialogue.offered.join(',');
  const args: JsonObject = { [SIGNALS_SLOT]: signalsOf(ctx).join(','), ...(offered !== '' && action.slots.some(({ name }) => name === 'offered') ? { offered } : {}) };
  const ready: Ready = { intent: { text: '', route: routeOfAction(ctx, action), slots: {}, chosenBy: BY_RULES }, action, args, level, agentId: home.agent.id, chosenBy: BY_RULES };
  const [part] = await executeReads(ctx, [ready]);
  const result = part?.result;
  if (!part || !isRecord(result) || result['status'] === QUIET || part.outcome !== 'answered') return undefined;
  if (typeof result['rule'] === 'string') ctx.dialogue = { ...ctx.dialogue, offered: [...new Set([...ctx.dialogue.offered, result['rule']])].slice(-MAX_SIGNALS) };
  return { ...part, text: `${say('suggestion', ctx.locale)}\n${part.text}`, rewordable: false };
}
