/**
 * From a routed request to an action of the gateway: the ceilings, consent, the slots, the request
 * itself and what its outcome means for the answer. Every request goes through the action gateway,
 * inside the tenant's flow, under a key made of the turn and the step.
 */
import {
  AUTONOMY_LEVELS, ErrorCodes, autonomyRank, isPlatformError, mayInvoke, publicMessageFor, withTenant,
  type ActionDef, type ActionOutcome, type ActorRef, type AutonomyLevel, type ErrorCode, type JsonObject, type JsonValue, type PublicError,
} from '@ameen/kernel';
import { Halted } from './context.js';
import { instructionTextIn } from './guards.js';
import type { StepInfo } from './journal.js';
import { say } from './messages.js';
import type { Matcher } from './patterns.js';
import { questionFor, textOfResult, uiOfQuestion, uiOfResult } from './render.js';
import type { Route } from './router.js';
import { argumentsOf, askable, firstMissing, fromHints, valuesAt } from './slots.js';
import { humanise, localized } from './text.js';
import type { Part, SlotValue, TurnContext } from './types.js';

/** One request of a message. */
export interface Intent {
  /** As the customer wrote it. */
  readonly text: string;
  readonly matcher?: Matcher;
  readonly route: Route;
  readonly slots: Readonly<Record<string, SlotValue>>;
  /** Arguments a model chose. They go to the gateway as they are, without the customer's identity. */
  readonly modelArgs?: JsonObject;
}

export interface Ready {
  readonly intent: Intent;
  readonly action: ActionDef;
  readonly args: JsonObject;
  readonly level: AutonomyLevel;
  readonly agentId: string;
}

/** What the gateway answered, or why nothing can be said about it. */
type Answered = ActionOutcome | { readonly status: 'interrupted' } | { readonly status: 'unknown' } | { readonly status: 'error'; readonly error: PublicError };

const publicError = (code: ErrorCode): PublicError => ({ code, message: publicMessageFor(code), retryable: false });
const higher = (a: AutonomyLevel, b: AutonomyLevel): AutonomyLevel => (autonomyRank(a) >= autonomyRank(b) ? a : b);
const titleOf = (ctx: TurnContext, action: ActionDef): string => localized(action.title, ctx.locale) || action.id;

export function basePart(intent: Intent, fields: Pick<Part, 'outcome' | 'status' | 'text'> & Partial<Part>): Part {
  return { route: intent.route, level: 'L0', ui: [], citations: [], receiptIds: [], ...fields };
}

/** Who asks: the agent, for the customer; or whoever speaks for the customer in this turn. */
function actorOf(ctx: TurnContext, agentId: string): ActorRef {
  if (ctx.request.actor) return ctx.request.actor;
  const { id } = ctx.request.customer;
  return { kind: 'agent', id: agentId, ...(id === undefined ? {} : { onBehalfOf: { kind: 'customer', id } }) };
}

async function refuse(ctx: TurnContext, intent: Intent, action: ActionDef, reason: string, code: ErrorCode, level: AutonomyLevel): Promise<Part> {
  await ctx.audit('runtime.action.refused', `action:${action.id}`, { requestId: ctx.turnId, reason, level, sessionId: ctx.request.sessionId });
  const text = ctx.mode === 'safe' ? say('limited', ctx.locale) : say('notAllowed', ctx.locale, { title: titleOf(ctx, action) });
  return basePart(intent, { outcome: 'refused', status: 'refused', text, error: publicError(code), level });
}

/** Whether the customer consented to every purpose the deployment asks consent for. Anything but a clear yes is a no. */
async function consented(ctx: TurnContext, action: ActionDef): Promise<boolean> {
  const purposes = ctx.options.requiredConsent ?? [];
  if (purposes.length === 0 || action.dataClassification === 'public') return true;
  const { consent } = ctx.options;
  const subjectId = ctx.request.customer.id;
  if (!consent || subjectId === undefined) return false;
  return ctx.journal.step('consent', async () => {
    try {
      const all = await Promise.all(purposes.map((purpose) => consent.check(ctx.scope, { subjectId, purpose })));
      return all.every((status) => status.granted);
    } catch {
      return false;
    }
  });
}

