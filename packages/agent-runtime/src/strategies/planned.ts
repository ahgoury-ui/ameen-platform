/**
 * Planned requests: for a request that belongs to an agent and that no pattern places at one of
 * its actions, a model chooses among the agent's actions. It chooses before it has seen any
 * result, within a fixed number of steps, and results never choose a further action: after the
 * reads the model is only asked to word the answer, with no tool to call.
 *
 * At L2 it chooses among reads. At L3 it may also propose one change, and only a model that has
 * passed the gate for models may. A proposal is no more than that: it goes the way of every change
 * the runtime understood from a message, with its values shown and the customer's yes awaited.
 */
import { ErrorCodes, autonomyAllows, type ActionDef, type ModelToolCall, type ModelToolDef } from '@ameen/kernel';
import { allowedAt, carryOut, executeReads, prepare, refuse, type Intent } from '../act.js';
import { routeOfAction } from '../dialogue.js';
import { callModel, modelAllowed, toolOf } from '../model.js';
import { saidValues } from '../slots.js';
import type { Part, TurnContext } from '../types.js';
import { byDefault } from './fast.js';
import { settle } from './routed.js';
import { settled, type Plan, type Strategy } from './strategy.js';
import { CHANGES_TASK, PLAN_TASK } from '../instructions.js';

const open = (intent: Intent): boolean => intent.route.agent !== undefined && intent.route.unsure === 'action' && !intent.route.ask;

function actionsOf(ctx: TurnContext, intent: Intent): readonly ActionDef[] {
  return (intent.route.agent?.subAgents.flatMap(({ actions }) => actions) ?? []).flatMap((id) => ctx.view.actions.get(id) ?? []);
}
const readsOf = (ctx: TurnContext, intent: Intent): readonly ActionDef[] => actionsOf(ctx, intent).filter((action) => action.access === 'read' && allowedAt(ctx, action, 'L2'));
/** The changes a model could propose here if it had a pass. None for a message that does not read as a request to change something. */
const changesOf = (ctx: TurnContext, intent: Intent): readonly ActionDef[] =>
  (ctx.options.proposals && autonomyAllows(ctx.ceiling, 'L3') && !intent.route.readsOnly ? actionsOf(ctx, intent).filter((action) => action.access === 'write' && allowedAt(ctx, action, 'L3')) : []);

/** A change as a model sees it. Nothing of it is required, so that a value the message does not hold is left out and not made up. */
function changeTool(ctx: TurnContext, action: ActionDef): ModelToolDef {
  const tool = toolOf(ctx, action);
  return { ...tool, parameters: { ...tool.parameters, required: [] } };
}

const toolsFor = (ctx: TurnContext, reads: readonly ActionDef[], changes: readonly ActionDef[]): ModelToolDef[] => [...reads.map((action) => toolOf(ctx, action)), ...changes.map((action) => changeTool(ctx, action))];
const taskFor = (changes: readonly ActionDef[]): string => (changes.length === 0 ? PLAN_TASK : [CHANGES_TASK, ...changes.map(({ id }) => `- ${id}`)].join('\n'));
const offered = (ctx: TurnContext): Promise<boolean> => ctx.journal.step('model.pass', async () => (await ctx.options.proposals?.offers(ctx.tenant).catch(() => false)) ?? false);

/**
 * A change the model asked for. It is taken up when the model that answered has a pass for this
 * very action, whichever model that was in the end; otherwise it is refused, on record.
 */
async function proposed(ctx: TurnContext, intent: Intent, action: ActionDef, call: ModelToolCall, modelRef: string | undefined, may: boolean): Promise<Intent | Part> {
  const pass = await ctx.journal.step('model.pass', async () => (may && modelRef !== undefined ? ((await ctx.options.proposals?.passOf(ctx.tenant, modelRef, action).catch(() => undefined)) ?? null) : null));
  const change: Intent = { text: intent.text, ...(intent.matcher ? { matcher: intent.matcher } : {}), route: routeOfAction(ctx, action, 'model'), slots: saidValues(action, call.arguments, intent.text, ctx.when) };
  return pass === null ? refuse(ctx, change, action, 'model', ErrorCodes.FORBIDDEN, 'L3') : { ...change, pass };
}

