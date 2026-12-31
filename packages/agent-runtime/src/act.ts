/**
 * From a routed request to an action: the ceilings, consent, the slots, what is shown to the
 * customer before a write, and what an answer of the gateway means for the answer of the turn.
 * Nothing here reaches the gateway itself: every request is made by `gate.ts`.
 */
import {
  ErrorCodes, autonomyRank, mayInvoke, publicMessageFor,
  type ActionDef, type AutonomyLevel, type ErrorCode, type JsonObject, type JsonValue, type PublicError, type SlotDef, type UiPayload,
} from '@ameen/kernel';
import { alwaysAsked, answering, requesting, type Answered, type Outgoing, type Waiting } from './gate.js';
import { instructionTextIn } from './guards.js';
import { say } from './messages.js';
import type { SlotHintView } from './pack-view.js';
import type { Matcher } from './patterns.js';
import { answerActions, answered, ask as openQuestion, worded } from './question.js';
import { reasonOf } from './reasons.js';
import { questionFor, textOfResult, uiOfQuestion, uiOfResult } from './render.js';
import type { Route } from './router.js';
import { beginRun, flowOf } from './runs/talk.js';
import type { FlowView } from './runs/types.js';
import { argumentsOf, askable, firstMissing, fromHints, inOtherMoney, valuesAt } from './slots.js';
import { humanise, localized } from './text.js';
import { BY_RULES, type Caller, type Chooser, type OpenQuestion, type Part, type SlotValue, type TurnContext } from './types.js';

/** One request of a message. */
export interface Intent {
  /** As the customer wrote it. */
  readonly text: string;
  readonly matcher?: Matcher;
  readonly route: Route;
  readonly slots: Readonly<Record<string, SlotValue>>;
  /** Arguments a model chose. They go to the gateway as they are, without the customer's identity. */
  readonly modelArgs?: JsonObject;
  readonly chosenBy: Chooser;
  /** The customer said yes to this very action when it was shown without values. With values it is shown once more. */
  readonly assent?: boolean;
}

export interface Ready extends Outgoing {
  readonly intent: Intent;
}

const publicError = (code: ErrorCode): PublicError => ({ code, message: publicMessageFor(code), retryable: false });
const higher = (a: AutonomyLevel, b: AutonomyLevel): AutonomyLevel => (autonomyRank(a) >= autonomyRank(b) ? a : b);
const titleOf = (ctx: TurnContext, action: ActionDef): string => localized(action.title, ctx.locale) || action.id;

export function basePart(intent: Intent, fields: Pick<Part, 'outcome' | 'status' | 'text'> & Partial<Part>): Part {
  return { route: intent.route, level: 'L0', ui: [], citations: [], receiptIds: [], ...fields };
}

function refusal(ctx: TurnContext, intent: Intent, action: ActionDef, reason: string, code: ErrorCode, level: AutonomyLevel): Part {
  const text = reason === 'mode' || ctx.mode === 'safe' ? say('limited', ctx.locale) : `${say('notAllowed', ctx.locale, { title: titleOf(ctx, action) })}${reason === 'ceiling' ? ` ${say('staffCan', ctx.locale)}` : ''}`;
  return basePart(intent, { outcome: 'refused', status: 'refused', text, error: publicError(code), level, ...(reason === 'model' ? {} : { held: true }) });
}

/** Refuses a request before anything is sent, on record. A pass that is gone does not come back for a question that waits, so that one is closed. */
export async function refuse(ctx: TurnContext, intent: Intent, action: ActionDef, reason: string, code: ErrorCode, level: AutonomyLevel): Promise<Part> {
  await ctx.audit('runtime.action.refused', `action:${action.id}`, { requestId: ctx.turnId, reason, level, sessionId: ctx.sessionName });
  return refusal(ctx, intent, action, reason, code, level);
}

const needsConsent = ({ options }: Caller, action: ActionDef): boolean => (options.requiredConsent ?? []).length > 0 && action.dataClassification !== 'public';

/** Whether the customer consented to every purpose the deployment asks consent for. */
export async function consentTo(caller: Caller, action: ActionDef): Promise<'given' | 'missing' | 'unknown'> {
  const { consent, requiredConsent = [] } = caller.options;
  const subjectId = caller.request.customer.id;
  if (!needsConsent(caller, action)) return 'given';
  if (!consent || subjectId === undefined) return 'missing';
  try {
    const all = await Promise.all(requiredConsent.map((purpose) => consent.check(caller.scope, { subjectId, purpose })));
    return all.every((status) => status.granted) ? 'given' : 'missing';
  } catch {
    return 'unknown';
  }
}

