/**
 * What a tenant agreed on may be used up: then a new request is turned away in words, before
 * anything of it is begun. Two things pass all the same: a person who is asked for, and whatever
 * a pack marks as urgent or is danger by its own words. Nothing of the rest of such a message is
 * done, and no model is asked what it is: rules and patterns say so, or nobody does.
 */
import { ErrorCodes, publicMessageFor, type ActionDef } from '@ameen/kernel';
import { isDanger } from './asking.js';
import { basePart, withoutFilling, type Intent } from './act.js';
import { cueOf } from './cues.js';
import { intentsOf } from './decompose.js';
import { routeOfAction } from './dialogue.js';
import { say } from './messages.js';
import { everyRule } from './router.js';
import { BY_RULES, type Part, type TurnContext } from './types.js';

const NOWHERE: Intent = { text: '', route: { decidedBy: 'none', confidence: 0 }, slots: {}, chosenBy: BY_RULES };
const STEP = 'limit';

/** What goes to people although nothing new is taken. */
export interface Passing {
  readonly for: 'person' | 'urgent';
  /** What is carried out where no desk of the tenant takes it: what would be without a plan. */
  readonly intent: Intent;
  /** The action that asks for a person. */
  readonly person?: ActionDef;
}
/** `away`: the refusal. `passes`: only this. Nothing: the message goes its way. */
export type Gate = { readonly away: Part } | { readonly passes: Passing } | undefined;

const hasDesk = (ctx: TurnContext): boolean => Boolean(ctx.cases?.of.settings);
const asksPeople = (ctx: TurnContext, action: ActionDef | undefined): action is ActionDef => action !== undefined && ctx.view.tools.get(action.id)?.handsOver !== undefined;
/** The action by which a person is asked for: of the agent it is about, or the first there is. */
function personAction(ctx: TurnContext, agent?: string): ActionDef | undefined {
  const all = [...ctx.view.actions.values()].filter((action) => asksPeople(ctx, action));
  return all.find(({ id }) => ctx.view.home(id)?.agent.id === agent) ?? all[0];
}

/** Whether a message asks for a person or is urgent. */
async function passingOf(ctx: TurnContext, text: string): Promise<Passing | undefined> {
  const matcher = (await ctx.texts?.part(text)) ?? ctx.texts?.whole;
  if (!matcher) return undefined;
  const intents = await intentsOf(ctx, text);
  const asked = intents.find(({ route }) => asksPeople(ctx, route.action));
  const fits = everyRule(ctx.view, matcher);
  // Another rule may come first and place the whole message elsewhere: a person was asked for all the same.
  const beside = cueOf(text) === 'negated' ? undefined : fits.find(({ action }) => asksPeople(ctx, action));
  const person = asked ?? (beside && { text, matcher, route: beside, slots: {}, chosenBy: BY_RULES });
  if (person) return { for: 'person', intent: person, ...(person.route.action ? { person: person.route.action } : {}) };
  const urgent = fits.find(({ ruleId }) => ctx.view.rules.some(({ id, urgent: marked }) => id === ruleId && marked === true));
  if (!urgent && !isDanger(text)) return undefined;
  const action = personAction(ctx, urgent?.agent?.id);
  // The change it leads to is done only after the customer said that they want it, as when somebody only tells what happened.
  const own = intents.find(({ route }) => route.action && route.ruleId === urgent?.ruleId);
  const intent = urgent?.action ? (own ?? { text, matcher, route: { ...urgent, tentative: true }, slots: {}, chosenBy: BY_RULES }) : action && { text, matcher, route: routeOfAction(ctx, action, 'rule'), slots: {}, chosenBy: BY_RULES };
  // Nobody and nothing takes it: then the customer is told whom to turn to, as with any other request.
  return intent || hasDesk(ctx) ? { for: 'urgent', intent: intent ?? NOWHERE, ...(action ? { person: action } : {}) } : undefined;
}

/**
 * Whether a new request may be begun. Only a "no" is a step of the turn. So a turn that is taken
 * up again keeps to what was decided: one that was turned away is so once more, and one that had
 * gone on is not stopped in the middle.
 */
export async function gateOf(ctx: TurnContext, text: string): Promise<Gate> {
  const { allowance } = ctx.options;
  if (!allowance || ctx.gate === 'open') return undefined;
  if (ctx.gate) return { passes: ctx.gate };
  const ask = (): Promise<string | null> => allowance(ctx.scope, { channel: ctx.request.channel.kind, newConversation: !ctx.conversing }).then((no) => no?.measure ?? null, () => null);
  const decided = ctx.journal.comes() === STEP;
  const first = decided || ctx.journal.resumed > 0 ? null : await ask();
  const measure = decided || first !== null ? await ctx.journal.step(STEP, async () => first ?? (await ask())) : null;
  if (measure === null) {
    ctx.gate = 'open';
    return undefined;
  }
  const passes = await passingOf(ctx, text);
  await ctx.audit(passes ? 'runtime.limit.passed' : 'runtime.limit.refused', `turn:${ctx.turnId}`, { requestId: ctx.turnId, measure, ...(passes ? { for: passes.for } : {}) });
  if (passes) {
    ctx.gate = passes;
    return { passes };
  }
  ctx.guard = 'used_up';
  const refusal = say(personAction(ctx) ? 'usedUpPerson' : 'usedUp', ctx.locale);
  ctx.fixed.add(refusal);
  return { away: basePart(NOWHERE, { outcome: 'refused', status: 'refused', text: refusal, error: { code: ErrorCodes.BUDGET_EXHAUSTED, message: publicMessageFor(ErrorCodes.BUDGET_EXHAUSTED), retryable: false } }) };
}

/** Hands over what passes, and does nothing else. `carry`: for a tenant whose people are reached by an action of its pack. */
export async function passOn(ctx: TurnContext, passing: Passing, carry: (intent: Intent) => Promise<Part>): Promise<Part> {
  ctx.strategy = 'fast';
  ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
  const { intent, person } = passing;
  // What people are asked for by name goes the way it always goes, also where the customer is asked first whether they want that.
  if (passing.for === 'person' || !hasDesk(ctx)) return carry(intent);
  const queue = person && ctx.view.tools.get(person.id)?.handsOver;
  return basePart(person ? { ...intent, route: routeOfAction(ctx, person, 'rule') } : NOWHERE, { outcome: 'answered', status: 'handed_off', text: '', passOn: { why: 'asked', ...(queue === undefined ? {} : { queue }), ...(person ? { action: person.id } : {}) } });
}
