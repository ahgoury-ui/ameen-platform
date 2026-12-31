/**
 * A request that waits for a value. This file reads what the customer sent, and takes a message
 * that `question.ts` found to be an answer to the open question as the answer it is: a value, a
 * choice or a correction. Or as no answer at all, when it is plainly another request or a question.
 */
import type { ActionDef, JsonValue, SlotDef } from '@ameen/kernel';
import { withoutFilling, wrongMoney, type Intent } from './act.js';
import { asksSomething } from './cues.js';
import { say, sayings } from './messages.js';
import type { ToolView } from './pack-view.js';
import type { Said } from './question.js';
import { routeByData, type Route } from './router.js';
import { askable, choiceFor, fromHints, valueFor } from './slots.js';
import { isRecord } from './text.js';
import type { Filling, Part, SlotValue, TurnContext } from './types.js';
import { lacksTime } from './when.js';

/** Words a correction begins with. Arabic letters are no word characters for `\b`, so the end is said in letters. */
const CORRECTION = /^(?:no|not|nope|actually|sorry|i meant|i mean|change it to|change|make it|rather|لا|بل|أقصد|اقصد|غيّر|غير|عفوا|عفواً)(?![\p{L}\p{N}])[\s,،:.-]*/iu;
const CORRECTION_WORDS = /^(?:(?:no|not|nope|actually|sorry|i meant|i mean|change it to|change|make it|rather|it is|it's|to|لا|بل|أقصد|اقصد|غيّر|غير|عفوا|عفواً|إلى|الى)(?![\p{L}\p{N}])[\s,،:.-]*)+/iu;
const OTHER = /^(?:no[, ]+)?(?:the )?other(?: one)?[.! ]*$|^(?:لا[، ]+)?(?:الآخر|الأخرى|الاخر|الاخرى)[.! ]*$/iu;
/** How sure the patterns have to be that a free text is another request before it is not taken as the value that was asked for. */
const ELSEWHERE = 0.8;

export function routeOfAction(ctx: TurnContext, action: ActionDef, decidedBy: Route['decidedBy'] = 'dialogue', ruleId?: string): Route {
  const home = ctx.view.home(action.id);
  return { ...(home ? { agent: home.agent, subAgent: home.subAgent } : {}), action, decidedBy, ...(ruleId ? { ruleId } : {}), confidence: 1 };
}

/** What the customer sent, as a text and as the press it may have been. A press carries what the card it was on gave it, and nothing is read into it. */
export function saidOf(ctx: TurnContext): Said {
  const { input } = ctx.request;
  if (input.kind === 'text') return { text: input.text, ...(input.heard === undefined ? {} : { heard: input.heard }) };
  if (input.kind === 'confirmation') return { text: '', press: { confirm: input.accepted, token: input.token } };
  const value: JsonValue | undefined = input.value;
  const record = isRecord(value) ? value : {};
  const question = typeof record['question'] === 'string' ? { question: record['question'] } : {};
  if (input.actionId === 'confirm') return { text: '', press: { confirm: true, ...question } };
  if (input.actionId === 'cancel' || record['cancel'] === true) return { text: '', press: { cancel: true, ...question } };
  if (typeof record['choose'] === 'string') return { text: '', press: { choose: record['choose'] } };
  if (typeof record['slot'] === 'string') return { text: '', press: { slot: record['slot'], ...(record['value'] === undefined ? {} : { value: record['value'] }) } };
  return { text: typeof value === 'string' ? value : '', ...(question.question === undefined ? {} : { press: question }) };
}

/** What an open question for a value is about: the request, its action, and what the packs say of its values. */
export interface Subject {
  readonly action: ActionDef;
  readonly tool: ToolView | undefined;
  readonly filling: Filling;
}

/** A written answer for a slot: one of the choices that were offered for it, or a value of its type, or what the pack's hints for the slot find. */
function fits(ctx: TurnContext, { action, tool, filling }: Subject, slot: SlotDef, written: string, hinted: boolean): SlotValue | undefined {
  const own = tool?.currency;
  const options = filling.asked === slot.name ? (filling.options ?? []) : [];
  const chosen = options.length > 0 ? choiceFor(options, written) : undefined;
  if (chosen !== undefined) return slot.type === 'string' ? chosen : valueFor(slot, chosen, ctx.when, own);
  const byHint = hinted && ctx.texts ? fromHints(action, tool, ctx.texts.whole, {}, ctx.when, [slot.name])[slot.name] : undefined;
  // Where choices were offered for a text, any other text is not taken for a value.
  if (options.length > 0 && slot.type === 'string') return byHint;
  return valueFor(slot, written, ctx.when, own) ?? byHint;
}

/**
 * A typed answer that is plainly something else. A rule of the packs that places it at another
 * action always counts. Where any text could be the answer, the patterns have to be sure, and a
 * question is never the value of something that is to be changed.
 */
function isSomethingElse(ctx: TurnContext, filling: Filling, action: ActionDef, text: string, value: SlotValue | undefined, free: boolean): boolean {
  if (!ctx.texts || text.trim() === '') return false;
  const route = routeByData(ctx.view, ctx.texts.whole);
  const other = route.action !== undefined && route.action.id !== filling.action;
  if (other && route.decidedBy === 'rule') return true;
  const scored = other && route.decidedBy === 'score' && route.unsure === undefined;
  // No value for the question, and the patterns say it is about something another agent does: it is another request.
  const elsewhere = route.agent !== undefined && route.decidedBy !== 'none' && route.agent.id !== ctx.view.home(filling.action)?.agent.id;
  if (value === undefined) return scored || elsewhere;
  if (!free) return false;
  return (scored && route.confidence >= ELSEWHERE) || (action.access === 'write' && asksSomething(text));
}

export type Continued =
  /** The request, with what is known now: to be asked further or carried out. `bad` is what to say when the answer was not taken. */
  | { readonly intent: Intent; readonly bad?: string; readonly filling?: Filling }
  /** The message is something else: the open request is dropped. */
  | { readonly dropped: true };

/** A correction: what the hints find in it, or its value for the slot that was filled last. */
function corrected(ctx: TurnContext, { action, tool, filling }: Subject, text: string): Record<string, SlotValue> {
  const found = ctx.texts ? fromHints(action, tool, ctx.texts.whole, {}, ctx.when) : {};
  if (Object.keys(found).length > 0) return found;
  const last = askable(action).find(({ name }) => name === filling.last);
  const value = last ? valueFor(last, text.trim().replace(CORRECTION_WORDS, ''), ctx.when, tool?.currency) : undefined;
  return last && value !== undefined ? { [last.name]: value } : {};
}

function badValue(ctx: TurnContext, action: ActionDef, slot: SlotDef | undefined, text: string): string {
  const money = wrongMoney(ctx, action, slot, text);
  if (money !== undefined) return money;
  return slot?.type === 'datetime' && lacksTime(text, ctx.when) ? say('needTime', ctx.locale) : slot?.type === 'date' || slot?.type === 'datetime' ? say('needDate', ctx.locale) : say('badValue', ctx.locale);
}

/** Takes a message as the answer to the question that is open: of the request in the dialogue, or of the one that is given. */
export function continueFilling(ctx: TurnContext, said: Said, of?: Subject): Continued {
  const filling = of?.filling ?? (ctx.dialogue.filling as Filling);
  const action = of?.action ?? ctx.view.actions.get(filling.action);
  if (!action) return { dropped: true };
  const subject = of ?? { action, tool: ctx.view.tools.get(action.id), filling };
  const intent = (slots: Filling['slots']): Intent => ({ text: said.text, route: routeOfAction(ctx, action, 'dialogue', filling.ruleId), slots, chosenBy: filling.chosenBy });
  const slotsOfAction = askable(action);
  const asked = slotsOfAction.find((slot) => slot.name === filling.asked);
  const text = said.text.trim();
  let slots = { ...filling.slots };
  let { chosen, last } = filling;
  const yesNo = asked?.type === 'boolean' && (sayings.yes(text) || sayings.no(text));
  if (said.press?.slot !== undefined) {
    const slot = slotsOfAction.find(({ name }) => name === said.press?.slot);
    const value = slot && said.press.value !== undefined && typeof said.press.value !== 'object' ? fits(ctx, subject, slot, String(said.press.value), true) : undefined;
    if (!slot || value === undefined) return { intent: intent(slots), bad: badValue(ctx, action, slot, String(said.press.value ?? '')) };
    slots[slot.name] = value;
    last = slot.name;
    if (filling.options && filling.asked === slot.name) chosen = { slot: slot.name, options: filling.options };
  } else if (chosen && chosen.options.length === 2 && OTHER.test(text)) {
    const other = chosen.options.find((option) => option !== String(slots[chosen?.slot ?? '']));
    if (other !== undefined) slots[chosen.slot] = other;
  } else if (!yesNo && CORRECTION.test(text)) {
    const changed = corrected(ctx, subject, text);
    if (Object.keys(changed).length === 0) return { intent: intent(slots), bad: say('badValue', ctx.locale) };
    slots = { ...slots, ...changed };
  } else {
    const value = asked ? fits(ctx, subject, asked, said.text, true) : undefined;
    const free = asked?.type === 'string' && !(filling.options ?? []).some((option) => option === value);
    if (isSomethingElse(ctx, filling, action, said.text, value, free)) return { dropped: true };
    // A bare yes or no is the answer to a question that is not open here, never a text somebody wants written down.
    if (free && (sayings.yes(text) || sayings.no(text))) return { intent: intent(slots), bad: say('badValue', ctx.locale) };
    if (!asked || value === undefined) return { intent: intent(slots), bad: badValue(ctx, action, asked, said.text) };
    slots[asked.name] = value;
    last = asked.name;
    if (filling.options) chosen = { slot: asked.name, options: filling.options };
  }
  const filled: Filling = { ...filling, slots, ...(chosen ? { chosen } : {}), ...(last ? { last } : {}) };
  if (!of) ctx.dialogue = { ...ctx.dialogue, filling: filled };
  return { intent: intent(slots), filling: filled };
}

export type { Part, Said };
export { withoutFilling };