/** The same as a step of the turn. Anything but a clear yes is a no. */
async function consented(ctx: TurnContext, action: ActionDef): Promise<boolean> {
  if (!needsConsent(ctx, action) || !ctx.options.consent || ctx.request.customer.id === undefined) return (await consentTo(ctx, action)) === 'given';
  return ctx.journal.step('consent', async () => (await consentTo(ctx, action)) === 'given');
}

/** The level a request is made at: the strategy's, or the lowest the action takes when that is higher. Never `L4`: no mandate is checked here. */
export function levelFor(floor: AutonomyLevel, action: ActionDef): AutonomyLevel {
  return higher(floor, action.minStrategyLevel);
}

/** Whether a request could be made as things stood when the turn began. The gate asks again, as things stand at that moment, before it is made. */
export function allowedAt(ctx: TurnContext, action: ActionDef, level: AutonomyLevel): boolean {
  const agent = ctx.view.home(action.id)?.agent;
  if (!agent || level === 'L4') return false;
  return mayInvoke(level, { tenantCeiling: ctx.ceiling, agentCeiling: agent.ceiling, action });
}

async function noteInstructions(ctx: TurnContext, action: ActionDef, result: JsonValue): Promise<void> {
  if (!instructionTextIn(result)) return;
  ctx.tainted = true;
  await ctx.audit('runtime.guard.result', `action:${action.id}`, { requestId: ctx.turnId, category: 'instruction_text' });
}

function failedPart(ctx: TurnContext, ready: Ready, error: PublicError, receiptIds: readonly string[]): Part {
  const title = titleOf(ctx, ready.action);
  const unknown = error.code === ErrorCodes.OUTCOME_UNKNOWN;
  // A sentence of the platform, put into the answer as it stands.
  const reason = reasonOf(error, ctx.locale);
  ctx.fixed.add(reason);
  const text = unknown ? say('unknownOutcome', ctx.locale, { title }) : `${say('failed', ctx.locale, { title })} ${reason}`;
  return basePart(ready.intent, { outcome: 'failed', status: 'failed', text, error, level: ready.level, receiptIds, ...(unknown ? { acted: true } : {}) });
}

/** The card a customer is shown before a write: the pack's own for the action when it names one. Its two answers carry the id of the question, and a press without it answers nothing. */
function cardOf(ctx: TurnContext, action: ActionDef, summary: UiPayload, question: OpenQuestion): UiPayload {
  const own = ctx.view.tools.get(action.id)?.ui;
  return { ...summary, ...(own ? { component: own.component, version: own.version } : {}), actions: answerActions(question, ctx.locale) };
}

/** The runtime's own card for a write it shows. */
export function cardFor(ctx: TurnContext, action: ActionDef, args: JsonObject, question: OpenQuestion): UiPayload {
  return cardOf(ctx, action, { component: 'confirmation', version: 1, props: { actionId: action.id, title: action.title, arguments: args }, fallbackText: titleOf(ctx, action) }, question);
}

/**
 * What the customer is asked to say yes to. The values are repeated one on a line, as `name: value`:
 * the one form in which a value the customer gave is ever said back. Each line is a fixed text of
 * this answer and no evidence, so a value the customer wrote never supports a statement about their data.
 */
function askText(ctx: TurnContext, title: string, args: JsonObject): string {
  const lines = Object.entries(args).map(([name, value]) => `${humanise(name)}: ${String(value)}`);
  for (const line of lines) ctx.fixed.add(line);
  return [say('confirmAsk', ctx.locale, { title }), ...lines, say('confirmHow', ctx.locale)].join('\n');
}

/** An action as the customer is shown it, to say yes to: with its values, or, before those are known, without. `confirmation`: the question is the gateway's. */
export function showYes(ctx: TurnContext, intent: Intent, action: ActionDef, args: JsonObject, question: OpenQuestion, fields: Pick<Part, 'level'> & Partial<Part>): Part {
  const { confirmation } = fields;
  const card = confirmation ? cardOf(ctx, action, confirmation.summary, question) : cardFor(ctx, action, args, question);
  return basePart(intent, { outcome: 'confirmation', status: 'needs_confirmation', text: worded(ctx, askText(ctx, titleOf(ctx, action), args)), ui: [card], ...fields });
}

