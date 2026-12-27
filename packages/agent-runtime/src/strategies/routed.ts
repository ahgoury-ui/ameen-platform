/**
 * L1, routed: rules and patterns place the requests. Only where they leave it open is a model
 * asked, and then only to choose among names: an agent, or one of an agent's reads. A model's
 * choice never reaches a write; those are placed by the packs' rules and patterns alone.
 */
import { carryOut, allowedAt, levelFor, type Intent } from '../act.js';
import { classify, modelAllowed } from '../model.js';
import { routeWithin } from '../router.js';
import type { Chooser, Part, TurnContext } from '../types.js';
import { documentsFirst } from './fast.js';
import { settled, type Strategy } from './strategy.js';

/** What a model chose here can only be a read. Should it ever be a change, it has no pass and the gate refuses it. */
const BY_MODEL: Chooser = Object.freeze({ by: 'model' });

async function agentByModel(ctx: TurnContext, intent: Intent): Promise<Intent> {
  const id = await classify(ctx, intent.text, ctx.view.agents.map((agent) => ({ id: agent.id, description: agent.description })));
  const agent = ctx.view.agents.find((candidate) => candidate.id === id);
  if (!agent || !intent.matcher) return intent;
  const within = routeWithin(ctx.view, agent, intent.matcher);
  // The model chose the agent; the agent's own patterns choose the action, and only a read.
  if (within.action && within.action.access !== 'read') return { ...intent, route: { agent, decidedBy: 'model', confidence: 0.5, unsure: 'action' }, chosenBy: BY_MODEL };
  return { ...intent, route: { agent, ...within, decidedBy: 'model', confidence: 0.5 }, chosenBy: BY_MODEL };
}

async function actionByModel(ctx: TurnContext, intent: Intent): Promise<Intent | Part> {
  const pool = intent.route.subAgent?.actions ?? intent.route.agent?.subAgents.flatMap(({ actions }) => actions) ?? [];
  const reads = pool.flatMap((id) => ctx.view.actions.get(id) ?? []).filter((action) => action.access === 'read' && allowedAt(ctx, action, levelFor('L1', action)));
  const id = reads.length > 1 ? await classify(ctx, intent.text, reads.map((action) => ({ id: action.id, description: action.description }))) : undefined;
  const action = reads.find((candidate) => candidate.id === id);
  if (!action) return documentsFirst(ctx, intent);
  const { unsure: _settled, ...route } = intent.route;
  const subAgent = ctx.view.home(action.id)?.subAgent;
  return { ...intent, route: { ...route, action, ...(subAgent ? { subAgent } : {}), decidedBy: 'model', confidence: 0.5 }, chosenBy: BY_MODEL };
}

/** Places what rules and patterns left open, with a model when one may be asked. */
export async function settle(ctx: TurnContext, intent: Intent): Promise<Intent | Part> {
  if (settled(intent)) return intent;
  if (intent.route.ask || !modelAllowed(ctx)) return documentsFirst(ctx, intent);
  const withAgent = intent.route.agent ? intent : await agentByModel(ctx, intent);
  if (settled(withAgent)) return withAgent;
  return withAgent.route.agent ? actionByModel(ctx, withAgent) : documentsFirst(ctx, withAgent);
}

export const routed: Strategy = {
  name: 'routed',
  level: 'L1',
  takes: () => true,
  async run(ctx, plan) {
    const items: (Intent | Part)[] = [];
    for (const intent of plan.intents) items.push(await settle(ctx, intent));
    return carryOut(ctx, items, 'L1');
  },
};
