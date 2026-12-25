/**
 * L2, planned reads: for a request that belongs to an agent and that no pattern places at one of
 * its actions, a model chooses among the agent's reads. It chooses before it has seen any result,
 * within a fixed number of steps, and results never choose a further action: after the reads the
 * model is only asked to word the answer, with no tool to call.
 */
import { ErrorCodes, type ActionDef, type ModelToolCall } from '@ameen/kernel';
import { allowedAt, carryOut, executeReads, prepare, type Intent } from '../act.js';
import { routeOfAction } from '../dialogue.js';
import { callModel, modelAllowed, toolOf } from '../model.js';
import type { Part, TurnContext } from '../types.js';
import { byDefault } from './fast.js';
import { settle } from './routed.js';
import { settled, type Plan, type Strategy } from './strategy.js';

const PLAN_TASK = 'Task: choose the tools whose results answer the customer message. Call only tools that are needed. If none fits, call none.';

const open = (intent: Intent): boolean => intent.route.agent !== undefined && intent.route.unsure === 'action' && !intent.route.ask;

function readsOf(ctx: TurnContext, intent: Intent): ActionDef[] {
  const pool = intent.route.agent?.subAgents.flatMap(({ actions }) => actions) ?? [];
  return pool.flatMap((id) => ctx.view.actions.get(id) ?? []).filter((action) => action.access === 'read' && allowedAt(ctx, action, 'L2'));
}

async function chosen(ctx: TurnContext, intent: Intent, reads: readonly ActionDef[], task: string, left: number): Promise<Intent[]> {
  const answer = await callModel(ctx, { task: 'plan', messages: [{ role: 'user', content: intent.text }], tools: reads.map((action) => toolOf(ctx, action)), toolChoice: 'auto' }, task);
  const calls: readonly ModelToolCall[] = answer?.toolCalls ?? [];
  const intents: Intent[] = [];
  for (const call of calls.slice(0, left)) {
    const action = reads.find(({ id }) => id === call.name);
    // A call for anything that was not offered is not a request: it is dropped and written down.
    if (!action) await ctx.audit('runtime.plan.rejected', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: 'not_offered' });
    else intents.push({ text: intent.text, route: routeOfAction(ctx, action, 'model'), slots: {}, modelArgs: call.arguments });
  }
  return intents;
}

/** The reads a model chose for one request, carried out together. A call the gateway found not valid may be chosen once more; no result is shown for that. */
async function plannedReads(ctx: TurnContext, intent: Intent): Promise<Part[]> {
  const reads = readsOf(ctx, intent);
  const parts: Part[] = [];
  let left = ctx.limits.maxToolSteps;
  let task = PLAN_TASK;
  for (let round = 0; round < ctx.limits.maxPlanRounds && left > 0 && reads.length > 0; round += 1) {
    const intents = await chosen(ctx, intent, reads, task, left);
    if (intents.length === 0) break;
    left -= intents.length;
    const ready = [];
    for (const one of intents) {
      const prepared = await prepare(ctx, one, 'L2');
      if ('ready' in prepared) ready.push(prepared.ready);
      else parts.push(prepared.part);
    }
    const done = await executeReads(ctx, ready);
    const invalid = done.filter((part) => part.error?.code === ErrorCodes.VALIDATION_FAILED);
    parts.push(...done.filter((part) => !invalid.includes(part)));
    if (invalid.length === 0) break;
    task = `${PLAN_TASK}\nA call was not valid (${ErrorCodes.VALIDATION_FAILED}): ${invalid.map((part) => part.route.action?.id).join(', ')}. Choose again with valid arguments.`;
  }
  return parts;
}

export const planned: Strategy = {
  name: 'planned',
  level: 'L2',
  takes: (ctx, plan) => modelAllowed(ctx) && plan.intents.some((intent) => open(intent) && readsOf(ctx, intent).length > 0),
  async run(ctx, plan: Plan) {
    const items: (Intent | Part)[] = [];
    for (const intent of plan.intents) {
      if (settled(intent) || !open(intent)) items.push(await settle(ctx, intent));
      else {
        const parts = await plannedReads(ctx, intent);
        if (parts.length > 0) items.push(...parts);
        else items.push(byDefault(ctx, intent));
      }
    }
    return carryOut(ctx, items, 'L2');
  },
};
