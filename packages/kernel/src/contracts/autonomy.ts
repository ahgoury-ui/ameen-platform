import { autonomyAllows, autonomyCeiling, type AutonomyLevel } from './common.js';

/** The limits that apply when a strategy wants to invoke an action. All are required: none has a permissive default. */
export interface AutonomyLimits {
  /** `Tenant.autonomyCeiling`. */
  readonly tenantCeiling: AutonomyLevel;
  /** The ceiling of the agent that is acting. */
  readonly agentCeiling: AutonomyLevel;
  /** From the `ActionDef`. */
  readonly action: { readonly minStrategyLevel: AutonomyLevel; readonly maxAutonomy: AutonomyLevel };
}

/**
 * Whether a turn running at `strategyLevel` may invoke the action. Two conditions, both needed:
 * the level is not above any ceiling (tenant, agent, the action's own `maxAutonomy`), and it is not
 * below the action's `minStrategyLevel`. An action whose minimum is above a ceiling can never run.
 * This says nothing about policy or confirmation, which are decided afterwards.
 */
export function mayInvoke(strategyLevel: AutonomyLevel, limits: AutonomyLimits): boolean {
  const ceiling = autonomyCeiling(limits.tenantCeiling, limits.agentCeiling, limits.action.maxAutonomy);
  return autonomyAllows(ceiling, strategyLevel) && autonomyAllows(strategyLevel, limits.action.minStrategyLevel);
}
