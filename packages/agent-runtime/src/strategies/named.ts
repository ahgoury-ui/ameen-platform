/**
 * A change that a model names. At every level a model may say that the customer asks for a change,
 * and for which, so that such a request is never answered with something that is only shown. That is
 * all it may say: it gives no value, and nothing is requested. The customer is asked whether that is
 * what they want; their yes makes it their own choice, and it goes on like one that rules
 * understood. Where the change may not be made here, that is said, and that a person can help.
 */
import type { ActionDef } from '@ameen/kernel';
import type { Intent } from '../act.js';
import { mayAskForChange } from '../cues.js';
import { routeOfAction } from '../dialogue.js';
import { actionsFor, type Route } from '../router.js';
import { BY_MODEL, type TurnContext } from '../types.js';

/** The changes a model may name for a request: those of its agent, and none for a message that asks something or says not to. */
export function nameable(ctx: TurnContext, { text, route }: Intent, within: Pick<Route, 'agent' | 'subAgent'>): readonly ActionDef[] {
  return route.readsOnly || !mayAskForChange(text) ? [] : actionsFor(ctx.view, within).filter(({ access }) => access === 'write');
}

/** The request as the customer is asked about it: the action, and no value. */
export function named(ctx: TurnContext, { text, matcher }: Intent, action: ActionDef): Intent {
  return { text, ...(matcher ? { matcher } : {}), route: { ...routeOfAction(ctx, action, 'model'), tentative: true }, slots: {}, chosenBy: BY_MODEL };
}
