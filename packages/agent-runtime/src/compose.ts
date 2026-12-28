/**
 * The one answer of a turn. Its text is built from the results; a model may reword it when the
 * deployment asks for that, and the rewording is sent only if every figure, date, name and link in
 * it is found in the turn's evidence and no guard objects. Otherwise the built text is sent.
 */
import type { JsonValue, ModelMessage } from '@ameen/kernel';
import { verifyGrounding } from './grounding/verifier.js';
import { guardOutput } from './guards.js';
import { say } from './messages.js';
import { callModel, modelAllowed, toolOf } from './model.js';
import { UNSEEN } from './intake.js';
import { listed, localized } from './text.js';
import type { Part, TurnContext } from './types.js';
import { STRICTER, WORDING_TASK } from './instructions.js';
import { watchCheck } from './watching.js';


function digitsOf(ctx: TurnContext): Set<string> {
  return new Set([...ctx.evidence.runs, ...ctx.evidence.digits, ...[...ctx.evidence.numbers].map((number) => number.replace(/\D/g, ''))]);
}

/** Whether a text may be sent: grounded, and nothing a guard holds back. Returns what speaks against it. */
export function objectionTo(ctx: TurnContext, text: string): string | undefined {
  // Told is the kind of the objection. What follows it can hold several kinds, and never leaves here.
  return watchCheck(ctx.options.telemetry, 'answer', () => objection(ctx, text), (found) => (found?.startsWith('guard:') ? `guard_${found.slice(6)}` : found?.split(':')[0]));
}

function objection(ctx: TurnContext, text: string): string | undefined {
  const guard = guardOutput(text, { systemTexts: ctx.systemTexts, knownDigits: digitsOf(ctx), tokens: ctx.tokens });
  if (guard) return `guard:${guard.category}`;
  const verdict = verifyGrounding(text, ctx.evidence, ctx.fixed);
  return verdict.grounded ? undefined : `ungrounded:${[...new Set(verdict.problems.map(({ kind }) => kind))].join(',')}`;
}

/** The built text of all parts: each request's answer, and what still waits. */
export function draftOf(ctx: TurnContext, parts: readonly Part[]): string {
  const texts = parts.filter(({ outcome }) => outcome !== 'queued').map(({ text }) => text).filter((text) => text !== '');
  const queued = parts.filter(({ outcome }) => outcome === 'queued').map(({ route }) => localized(route.action?.title, ctx.locale)).filter((title) => title !== '');
  if (queued.length > 0) texts.push(say('then', ctx.locale, { list: listed(queued, ctx.locale) }));
  // Characters without a shape are taken out before the check: what is checked is what is sent.
  return texts.join('\n\n').replace(UNSEEN, '');
}

function conversation(parts: readonly Part[], customerText: string): ModelMessage[] {
  const calls = parts.map((part, index) => ({ id: `call-${index + 1}`, name: part.route.action?.id ?? 'result', arguments: {} }));
  return [
    { role: 'user', content: customerText },
    { role: 'assistant', content: '', toolCalls: calls },
    ...parts.map((part, index): ModelMessage => ({ role: 'tool', toolCallId: `call-${index + 1}`, name: part.route.action?.id ?? 'result', content: part.result as JsonValue })),
  ];
}

/**
 * Lets a model word the answer, when it may: every part is a result of a read, no result reads as
 * instructions, and the deployment chose model wording. The model sees the results as tool
 * results, is offered no tool to call, and what it proposes to call is ignored.
 */
async function reworded(ctx: TurnContext, parts: readonly Part[], customerText: string): Promise<string | undefined> {
  const rewordable = parts.length > 0 && parts.every((part) => part.rewordable === true && part.result !== undefined && part.route.action !== undefined);
  if (ctx.options.wording !== 'model' || !rewordable || ctx.tainted || !modelAllowed(ctx) || customerText === '') return undefined;
  const tools = [...new Map(parts.map((part) => [part.route.action?.id, toolOf(ctx, part.route.action as NonNullable<typeof part.route.action>)])).values()];
  const messages = conversation(parts, customerText);
  for (const task of [WORDING_TASK, STRICTER]) {
    const answer = await callModel(ctx, { task: 'compose', messages, tools, toolChoice: 'none' }, task);
    if (!answer) return undefined;
    const text = answer.content.replace(UNSEEN, '').trim();
    const objection = text === '' ? 'empty' : objectionTo(ctx, text);
    if (objection === undefined) return text;
    await ctx.audit('runtime.answer.rejected', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: objection });
    if (objection.startsWith('guard:')) ctx.guard = objection.slice(6);
  }
  return undefined;
}

/** The text of the turn's answer, and how it came about. */
export async function compose(ctx: TurnContext, parts: readonly Part[], customerText: string): Promise<string> {
  const draft = draftOf(ctx, parts);
  const fromData = parts.some((part) => part.result !== undefined || part.outcome === 'confirmation');
  const callsBefore = ctx.modelCalls;
  const worded = await reworded(ctx, parts, customerText);
  if (worded !== undefined) {
    ctx.grounding = 'verified';
    return worded;
  }
  ctx.grounding = ctx.modelCalls > callsBefore ? 'fallback' : fromData ? 'template' : 'static';
  // The built text states only what results and fixed texts hold, and it is checked all the same, every time. Should it ever not pass, the customer gets the fixed sentence and the cards.
  const objection = draft === '' ? undefined : objectionTo(ctx, draft);
  if (objection === undefined) return draft;
  await ctx.audit('runtime.answer.rejected', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: `built:${objection}` });
  ctx.grounding = 'fallback';
  if (objection.startsWith('guard:')) ctx.guard = objection.slice(6);
  return say('found', ctx.locale);
}