interface Choice {
  readonly reads: readonly Intent[];
  readonly change?: Intent | Part;
}

async function chosen(ctx: TurnContext, intent: Intent, from: { readonly reads: readonly ActionDef[]; readonly changes: readonly ActionDef[]; readonly may: boolean }, task: string, left: number): Promise<Choice> {
  const answer = await callModel(ctx, { task: 'plan', messages: [{ role: 'user', content: intent.text }], tools: toolsFor(ctx, from.reads, from.may ? from.changes : []), toolChoice: 'auto' }, task);
  const calls: readonly ModelToolCall[] = answer?.toolCalls ?? [];
  const reads: Intent[] = [];
  let change: Intent | Part | undefined;
  for (const call of calls.slice(0, left)) {
    const read = from.reads.find(({ id }) => id === call.name);
    const write = from.changes.find(({ id }) => id === call.name);
    if (read) reads.push({ text: intent.text, route: routeOfAction(ctx, read, 'model'), slots: {}, modelArgs: call.arguments });
    else if (write && change === undefined) change = await proposed(ctx, intent, write, call, answer?.modelRef, from.may);
    // A call for anything that was not offered is not a request, and neither is a second change: it is dropped and written down.
    else await ctx.audit('runtime.plan.rejected', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: write ? 'one_change' : 'not_offered' });
  }
  return { reads, ...(change ? { change } : {}) };
}

/** What a model chose for one request: the reads, carried out together, and then a change, if it proposed one. A call the gateway found not valid may be chosen once more; no result is shown for that. */
async function plannedFor(ctx: TurnContext, intent: Intent): Promise<(Intent | Part)[]> {
  const [reads, changes] = [readsOf(ctx, intent), changesOf(ctx, intent)];
  const from = { reads, changes, may: changes.length > 0 && (await offered(ctx)) };
  // The model is then asked about reads alone, as at L2. That it was not asked about changes is on record.
  if (changes.length > 0 && !from.may) await ctx.audit('runtime.changes.withheld', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: 'model', sessionId: ctx.request.sessionId });
  const items: (Intent | Part)[] = [];
  let left = ctx.limits.maxToolSteps;
  let task = taskFor(from.may ? changes : []);
  for (let round = 0; round < ctx.limits.maxPlanRounds && left > 0 && (reads.length > 0 || from.may); round += 1) {
    const choice = await chosen(ctx, intent, from, task, left);
    left -= choice.reads.length;
    const ready = [];
    for (const one of choice.reads) {
      const prepared = await prepare(ctx, one, 'L2');
      if ('ready' in prepared) ready.push(prepared.ready);
      else items.push(prepared.part);
    }
    const done = await executeReads(ctx, ready);
    const invalid = choice.change ? [] : done.filter((part) => part.error?.code === ErrorCodes.VALIDATION_FAILED);
    items.push(...done.filter((part) => !invalid.includes(part)));
    // It ends the plan: a change is the last thing a message leads to.
    if (choice.change) items.push(choice.change);
    if (invalid.length === 0) break;
    task = `${taskFor(from.may ? changes : [])}\nA call was not valid (${ErrorCodes.VALIDATION_FAILED}): ${invalid.map((part) => part.route.action?.id).join(', ')}. Choose again with valid arguments.`;
  }
  return items;
}

export const planned: Strategy = {
  name: 'planned',
  level: 'L2',
  takes: (ctx, plan) => modelAllowed(ctx) && plan.intents.some((intent) => open(intent) && (readsOf(ctx, intent).length > 0 || changesOf(ctx, intent).length > 0)),
  async run(ctx, plan: Plan) {
    const items: (Intent | Part)[] = [];
    for (const intent of plan.intents) {
      if (settled(intent) || !open(intent)) items.push(await settle(ctx, intent));
      else {
        const found = await plannedFor(ctx, intent);
        if (found.length > 0) items.push(...found);
        else items.push(byDefault(ctx, intent));
      }
    }
    return carryOut(ctx, items, 'L2');
  },
};
