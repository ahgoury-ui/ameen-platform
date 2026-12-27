/**
 * Planned requests: for a request that belongs to an agent and that no pattern places at one of
 * its actions, a model chooses among the agent's actions. It chooses before it has seen any
 * result, within a fixed number of steps, and results never choose a further action: after the
 * reads the model is only asked to word the answer, with no tool to call.
 *
 * At L2 it chooses among reads. At L3 it may also propose one change, and only a model that has
 * passed the gate for models may. A proposal is no more than that: it goes the way of every change
 * the runtime understood from a message, with its values shown and the customer's yes awaited.
 * Without a pass it may still name the change that is asked for (`named.ts`), and gives no value.
 */
import { ErrorCodes, autonomyAllows, type ActionDef, type JsonSchema, type ModelToolCall, type ModelToolDef } from '@ameen/kernel';
import { allowedAt, carryOut, executeReads, prepare, type Intent } from '../act.js';
import { routeOfAction } from '../dialogue.js';
import { callModel, modelAllowed, toolOf } from '../model.js';
import { actionsFor } from '../router.js';
import { saidValues } from '../slots.js';
import type { Part, TurnContext } from '../types.js';
import { byDefault, unplaced } from './fast.js';
import { named, nameable } from './named.js';
import { settle } from './routed.js';
import { settled, type Plan, type Strategy } from './strategy.js';
import { CHANGES_TASK, NAMES_TASK, PLAN_TASK } from '../instructions.js';

const open = (intent: Intent): boolean => intent.route.agent !== undefined && intent.route.unsure === 'action' && !intent.route.ask;

function actionsOf(ctx: TurnContext, intent: Intent): readonly ActionDef[] {
  return actionsFor(ctx.view, intent.route.agent ? { agent: intent.route.agent } : {});
}
const readsOf = (ctx: TurnContext, intent: Intent): readonly ActionDef[] => actionsOf(ctx, intent).filter((action) => action.access === 'read' && allowedAt(ctx, action, 'L2'));
/** The changes a model may name here. None for a message that does not read as a request to change something. */
const namesOf = (ctx: TurnContext, intent: Intent): readonly ActionDef[] => nameable(ctx, intent, intent.route.agent ? { agent: intent.route.agent } : {});
/** The changes a model could propose here if it had a pass. */
const changesOf = (ctx: TurnContext, intent: Intent): readonly ActionDef[] =>
  (ctx.options.proposals && autonomyAllows(ctx.ceiling, 'L3') ? namesOf(ctx, intent).filter((action) => allowedAt(ctx, action, 'L3')) : []);

/** A change as a model sees it. Nothing of it is required, so that a value the message does not hold is left out and not made up. */
function changeTool(ctx: TurnContext, action: ActionDef): ModelToolDef {
  const tool = toolOf(ctx, action);
  return { ...tool, parameters: { ...tool.parameters, required: [] } };
}

/** A change as a model sees it that may only name it: there is no place for a value. */
const nameTool = ({ id, description }: ActionDef): ModelToolDef => ({ name: id, description, parameters: { type: 'object', properties: {}, additionalProperties: false } as unknown as JsonSchema });

const toolsFor = (ctx: TurnContext, { reads, changes, proposes }: Offer): ModelToolDef[] => [...reads.map((action) => toolOf(ctx, action)), ...changes.map((action) => (proposes ? changeTool(ctx, action) : nameTool(action)))];
const taskFor = ({ changes, proposes }: Offer): string => (changes.length === 0 ? PLAN_TASK : [proposes ? CHANGES_TASK : NAMES_TASK, ...changes.map(({ id }) => `- ${id}`)].join('\n'));
const offered = (ctx: TurnContext): Promise<boolean> => ctx.journal.step('model.pass', async () => (await ctx.options.proposals?.offers(ctx.scope, ctx.tenant).catch(() => false)) ?? false);

/** A change the model asked for, when the model that answered has a pass for this very action, whichever model that was in the end. */
async function proposed(ctx: TurnContext, intent: Intent, action: ActionDef, call: ModelToolCall, modelRef: string | undefined): Promise<Intent | undefined> {
  const pass = await ctx.journal.step('model.pass', async () => (modelRef === undefined ? null : ((await ctx.options.proposals?.passOf(ctx.scope, ctx.tenant, modelRef, action).catch(() => undefined)) ?? null)));
  if (pass === null) return undefined;
  return { text: intent.text, ...(intent.matcher ? { matcher: intent.matcher } : {}), route: routeOfAction(ctx, action, 'model'), slots: saidValues(action, call.arguments, intent.text, ctx.when, ctx.view.tools.get(action.id)?.currency), chosenBy: { by: 'model', pass } };
}