/** What an outcome means for the answer. `key` is the idempotency key the request was made under. */
export async function partOf(ctx: TurnContext, ready: Ready, answer: Answered, key?: string): Promise<Part> {
  // What it means is on the turn's list before anything else can fail: whatever becomes of the turn, it is told.
  const made = meaningOf(ctx, ready, answer, key);
  ctx.told.push(made);
  if (answer.status === 'executed') await noteInstructions(ctx, ready.action, answer.result);
  if (answer.status === 'held') await ctx.audit('runtime.action.refused', `action:${ready.action.id}`, { requestId: ctx.turnId, reason: answer.reason, level: ready.level, sessionId: ctx.sessionName });
  return made;
}

/** Puts another wording in the place of a part, also in what is told should the turn break. One that was not told yet is from here on. */
export function replaceTold(ctx: TurnContext, part: Part, next: Part): void {
  const place = ctx.told.indexOf(part);
  ctx.told.splice(place < 0 ? ctx.told.length : place, 1, next);
}

function meaningOf(ctx: TurnContext, ready: Ready, answer: Answered, key?: string): Part {
  const { action, intent, level } = ready;
  const title = titleOf(ctx, action);
  const receiptIds = 'receiptId' in answer ? [answer.receiptId] : [];
  const part = (fields: Pick<Part, 'outcome' | 'status' | 'text'> & Partial<Part>): Part => basePart(intent, { level, receiptIds, ...fields });
  switch (answer.status) {
    case 'executed': {
      ctx.evidence.add(answer.result);
      const text = textOfResult(action, answer.result, ctx.locale);
      const citation = { id: answer.receiptId, kind: 'action_result' as const, sourceId: answer.receiptId, title };
      return part({ outcome: 'answered', status: 'answered', text, ui: uiOfResult(ctx.view.tools.get(action.id), answer.result, text, ctx.locale), citations: [citation], result: answer.result, rewordable: action.access === 'read', ...(action.access === 'write' ? { acted: true } : {}) });
    }
    case 'confirmation_required': {
      const { confirmation } = answer;
      ctx.tokens.push(confirmation.token);
      const question = openQuestion(ctx, 'confirmation', action.id, ready.args, { pending: { token: confirmation.token, ...(key === undefined ? {} : { key }), action: action.id, expiresAt: confirmation.expiresAt, level, chosenBy: ready.chosenBy } });
      return showYes(ctx, intent, action, ready.args, question, { level, receiptIds, confirmation });
    }
    case 'step_up_required': return part({ outcome: 'refused', status: 'needs_step_up', text: say('stepUp', ctx.locale, { title }) });
    case 'escalated': return part({ outcome: 'answered', status: 'handed_off', text: say('escalated', ctx.locale, { title }), acted: true, passOn: { why: 'policy', action: action.id, receipt: answer.receiptId, ...(answer.queue === undefined ? {} : { queue: answer.queue }) } });
    case 'declined': return part({ outcome: 'answered', status: 'answered', text: say('declined', ctx.locale) });
    case 'denied': {
      const reason = reasonOf(answer.error, ctx.locale);
      ctx.fixed.add(reason);
      return part({ outcome: 'refused', status: 'refused', text: `${say('notAllowed', ctx.locale, { title })} ${reason}`, error: answer.error });
    }
    case 'held': return refusal(ctx, intent, action, answer.reason, answer.reason === 'mode' ? ErrorCodes.UNAVAILABLE : ErrorCodes.FORBIDDEN, level);
    case 'interrupted': return part({ outcome: 'failed', status: 'failed', text: say('interrupted', ctx.locale), error: publicError(ErrorCodes.UNAVAILABLE) });
    case 'unknown': return failedPart(ctx, ready, publicError(ErrorCodes.OUTCOME_UNKNOWN), receiptIds);
    default: return failedPart(ctx, ready, answer.error, receiptIds);
  }
}

/** Reads that have everything they need run together: one write of the record before them, one after. */
export async function executeReads(ctx: TurnContext, batch: readonly Ready[]): Promise<Part[]> {
  if (batch.length === 0) return [];
  const answers = await ctx.journal.stepAll('action.read', batch.map((ready) => requesting(ctx, ready)));
  const parts: Part[] = [];
  for (const [index, ready] of batch.entries()) parts.push(await partOf(ctx, ready, answers[index] as unknown as Answered));
  return parts;
}

/**
 * Shows the customer a write that was understood from what they wrote, and sends nothing. The
 * write is kept with the dialogue as it would be sent; only a yes in a later message sends it.
 */
