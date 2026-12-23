import type { PolicyDecision, PolicyRequest } from '../contracts/policy.js';
import type { TenantScope } from '../tenant/scope.js';

/**
 * Decides whether an action may run. A decision states the version of the rules that produced it,
 * so an implementation that cannot load the tenant's rules has no decision to give: it rejects with
 * `unavailable`. The caller treats every rejection as a refusal, recorded at the `precondition`
 * stage with no policy block, and never as an allow.
 */
export interface PolicyPort {
  decide(scope: TenantScope, request: PolicyRequest): Promise<PolicyDecision>;
}