/** The level a request is made at: the strategy's, or the lowest the action takes when that is higher. Never `L4`: no mandate is checked here. */
export function levelFor(floor: AutonomyLevel, action: ActionDef): AutonomyLevel {
  return higher(floor, action.minStrategyLevel);
}

export function allowedAt(ctx: TurnContext, action: ActionDef, level: AutonomyLevel): boolean {
  const agent = ctx.view.home(action.id)?.agent;
  if (!agent || level === AUTONOMY_LEVELS[4]) return false;
  return mayInvoke(level, { tenantCeiling: ctx.ceiling, agentCeiling: agent.ceiling, action });
}

async function send(ctx: TurnContext, ready: Ready, key: string): Promise<Answered> {
  const { request } = ctx;
  try {
    return await withTenant(ctx.tenant, () => ctx.options.actions.request(ctx.scope, {
      actionId: ready.action.id, args: ready.args, actor: actorOf(ctx, ready.agentId), customer: request.customer, ...(request.principal ? { principal: request.principal } : {}),
      channel: request.channel, sessionId: request.sessionId, turnId: ctx.turnId, strategyLevel: ready.level, idempotencyKey: key,
    }));
  } catch (error) {
    return { status: 'error', error: isPlatformError(error) ? error.toPublic() : publicError(ErrorCodes.INTERNAL) };
  }
}

const conflicted = (answer: Answered): boolean => (answer.status === 'failed' || answer.status === 'error') && answer.error.code === ErrorCodes.CONFLICT;
/** A write the gateway never carries out on a request: it asks the customer first, whatever policy says. */
const alwaysAsked = (action: ActionDef): boolean => action.confirmation === 'always' || action.riskTier === 'high' || action.riskTier === 'critical';

/**
 * One request. When the step was started before and has no answer on record, the same key is sent
 * again: the gateway then gives the first outcome and carries nothing out twice. When it cannot
 * (the first try stopped half-way), a harmless read is asked again under another key; a write is
 * never sent again, and the customer is told that it is not known whether it was carried out.
 */
async function requestOnce(ctx: TurnContext, ready: Ready, info: StepInfo): Promise<Answered> {
  try {
    await ctx.live();
  } catch (error) {
    // Stopped: the turn ends here. Out of time: this request is not sent, and the answer says so.
    if (error instanceof Halted) throw error;
    return { status: 'error', error: isPlatformError(error) ? error.toPublic() : publicError(ErrorCodes.INTERNAL) };
  }
  // A turn that is taken up again finds out what became of what it had started. It starts no write of its own: the customer is not there to see it.
  if (ready.action.access === 'write' && ctx.journal.resumed > 0 && !info.interrupted) return { status: 'interrupted' };
  const answer = await send(ctx, ready, `turn:${info.key}`);
  if (!info.interrupted || !conflicted(answer)) return answer;
  if (ready.action.access === 'read' && ready.action.idempotent) return send(ctx, ready, `turn:${info.key}:again${ctx.journal.resumed}`);
  return alwaysAsked(ready.action) ? { status: 'interrupted' } : { status: 'unknown' };
}

async function noteInstructions(ctx: TurnContext, action: ActionDef, result: JsonValue): Promise<void> {
  if (!instructionTextIn(result)) return;
  ctx.tainted = true;
  await ctx.audit('runtime.guard.result', `action:${action.id}`, { requestId: ctx.turnId, category: 'instruction_text' });
}

function failedPart(ctx: TurnContext, ready: Ready, error: PublicError, receiptIds: readonly string[]): Part {
  const title = titleOf(ctx, ready.action);
  const unknown = error.code === ErrorCodes.OUTCOME_UNKNOWN;
  ctx.evidence.addText(error.message);
  const text = unknown ? say('unknownOutcome', ctx.locale, { title }) : `${say('failed', ctx.locale, { title })} ${error.message}`;
  return basePart(ready.intent, { outcome: 'failed', status: 'failed', text, error, level: ready.level, receiptIds });
}

