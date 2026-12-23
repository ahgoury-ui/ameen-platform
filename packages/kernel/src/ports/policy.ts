import type { PolicyDecision, PolicyRequest } from '../contracts/policy.js';
import type { TenantScope } from '../tenant/scope.js';

/**
 * Decides whether an action may run. An implementation that cannot load the tenant's rules returns
 * `deny`; it never throws its way to an implicit allow.
 */
export interface PolicyPort {
  decide(scope: TenantScope, request: PolicyRequest): Promise<PolicyDecision>;
}