/** What a model may choose from. Where no model has a pass, a change is only named and `proposes` is false. */
interface Offer {
  readonly reads: readonly ActionDef[];
  readonly changes: readonly ActionDef[];
  readonly proposes: boolean;
}
interface Choice {
  readonly reads: readonly Intent[];
  readonly change?: Intent;
  /** A change that is only put to the customer as a question. What would only be shown is then no answer. */
  readonly name?: Intent;
  /** It answered, and wants nothing called. */
  readonly none?: true;
}

async function chosen(ctx: TurnContext, intent: Intent, offer: Offer, left: number, again: string): Promise<Choice> {
  const { reads: from, changes, proposes } = offer;
  const answer = await callModel(ctx, { task: 'plan', messages: [{ role: 'user', content: intent.text }], tools: toolsFor(ctx, offer), toolChoice: 'auto' }, `${taskFor(offer)}${again}`);
  const calls: readonly ModelToolCall[] = answer?.toolCalls ?? [];
  const reads: Intent[] = [];
  let [asked, change]: [ActionDef | undefined, Intent | undefined] = [undefined, undefined];
  for (const call of calls.slice(0, left)) {
    const read = from.find(({ id }) => id === call.name);
    const write = changes.find(({ id }) => id === call.name);
    if (read) reads.push({ text: intent.text, route: routeOfAction(ctx, read, 'model'), slots: {}, modelArgs: call.arguments, chosenBy: { by: 'model' } });
    else if (write && !asked) {
      asked = write;
      if (proposes) change = await proposed(ctx, intent, write, call, answer?.modelRef);
    // A call for anything that was not offered is not a request, and neither is a second change: it is dropped and written down.
    } else await ctx.audit('runtime.plan.rejected', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: write ? 'one_change' : 'not_offered' });
  }
  if (change) return { reads, change };
  if (!asked) return { reads, ...(answer && calls.length === 0 ? { none: true as const } : {}) };
  // Another model than the one with the pass may have answered: one on trial, or one that stands in. Its values are dropped, and what it asked for is only a name.
  if (proposes) await withhold(ctx);
  return { reads: [], name: named(ctx, intent, asked) };
}

/** On record that a model was not let near changes: it was not asked to propose any, or what it proposed was dropped but for its name. The customer gets the answer of L2, which is no refusal. */
const withhold = (ctx: TurnContext): Promise<unknown> => ctx.audit('runtime.changes.withheld', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: 'model', sessionId: ctx.request.sessionId });

/** What a model chose for one request: the reads, carried out together, and then a change, if it proposed one. A call the gateway found not valid may be chosen once more; no result is shown for that. */
async function plannedFor(ctx: TurnContext, intent: Intent): Promise<(Intent | Part)[]> {
  const [reads, names, changes] = [readsOf(ctx, intent), namesOf(ctx, intent), changesOf(ctx, intent)];
  const may = changes.length > 0 && (await offered(ctx));
  if (changes.length > 0 && !may) await withhold(ctx);
  const offer: Offer = { reads, changes: may ? changes : names, proposes: may };
  const items: (Intent | Part)[] = [];
  let left = ctx.limits.maxToolSteps;
  let again = '';
  for (let round = 0; round < ctx.limits.maxPlanRounds && left > 0 && reads.length + offer.changes.length > 0; round += 1) {
    const choice = await chosen(ctx, intent, offer, left, again);
    if (choice.name) return [...items, choice.name];
    // What was said may ask for a change, and it is none of these: then the agent's first read is no answer to it. The customer is asked which one is meant.
    if (choice.none && offer.changes.length > 0 && items.length === 0) return [unplaced(ctx, intent)];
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
    again = `\nA call was not valid (${ErrorCodes.VALIDATION_FAILED}): ${invalid.map((part) => part.route.action?.id).join(', ')}. Choose again with valid arguments.`;
  }
  return items;
}

export const planned: Strategy = {
  name: 'planned',
  level: 'L2',
  takes: (ctx, plan) => modelAllowed(ctx) && plan.intents.some((intent) => open(intent) && (readsOf(ctx, intent).length > 0 || namesOf(ctx, intent).length > 0)),
  async run(ctx, plan: Plan) {
    const items: (Intent | Part)[] = [];
    for (const intent of plan.intents) {
      if (settled(intent) || !open(intent)) items.push(await settle(ctx, intent));
      else {
        const found = await plannedFor(ctx, intent);
        if (found.length > 0) items.push(...found);
        // No answer of a model, and a change may be meant: the agent's first read is no reply to that.
        else items.push(namesOf(ctx, intent).length > 0 ? unplaced(ctx, intent) : byDefault(ctx, intent));
      }
    }
    return carryOut(ctx, items, 'L2');
  },
};
