/**
 * L1, routed: rules and patterns place the requests. Only where they leave it open is a model
 * asked, and then only to choose among names: an agent, or one of an agent's actions. A read it
 * names is made. A change it names is a question to the customer and nothing more (`named.ts`).
 */
import { carryOut, allowedAt, levelFor, type Intent } from '../act.js';
import { classify, modelAllowed } from '../model.js';
import { actionsFor, routeWithin } from '../router.js';
import { BY_MODEL, type Part, type TurnContext } from '../types.js';
import { documentsFirst } from './fast.js';
import { named, nameable } from './named.js';
import { settled, type Strategy } from './strategy.js';

async function agentByModel(ctx: TurnContext, intent: Intent): Promise<Intent> {
  const id = await classify(ctx, intent.text, ctx.view.agents.map((agent) => ({ id: agent.id, description: agent.description })));
  const agent = ctx.view.agents.find((candidate) => candidate.id === id);
  if (!agent || !intent.matcher) return intent;
  const within = routeWithin(ctx.view, agent, intent.matcher);
  // The model chose the agent; the agent's own patterns choose the action, and only a read. A change is only ever named.
  if (within.action && within.action.access !== 'read') return { ...intent, route: { agent, decidedBy: 'model', confidence: 0.5, unsure: 'action' }, chosenBy: BY_MODEL };
  return { ...intent, route: { agent, ...within, decidedBy: 'model', confidence: 0.5 }, chosenBy: BY_MODEL };
}

async function actionByModel(ctx: TurnContext, intent: Intent): Promise<Intent | Part> {
  const reads = actionsFor(ctx.view, intent.route).filter((action) => action.access === 'read' && allowedAt(ctx, action, levelFor('L1', action)));
  const changes = nameable(ctx, intent, intent.route);
  const from = [...reads, ...changes];
  const id = from.length > 1 ? await classify(ctx, intent.text, from.map((action) => ({ id: action.id, description: action.description, changes: action.access === 'write' }))) : undefined;
  const change = changes.find((candidate) => candidate.id === id);
  if (change) return named(ctx, intent, change);
  const action = reads.find((candidate) => candidate.id === id);
  // None of them, says the model: then the first of them is no answer either. A question gets the answer that there is none; otherwise the customer is asked which one is meant.
  // So it is when it did not answer and a change may be meant: a list is no reply to a loss.
  if (!action) return documentsFirst(ctx, id === 'none' || changes.length > 0 ? { ...intent, route: { ...intent.route, ask: true } } : intent, id === 'none');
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