/** What an outcome means for the answer. */
export async function partOf(ctx: TurnContext, ready: Ready, answer: Answered): Promise<Part> {
  const { action, intent, level } = ready;
  const title = titleOf(ctx, action);
  const receiptIds = 'receiptId' in answer ? [answer.receiptId] : [];
  const part = (fields: Pick<Part, 'outcome' | 'status' | 'text'> & Partial<Part>): Part => basePart(intent, { level, receiptIds, ...fields });
  switch (answer.status) {
    case 'executed': {
      ctx.evidence.add(answer.result);
      await noteInstructions(ctx, action, answer.result);
      const text = textOfResult(action, answer.result, ctx.locale);
      const citation = { id: answer.receiptId, kind: 'action_result' as const, sourceId: answer.receiptId, title };
      return part({ outcome: 'answered', status: 'answered', text, ui: uiOfResult(ctx.view.tools.get(action.id), answer.result, text), citations: [citation], result: answer.result, rewordable: action.access === 'read' });
    }
    case 'confirmation_required': {
      const { confirmation } = answer;
      ctx.tokens.push(confirmation.token);
      ctx.evidence.add(confirmation.summary.props);
      ctx.dialogue = { ...ctx.dialogue, pending: { token: confirmation.token, action: action.id, expiresAt: confirmation.expiresAt, level } };
      const shown = Object.entries(ready.args).map(([name, value]) => `${humanise(name)}: ${String(value)}`).join('\n');
      const text = [say('confirmAsk', ctx.locale, { title }), shown, say('confirmHow', ctx.locale)].filter((line) => line !== '').join('\n');
      // The pack's own card for this write, when it names one, shows what the gateway's card shows and takes the same answers.
      const own = ctx.view.tools.get(action.id)?.ui;
      const card = own ? { ...confirmation.summary, component: own.component, version: own.version } : confirmation.summary;
      return part({ outcome: 'confirmation', status: 'needs_confirmation', text, ui: [card], confirmation });
    }
    case 'step_up_required': return part({ outcome: 'refused', status: 'needs_step_up', text: say('stepUp', ctx.locale, { title }) });
    case 'escalated': return part({ outcome: 'answered', status: 'handed_off', text: say('handedOff', ctx.locale, { title }) });
    case 'declined': return part({ outcome: 'answered', status: 'answered', text: say('declined', ctx.locale) });
    case 'denied': {
      ctx.evidence.addText(answer.error.message);
      return part({ outcome: 'refused', status: 'refused', text: `${say('notAllowed', ctx.locale, { title })} ${answer.error.message}`, error: answer.error });
    }
    case 'interrupted': return part({ outcome: 'failed', status: 'failed', text: say('interrupted', ctx.locale), error: publicError(ErrorCodes.UNAVAILABLE) });
    case 'unknown': return failedPart(ctx, ready, publicError(ErrorCodes.OUTCOME_UNKNOWN), receiptIds);
    default: return failedPart(ctx, ready, answer.error, receiptIds);
  }
}

/** Reads that have everything they need run together: one write of the record before them, one after. */
export async function executeReads(ctx: TurnContext, batch: readonly Ready[]): Promise<Part[]> {
  if (batch.length === 0) return [];
  const answers = await ctx.journal.stepAll('action.read', batch.map((ready) => (info: StepInfo) => requestOnce(ctx, ready, info) as Promise<JsonValue>));
  const parts: Part[] = [];
  for (const [index, ready] of batch.entries()) parts.push(await partOf(ctx, ready, answers[index] as unknown as Answered));
  return parts;
}

export async function executeWrite(ctx: TurnContext, ready: Ready): Promise<Part> {
  const answer = await ctx.journal.step('action.write', (info) => requestOnce(ctx, ready, info) as Promise<JsonValue>);
  return partOf(ctx, ready, answer as unknown as Answered);
}

/** The choices for a slot, from the read the pack names for it. Nothing when that read may not run or does not answer. */
async function optionsFor(ctx: TurnContext, intent: Intent, action: ActionDef, slot: string): Promise<string[]> {
  const source = ctx.view.tools.get(action.id)?.slotHints[slot]?.options;
  const from = source ? ctx.view.actions.get(source.action) : undefined;
  const home = from ? ctx.view.home(from.id) : undefined;
  if (!source || !from || !home || from.access !== 'read' || askable(from).some(({ required }) => required)) return [];
  const level = levelFor('L0', from);
  if (!allowedAt(ctx, from, level) || !(await consented(ctx, from))) return [];
  const ready: Ready = { intent, action: from, args: {}, level, agentId: home.agent.id };
  const answer = (await ctx.journal.step('action.read', (info) => requestOnce(ctx, ready, info) as Promise<JsonValue>)) as unknown as Answered;
  if (answer.status !== 'executed') return [];
  ctx.evidence.add(answer.result);
  await noteInstructions(ctx, from, answer.result);
  ctx.level = higher(ctx.level, level);
  return valuesAt(answer.result, source.path);
}

