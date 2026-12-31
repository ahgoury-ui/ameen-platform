/** What a caller said or pressed as a turn. It decides nothing. Whoever signed in goes along as they are known here: with what they may read, and without a token, which stayed at the site. */
import { ErrorCodes, PlatformError, tenantIdOf, type Principal, type TenantScope, type TurnInput, type TurnRequest } from '@ameen/kernel';

export const CALL = 'call';

export interface CallInbound {
  readonly sessionId: string;
  /** The name of the call, a digest. */
  readonly call: string;
  readonly step: number;
  readonly input: TurnInput;
  readonly locale: string;
  readonly receivedAt: string;
}

/** One step is one turn, however often the provider brings it: its number says so, and never what was heard. */
export function callTurn(scope: TenantScope, { sessionId, call, step, input, locale, receivedAt }: CallInbound, principal: Principal): TurnRequest {
  const tenantId = tenantIdOf(scope);
  if (principal.tenantId !== tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'telephone: the caller belongs to another tenant');
  if (principal.kind !== 'customer') throw new PlatformError(ErrorCodes.FORBIDDEN, 'telephone: only customers talk on this channel');
  const who = principal.authLevel === 'anonymous' ? { customer: { authLevel: 'anonymous' as const } } : { customer: { id: principal.id, authLevel: principal.authLevel }, principal };
  return { tenantId, sessionId, idempotencyKey: `${CALL}:${call}:${step}`, ...who, channel: { kind: CALL, address: call }, locale, input, receivedAt };
}
