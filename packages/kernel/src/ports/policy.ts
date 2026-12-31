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

/** A request that policy decided and that has its receipt. */
export interface DecidedRequest {
  readonly receiptId: string;
  readonly request: PolicyRequest;
  /** From the `ErasurePort`, taken before the request was decided. */
  readonly erasureStamp?: string;
}

/**
 * Remembers what was decided on, so that another set of rules can be tried on it later. It guards
 * nothing: `keep` returns at once, never rejects and never throws, and what could not be kept is
 * missing where it is looked for, and said to be missing.
 */
export interface DecisionFactsPort {
  keep(scope: TenantScope, decided: DecidedRequest): void;
}