/** Asks for the first value that is missing, and keeps the request open in the dialogue. */
async function ask(ctx: TurnContext, intent: Intent, action: ActionDef, slots: Readonly<Record<string, SlotValue>>, level: AutonomyLevel, bad = false): Promise<Part> {
  const slot = firstMissing(action, slots);
  if (!slot) throw new Error('nothing to ask');
  const options = await optionsFor(ctx, intent, action, slot.name);
  const before = ctx.dialogue.filling?.action === action.id ? ctx.dialogue.filling : undefined;
  ctx.dialogue = {
    ...ctx.dialogue,
    filling: { action: action.id, slots, asked: slot.name, ...(options.length > 0 ? { options } : {}), ...(before?.chosen ? { chosen: before.chosen } : {}), decidedBy: intent.route.decidedBy, ...(intent.route.ruleId ? { ruleId: intent.route.ruleId } : {}) },
  };
  const ui = uiOfQuestion(action, slot, options, ctx.locale);
  const text = `${bad ? `${say('badValue', ctx.locale)} ` : ''}${questionFor(slot, ctx.locale)}`;
  return basePart(intent, { outcome: 'asked', status: 'needs_input', text, ui: [ui], askedSlot: slot.name, level });
}

/**
 * Makes a routed request ready to send, or says why it is not sent: a ceiling, consent that is
 * missing, or a value the customer still has to give.
 */
export async function prepare(ctx: TurnContext, intent: Intent, floor: AutonomyLevel, bad = false): Promise<{ readonly ready: Ready } | { readonly part: Part }> {
  const action = intent.route.action;
  const home = action ? ctx.view.home(action.id) : undefined;
  if (!action || !home) throw new Error('prepare: the request has no action');
  const level = levelFor(floor, action);
  if (!allowedAt(ctx, action, level)) return { part: await refuse(ctx, intent, action, 'ceiling', ErrorCodes.FORBIDDEN, level) };
  if (!(await consented(ctx, action))) return { part: await refuse(ctx, intent, action, 'consent', ErrorCodes.CONSENT_MISSING, level) };
  ctx.level = higher(ctx.level, level);
  if (intent.modelArgs) {
    // Identity never comes from a model: the gateway sets it. Everything else is the gateway's to judge.
    const bound = new Set(action.slots.filter((slot) => slot.bind !== undefined).map((slot) => slot.name));
    const args = Object.fromEntries(Object.entries(intent.modelArgs).filter(([name]) => !bound.has(name)));
    return { ready: { intent, action, args, level, agentId: home.agent.id } };
  }
  const found = intent.matcher ? fromHints(action, ctx.view.tools.get(action.id), intent.matcher, intent.slots) : {};
  const slots = { ...intent.slots, ...found };
  remember(ctx, Object.values(found));
  if (firstMissing(action, slots)) return { part: await ask(ctx, intent, action, slots, level, bad) };
  if (ctx.dialogue.filling?.action === action.id) ctx.dialogue = withoutFilling(ctx);
  return { ready: { intent, action, args: argumentsOf(action, slots), level, agentId: home.agent.id } };
}

/** Values the customer gave: an answer may repeat them. */
export function remember(ctx: TurnContext, values: readonly SlotValue[]): void {
  const texts = values.map(String).filter((value) => value !== '');
  for (const value of texts) ctx.evidence.addText(value);
  if (texts.length > 0) ctx.dialogue = { ...ctx.dialogue, given: [...new Set([...ctx.dialogue.given, ...texts])].slice(-40) };
}

export function withoutFilling(ctx: TurnContext): TurnContext['dialogue'] {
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
    } else {
      const prepared = await prepare(ctx, item, floor);
      if ('part' in prepared) {
        await flush();
        parts.push(prepared.part);
        waiting = prepared.part.outcome === 'asked';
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
