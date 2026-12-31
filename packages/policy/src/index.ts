/**
 * @ameen/policy: the decision engine behind the kernel's `PolicyPort` (declarative rules, built-in
 * limits, versioned rule sets), and maker–checker approvals with break-glass. See docs/guides/policy.md.
 */
import { createIdGenerator, cryptoRegistry, systemClock, type Clock, type CryptoRegistry, type IdGenerator, type PolicyPort } from '@ameen/kernel';
import { createApprovals, type ApprovalOptions, type Approvals } from './approvals.js';
import { createBreakGlass, type BreakGlass, type BreakGlassOptions } from './break-glass.js';
import type { PolicyDeps } from './common.js';
import { createPolicyEngine, type EngineOptions } from './engine.js';
import { createRuleSets, type RuleSets } from './rule-sets.js';

export { ZERO, parseDecimal, compareDecimal, addDecimal, formatDecimal } from './decimal.js';
export type { Decimal } from './decimal.js';
export { OPERATORS } from './rules/types.js';
export type { CeilingLimit, Comparison, Condition, Limit, LimitEffect, Operator, QuantityBinding, Rule, RuleReason, RuleSet, RuleSetIssue, VelocityLimit } from './rules/types.js';
export { checkRuleSet, loadRuleSet } from './rules/load.js';
export type { LoadedRuleSet } from './rules/load.js';
export { EFFECT_PRECEDENCE, evaluateCondition, evaluateRules } from './rules/evaluate.js';
export type { RuleOutcome, Truth } from './rules/evaluate.js';
export { factsOf, quantityOf } from './rules/fields.js';
export type { Facts, Quantity } from './rules/fields.js';
export { limitsSource } from './personal.js';
export { VELOCITY_NAMESPACE, checkCeilings, limitsFor } from './limits.js';
export type { LimitCode, LimitHit } from './limits.js';
export { decisionOf } from './engine.js';
export type { EngineOptions } from './engine.js';
export { ACTIVATE_KIND, ACTIVE_KEY, ACTIVE_NAMESPACE, RULE_SETS } from './rule-sets.js';
export type { ActivationAuthority, ActiveRuleSet, ApprovalCheck, RuleSets, StoredRuleSet } from './rule-sets.js';
export { CHANGES } from './approvals.js';
export type { AppliedChange, ApprovalOptions, Approvals, ChangeDecision, ChangeKind, ChangeRequest, ChangeStatus, DecideInput, SubmitInput } from './approvals.js';
export { BREAK_GLASS_PERMISSION, GRANTS } from './break-glass.js';
export type { BreakGlass, BreakGlassGrant, BreakGlassOptions, OpenInput } from './break-glass.js';

export { createDecisionFacts, FACTS_DAYS, FACTS_NAMESPACE } from './effect/keeper.js';
export type { DecisionFacts, DecisionFactsDeps } from './effect/keeper.js';
export type { KeptFacts } from './effect/facts.js';
export type { FieldName } from './effect/named.js';
export type { PastRequest } from './effect/past.js';
export type { Answer, Finish } from './effect/answers.js';
export { createTrial, longestPeriod } from './effect/trial.js';
export type { Trial, TrialOptions, Verdict } from './effect/trial.js';

export interface PolicyOptions {
  readonly storage: PolicyDeps['storage'];
  readonly ledger: PolicyDeps['ledger'];
  readonly identity: PolicyDeps['identity'];
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  readonly ids?: IdGenerator;
  readonly engine?: EngineOptions;
  readonly approvals?: ApprovalOptions;
  readonly breakGlass?: BreakGlassOptions;
}

export interface Policy {
  /** The kernel's `PolicyPort`, for the action gateway. */
  readonly engine: PolicyPort;
  readonly ruleSets: RuleSets;
  readonly approvals: Approvals;
  readonly breakGlass: BreakGlass;
}

/** Everything policy offers, wired over one storage port, one ledger and one identity port. Called by the composition root. */
export function createPolicy(options: PolicyOptions): Policy {
  const clock = options.clock ?? systemClock;
  const deps: PolicyDeps = {
    storage: options.storage,
    ledger: options.ledger,
    identity: options.identity,
    clock,
    crypto: options.crypto ?? cryptoRegistry,
    ids: options.ids ?? createIdGenerator({ clock }),
  };
  const internals = createApprovals(deps, options.approvals);
  const ruleSets = createRuleSets(deps, internals);
  const breakGlass = createBreakGlass(deps, internals, options.breakGlass);
  const { register, kinds, submit, decide, apply, get, list } = internals;
  const approvals: Approvals = Object.freeze({ register, kinds, submit, decide, apply, get, list });
  return Object.freeze({ engine: createPolicyEngine(deps, ruleSets, options.engine), ruleSets, approvals, breakGlass });
}
