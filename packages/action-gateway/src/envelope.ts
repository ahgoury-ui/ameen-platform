/**
 * What the two entry points share: reading a call's own fields so that a receipt can always be
 * written about it, finding the tenant of the running flow, and checking a policy decision before
 * it is acted on.
 */
import { AUTH_LEVELS, AUTONOMY_LEVELS, ErrorCodes, POLICY_EFFECTS, currentTenant, type ActorKind, type ActorRef, type CustomerRef, type PolicyDecision, type Tenant, type TenantId } from '@ameen/kernel';
import { GATEWAY, fail, isRecord, isText } from './common.js';

const ACTOR_KINDS: readonly ActorKind[] = ['customer', 'staff', 'agent', 'external_agent', 'service', 'system'];
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

const isParty = (value: unknown): boolean => isRecord(value) && ACTOR_KINDS.includes(value['kind'] as ActorKind) && isText(value['id'], 256);

/** The actor as a receipt can carry it, or `undefined` when what was passed names nobody. */
export function readActor(value: unknown): ActorRef | undefined {
  if (!isParty(value)) return undefined;
  const { kind, id, onBehalfOf } = value as ActorRef;
  if (onBehalfOf === undefined) return { kind, id };
  return isParty(onBehalfOf) ? { kind, id, onBehalfOf: { kind: onBehalfOf.kind, id: onBehalfOf.id } } : undefined;
}

export const UNKNOWN_ACTOR: ActorRef = GATEWAY;

export function isCustomer(value: unknown): value is CustomerRef {
  return isRecord(value) && (AUTH_LEVELS as readonly unknown[]).includes(value['authLevel']) && (value['id'] === undefined || isText(value['id'], 256));
}

export const isLevel = (value: unknown): boolean => (AUTONOMY_LEVELS as readonly unknown[]).includes(value);

/** A text for a receipt: what was passed when it is a text, the empty text otherwise. */
export const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The tenant of the running flow. The gateway needs the tenant itself, not only its id: its mode
 * decides whether demonstration data may answer, its residency where data may go. A call outside
 * a tenant's flow has none and is refused.
 */
export function flowTenant(tenantId: TenantId): Tenant | undefined {
  try {
    const tenant = currentTenant();
    return tenant.id === tenantId ? tenant : undefined;
  } catch {
    return undefined;
  }
}

/** The decision, when it is one. Anything else is treated as no decision at all, which refuses. */
export function checkDecision(value: unknown): PolicyDecision {
  const decision = value as PolicyDecision;
  const sound =
    isRecord(value) &&
    (POLICY_EFFECTS as readonly unknown[]).includes(decision.effect) &&
    isText(decision.policyVersion, 512) &&
    typeof decision.decidedAt === 'string' &&
    TIME.test(decision.decidedAt) &&
    Array.isArray(decision.reasons) &&
    decision.reasons.length > 0 &&
    decision.reasons.every((reason) => isRecord(reason) && typeof reason.code === 'string' && (reason.ruleId === undefined || typeof reason.ruleId === 'string') && (reason.message === undefined || typeof reason.message === 'string'));
  if (!sound) throw fail(ErrorCodes.UNAVAILABLE, 'decision_unreadable');
  if (decision.effect === 'confirm' && !isRecord(decision.confirmation)) throw fail(ErrorCodes.UNAVAILABLE, 'decision_unreadable');
  if (decision.effect === 'step_up' && !(AUTH_LEVELS as readonly unknown[]).includes(decision.requiredAuthLevel)) throw fail(ErrorCodes.UNAVAILABLE, 'decision_unreadable');
  return decision;
}
