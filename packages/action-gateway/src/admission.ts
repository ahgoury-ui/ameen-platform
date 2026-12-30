/**
 * What must hold before an action may go on to a binding, whoever asks and whenever: the tenant is
 * known and active, the action exists and can be read, the arguments fit it, the identity it needs
 * is there, the tenant's and the action's ceilings permit it, and policy has decided. A request and
 * the answer to a confirmation both pass through here, through the same code: an answer that
 * arrives later is held to everything a new request would be held to at that moment.
 */
import { ErrorCodes, mayInvoke, type ActionDef, type AutonomyLevel, type CustomerRef, type ErrorCode, type JsonObject, type PolicyDecision, type PolicyRequest, type Tenant, type TenantId, type TenantScope } from '@ameen/kernel';
import { isRecord, isText, iso } from './common.js';
import { checkDecision, flowTenant, isLevel } from './envelope.js';
import { actionPart } from './receipts.js';
import type { Deps } from './types.js';
import { checkArguments } from './validate.js';
import { watchPolicy } from './watching.js';

export interface Asked {
  readonly actionId: string;
  /** As received from a caller, or as kept with a pending action. Checked either way. */
  readonly args: unknown;
  readonly customer: CustomerRef;
  readonly strategyLevel: AutonomyLevel;
}

export type Admission =
  | { readonly ok: true; readonly tenant: Tenant; readonly action: ActionDef; readonly args: JsonObject; readonly about: JsonObject }
  | { readonly ok: false; readonly stage: 'resolution' | 'validation' | 'precondition'; readonly code: ErrorCode; readonly about?: JsonObject };

/** Whether a definition can be acted on at all: the fields the pipeline itself reads are what they must be. */
function usable(action: ActionDef | undefined, actionId: string): action is ActionDef {
  return (
    isRecord(action) && action.id === actionId && isText(action.version, 64) && (action.access === 'read' || action.access === 'write') && ['low', 'medium', 'high', 'critical'].includes(action.riskTier) && isLevel(action.minStrategyLevel) && isLevel(action.maxAutonomy) && ['never', 'policy', 'always'].includes(action.confirmation)
  );
}

/** Everything that is checked before policy is asked. Reads the tenant, the action and the ceilings as they are now. */
export async function admit(deps: Deps, scope: TenantScope, tenantId: TenantId, asked: Asked): Promise<Admission> {
  const tenant = flowTenant(tenantId);
  if (!tenant) return { ok: false, stage: 'resolution', code: ErrorCodes.TENANT_MISSING };
  if (tenant.status !== 'active') return { ok: false, stage: 'resolution', code: ErrorCodes.FORBIDDEN };
  let action: ActionDef | undefined;
  try {
    action = await deps.packs.action(scope, asked.actionId);
  } catch {
    return { ok: false, stage: 'resolution', code: ErrorCodes.UNAVAILABLE };
  }
  if (!usable(action, asked.actionId)) return { ok: false, stage: 'resolution', code: ErrorCodes.NOT_FOUND };
  const about: JsonObject = { action: actionPart(action) as unknown as JsonObject };
  const checked = checkArguments(action, asked.args, asked.customer, deps.limits);
  if (!checked.ok) return { ok: false, stage: checked.stage, code: checked.code, about };
  // The agent's own ceiling is the runtime's to apply; here the tenant's and the action's are, whoever asks.
  if (!mayInvoke(asked.strategyLevel, { tenantCeiling: tenant.autonomyCeiling, agentCeiling: tenant.autonomyCeiling, action })) return { ok: false, stage: 'precondition', code: ErrorCodes.FORBIDDEN, about };
  return { ok: true, tenant, action, args: checked.args, about };
}

/**
 * What the action itself adds to an allow: asking the customer when the action always wants it,
 * and for every write of high or critical risk. Policy can ask for more than this, never for less.
 */
export function tightened(action: Pick<ActionDef, 'access' | 'riskTier' | 'confirmation'>, decision: PolicyDecision): PolicyDecision {
  if (decision.effect !== 'allow') return decision;
  const highRisk = action.access === 'write' && (action.riskTier === 'high' || action.riskTier === 'critical');
  if (!highRisk && action.confirmation !== 'always') return decision;
  const { effect: _allow, ...rest } = decision;
  // The reason is added so that the receipt says why an allow became a question.
  return { ...rest, effect: 'confirm', confirmation: {}, reasons: [...decision.reasons, { code: highRisk ? 'high_risk_write' : 'action_requires_confirmation' }] };
}

/** Policy's decision on a request, as of now, with what the action adds. Rejects when there is none: no decision is never an allow. */
export async function decideOn(deps: Deps, scope: TenantScope, request: Omit<PolicyRequest, 'at'>): Promise<PolicyDecision> {
  return watchPolicy(deps.telemetry, async () => tightened(request.action, checkDecision(await deps.policy.decide(scope, { ...request, at: iso(deps.clock.now()) }))));
}