function propose(ctx: TurnContext, ready: Ready): Part {
  const { action, args, level, intent } = ready;
  const question = openQuestion(ctx, 'proposal', action.id, args, { proposal: { action: action.id, args, level, decidedBy: intent.route.decidedBy, chosenBy: ready.chosenBy, ...(intent.route.ruleId ? { ruleId: intent.route.ruleId } : {}) } });
  return showYes(ctx, intent, action, args, question, { level });
}

/** Asks whether a change is wanted at all, before any value of it is asked for: the text did not read as a request to make it. */
function wonder(ctx: TurnContext, intent: Intent, action: ActionDef, level: AutonomyLevel): Part {
  const proposal = { action: action.id, args: {}, level, decidedBy: intent.route.decidedBy, chosenBy: intent.chosenBy, ...(intent.route.ruleId ? { ruleId: intent.route.ruleId } : {}), text: intent.text };
  const question = openQuestion(ctx, 'proposal', action.id, {}, { proposal });
  return showYes(ctx, intent, action, {}, question, { level });
}

/** A confirmation of the gateway that asks the customer the question they have just answered, and nothing more: no second person, no words of its own. */
function sameQuestion(answer: Answered): answer is Extract<Answered, { status: 'confirmation_required' }> {
  if (answer.status !== 'confirmation_required') return false;
  const { props } = answer.confirmation.summary;
  return props['dualControl'] !== true && props['prompt'] === undefined;
}

/**
 * A write. One that the gateway always asks about first is sent: the gateway's question is the
 * one the customer answers. Any other write that was understood from the customer's words is
 * shown first and sent only after a yes. When policy then asks the same question once more, the
 * yes the customer has just given to it is passed on, so they are not asked twice.
 */
export async function executeWrite(ctx: TurnContext, ready: Ready): Promise<Part> {
  if (!ready.assented && !alwaysAsked(ready.action)) return propose(ctx, ready);
  const key = `turn:${ctx.journal.nextKey()}`;
  const answer = (await ctx.journal.step('action.write', requesting(ctx, ready))) as unknown as Answered;
  if (!ready.assented || !sameQuestion(answer)) return partOf(ctx, ready, answer, key);
  const waiting: Waiting = { token: answer.confirmation.token, key, action: ready.action, level: ready.level, chosenBy: ready.chosenBy };
  ctx.tokens.push(waiting.token);
  return partOf(ctx, ready, (await ctx.journal.step('action.confirm', answering(ctx, waiting, true))) as unknown as Answered);
}

/** The choices for a slot, from the read the pack names for it. Nothing when that read may not run or does not answer. */
export async function optionsFor(ctx: TurnContext, intent: Intent, source: SlotHintView['options']): Promise<string[]> {
  const from = source ? ctx.view.actions.get(source.action) : undefined;
  const home = from ? ctx.view.home(from.id) : undefined;
  if (!source || !from || !home || from.access !== 'read' || askable(from).some(({ required }) => required)) return [];
  const level = levelFor('L0', from);
  if (!allowedAt(ctx, from, level) || !(await consented(ctx, from))) return [];
  const ready: Ready = { intent, action: from, args: {}, level, agentId: home.agent.id, chosenBy: BY_RULES };
  const answer = (await ctx.journal.step('action.read', requesting(ctx, ready))) as unknown as Answered;
  if (answer.status !== 'executed') return [];
  ctx.evidence.add(answer.result);
  await noteInstructions(ctx, from, answer.result);
  ctx.level = higher(ctx.level, level);
  return valuesAt(answer.result, source.path);
}

/** What to say of an amount that was given in another currency than the action counts in: it is not silently passed over. */
export function wrongMoney(ctx: TurnContext, action: ActionDef, slot: SlotDef | undefined, text: string): string | undefined {
  const own = ctx.view.tools.get(action.id)?.currency;
  if (!own || slot?.type !== 'amount' || !inOtherMoney(text, own)) return undefined;
  // The code comes from a signed pack, and is said as it stands.
  ctx.fixed.add(own.code);
  return say('needCurrency', ctx.locale, { currency: own.code });
}

