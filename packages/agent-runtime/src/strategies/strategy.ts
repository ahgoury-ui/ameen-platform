/**
 * The strategies of a turn behind one interface. The engine asks each in a fixed order whether it
 * takes the message and runs the first that does, so the same message under the same ceilings
 * always gets the same strategy.
 */
import type { ApprovedAnswer, AutonomyLevel, TurnTrace } from '@ameen/kernel';
import type { Intent } from '../act.js';
import type { Part, TurnContext } from '../types.js';

/** What a message asks for, as far as rules and patterns can tell. */
export interface Plan {
  readonly text: string;
  readonly intents: readonly Intent[];
  /** A greeting or thanks: the whole message is one of the engine's fixed sayings. */
  readonly saying?: 'greeting' | 'thanks';
  /** An answer a person approved for this question. */
  readonly approved?: ApprovedAnswer;
}

export interface Strategy {
  readonly name: Exclude<TurnTrace['strategy'], 'confirmation' | 'none'>;
  /** The level of the strategy in the architecture's table. A request is made at this level, or at the lowest its action takes when that is higher. */
  readonly level: AutonomyLevel;
  /** Whether this strategy is the one for the message. Decided from the plan and the ceilings alone. */
  takes(ctx: TurnContext, plan: Plan): boolean;
  run(ctx: TurnContext, plan: Plan): Promise<Part[]>;
}

export const settled = (intent: Intent): boolean => intent.route.action !== undefined && intent.route.unsure === undefined;
