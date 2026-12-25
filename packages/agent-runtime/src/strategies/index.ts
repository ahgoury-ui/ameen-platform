import { autonomyAllows } from '@ameen/kernel';
import type { TurnContext } from '../types.js';
import { fast } from './fast.js';
import { planned } from './planned.js';
import { routed } from './routed.js';
import type { Plan, Strategy } from './strategy.js';

export type { Plan, Strategy } from './strategy.js';
export { fast, planned, routed };

/** In this order each is asked whether it takes the message. */
export const STRATEGIES: readonly Strategy[] = [fast, planned, routed];

/**
 * The strategy of a turn: the first, in the fixed order, that is at or below the ceiling and takes
 * the message. Under a ceiling of `L0`, and in safe mode, that is always the fast path.
 */
export function pickStrategy(ctx: TurnContext, plan: Plan, strategies: readonly Strategy[] = STRATEGIES): Strategy {
  return strategies.find((strategy) => autonomyAllows(ctx.ceiling, strategy.level) && strategy.takes(ctx, plan)) ?? fast;
}