/** Asks for the first value that is missing, and keeps the request open in the dialogue. */
async function ask(ctx: TurnContext, intent: Intent, action: ActionDef, slots: Readonly<Record<string, SlotValue>>, level: AutonomyLevel, bad?: string): Promise<Part> {
  const slot = firstMissing(action, slots);
  if (!slot) throw new Error('nothing to ask');
  const fromPack = await optionsFor(ctx, intent, ctx.view.tools.get(action.id)?.slotHints[slot.name]?.options);
  const options = fromPack.length > 0 ? fromPack : slot.type === 'enum' ? [...(slot.values ?? [])] : [];
  const before = ctx.dialogue.filling?.action === action.id ? ctx.dialogue.filling : undefined;
  const filling = {
    action: action.id, slots, asked: slot.name, ...(options.length > 0 ? { options } : {}), ...(before?.chosen ? { chosen: before.chosen } : {}), ...(before?.last ? { last: before.last } : {}),
    decidedBy: intent.route.decidedBy, chosenBy: intent.chosenBy, ...(intent.route.ruleId ? { ruleId: intent.route.ruleId } : {}),
  };
  openQuestion(ctx, 'slot', action.id, slot.name, { filling });
  const ui = uiOfQuestion(action, slot, options, ctx.locale);
  const question = questionFor(slot, ctx.locale);
  // The pack's own question: a fixed text of a signed pack, said as it stands.
  ctx.fixed.add(question);
  const first = bad ?? wrongMoney(ctx, action, slot, intent.text);
  const text = `${first === undefined ? '' : `${first} `}${worded(ctx, question)}`;
  return basePart(intent, { outcome: 'asked', status: 'needs_input', text, ui: [ui], askedSlot: slot.name, level });
}

/**
 * A request for a person, where the tenant has queues here: a case, and not the action. It changes
 * nothing in a business system, so no ceiling, consent or mode holds it back. Where it was not
 * certain that a person was asked for, the customer is asked first.
 */
function toPeople(ctx: TurnContext, intent: Intent, action: ActionDef, level: AutonomyLevel): Part | undefined {
  const queue = ctx.view.tools.get(action.id)?.handsOver;
  if (queue === undefined || !ctx.cases?.of.settings) return undefined;
  const { decidedBy, tentative } = intent.route;
  const certain = intent.assent === true || (!tentative && (decidedBy === 'rule' || decidedBy === 'dialogue'));
  return certain ? basePart(intent, { outcome: 'answered', status: 'handed_off', text: '', passOn: { why: 'asked', queue, action: action.id } }) : wonder(ctx, intent, action, level);
}

/**
 * Makes a routed request ready to send, or says why it is not sent: a ceiling, consent that is
 * missing, or a value the customer still has to give. `bad` is what to say first when the last
 * answer was not taken.
 */
export async function prepare(ctx: TurnContext, intent: Intent, floor: AutonomyLevel, bad?: string): Promise<{ readonly ready: Ready } | { readonly part: Part }> {
  const action = intent.route.action;
  const home = action ? ctx.view.home(action.id) : undefined;
  if (!action || !home) throw new Error('prepare: the request has no action');
  const people = toPeople(ctx, intent, action, levelFor(floor, action));
  if (people) return { part: people };
  // A question that was kept before it was written down who chose the action. It does not come back, so it is closed.
  const chooser = intent.chosenBy as Chooser | undefined;
  if (chooser === undefined && action.access === 'write') {
    if (ctx.dialogue.filling?.action === action.id) ctx.dialogue = withoutFilling(ctx);
    return { part: await refuse(ctx, intent, action, 'model', ErrorCodes.FORBIDDEN, levelFor(floor, action)) };
  }
  const pass = chooser?.by === 'model' ? chooser.pass : undefined;
  // From the customer's yes on it is their choice. That a model came to it first is said here, with nothing of what they wrote.
  if (chooser?.by === 'model' && pass === undefined && action.access === 'write') {
    await ctx.audit('runtime.change.named', `action:${action.id}`, { requestId: ctx.turnId, sessionId: ctx.sessionName, agent: home.agent.id, ...(home.subAgent ? { subAgent: home.subAgent.id } : {}), strategy: ctx.strategy, decidedBy: intent.route.decidedBy });
  }
  // A change a model proposed with its pass is a planned action, whatever the lowest level of its action is. One it only named is a question, at the level the change has for the customer.
  const level = levelFor(pass !== undefined && action.access === 'write' ? higher(floor, 'L3') : floor, action);
  if (!allowedAt(ctx, action, level)) return { part: await refuse(ctx, intent, action, 'ceiling', ErrorCodes.FORBIDDEN, level) };
  if (!(await consented(ctx, action))) return { part: await refuse(ctx, intent, action, 'consent', ErrorCodes.CONSENT_MISSING, level) };
  ctx.level = higher(ctx.level, level);
  if (intent.route.tentative && action.access === 'write' && !intent.assent) return { part: wonder(ctx, intent, action, level) };
  if (intent.modelArgs) {
    // Identity never comes from a model: the gateway sets it. Everything else is the gateway's to judge.
    const bound = new Set(action.slots.filter((slot) => slot.bind !== undefined).map((slot) => slot.name));
    const args = Object.fromEntries(Object.entries(intent.modelArgs).filter(([name]) => !bound.has(name)));
    return { ready: { intent, action, args, level, agentId: home.agent.id, chosenBy: intent.chosenBy } };
  }
  const found = intent.matcher ? fromHints(action, ctx.view.tools.get(action.id), intent.matcher, intent.slots, ctx.when) : {};
  const slots = { ...intent.slots, ...found };
  if (firstMissing(action, slots)) return { part: await ask(ctx, intent, action, slots, level, bad) };
  if (ctx.dialogue.filling?.action === action.id) ctx.dialogue = withoutFilling(ctx);
  // A yes to the action as it was shown, without values, is a yes to it only while it still has none.
  const assented = intent.assent === true && Object.keys(argumentsOf(action, slots)).length === 0;
  return { ready: { intent, action, args: argumentsOf(action, slots), level, agentId: home.agent.id, chosenBy: intent.chosenBy, ...(assented ? { assented } : {}) } };
}

/** A write the customer said yes to, as it was shown: checked again as things stand now, and sent. */
export async function carryOutProposal(ctx: TurnContext, intent: Intent, args: JsonObject, level: AutonomyLevel): Promise<Part> {
  const action = intent.route.action;
  const home = action ? ctx.view.home(action.id) : undefined;
  if (!action || !home) return basePart(intent, { outcome: 'failed', status: 'failed', text: say('interrupted', ctx.locale), error: publicError(ErrorCodes.NOT_FOUND) });
  if (!allowedAt(ctx, action, level)) return refuse(ctx, intent, action, 'ceiling', ErrorCodes.FORBIDDEN, level);
  if (!(await consented(ctx, action))) return refuse(ctx, intent, action, 'consent', ErrorCodes.CONSENT_MISSING, level);
  ctx.level = higher(ctx.level, level);
  return executeWrite(ctx, { intent, action, args, level, agentId: home.agent.id, assented: true, chosenBy: intent.chosenBy });
}

/** The dialogue without the request that waits for a value, and without its question. */
export function withoutFilling(ctx: TurnContext): TurnContext['dialogue'] {
  if (ctx.dialogue.question?.kind === 'slot') return answered(ctx.dialogue);
  const { filling: _dropped, ...rest } = ctx.dialogue;
  return rest;
}

/**
 * Carries out the requests of a message in the order they were said. Reads that follow each other
 * run together. The first request that needs an answer of the customer (a value, a yes) stops the
 * rest: they are kept as they were written and taken up when that one is settled.
 */
export async function carryOut(ctx: TurnContext, items: readonly (Intent | Part)[], floor: AutonomyLevel): Promise<Part[]> {
  const parts: Part[] = [];
  let batch: Ready[] = [];
  let waiting = false;
  const flush = async (): Promise<void> => {
    parts.push(...(await executeReads(ctx, batch)));
    batch = [];
  };
  for (const item of items) {
    if ('outcome' in item) {
      await flush();
      parts.push(item);
    } else if (waiting) {
      ctx.dialogue = { ...ctx.dialogue, queue: [...ctx.dialogue.queue, item.text].slice(0, ctx.limits.maxIntents) };
      parts.push(basePart(item, { outcome: 'queued', status: 'answered', text: '' }));
    } else if (flowOf(ctx, item)) {
      await flush();
      parts.push(...(await beginRun(ctx, item, flowOf(ctx, item) as FlowView)));
      waiting = ctx.dialogue.question?.turnId === ctx.turnId;
    } else {
      const prepared = await prepare(ctx, item, floor);
      if ('part' in prepared) {
        await flush();
        parts.push(prepared.part);
        waiting = prepared.part.outcome === 'asked' || prepared.part.outcome === 'confirmation';
      } else if (prepared.ready.action.access === 'read') batch.push(prepared.ready);
      else {
        await flush();
        const part = await executeWrite(ctx, prepared.ready);
        parts.push(part);
        waiting = part.outcome === 'confirmation';
      }
    }
  }
  await flush();
  return parts;
}
