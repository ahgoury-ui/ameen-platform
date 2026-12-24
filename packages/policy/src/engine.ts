/**
 * The decision engine behind the kernel's `PolicyPort`. Rules first, then limits; the most
 * restrictive answer stands. Every decision names the rule set that produced it. When the rule set
 * or a counter cannot be read the call rejects: there is no decision, and the caller refuses.
 */
import {
  AUTH_LEVELS,
  ErrorCodes,
  PlatformError,
  canonicalJson,
  tenantIdOf,
  type AuthLevel,
  type ConfirmationTerms,
  type PolicyDecision,
  type PolicyPort,
  type PolicyReason,
  type PolicyRequest,
  type TenantScope,
} from '@ameen/kernel';
import { invalid, iso, type PolicyDeps } from './common.js';
import { checkCeilings, hitReason, limitsFor, reserveVelocity, type LimitHit } from './limits.js';
import { evaluateRules, moreRestrictive, type RuleOutcome } from './rules/evaluate.js';
import { quantityOf } from './rules/fields.js';
import type { LoadedRuleSet } from './rules/load.js';
import type { Rule } from './rules/types.js';
import type { RuleSets } from './rule-sets.js';

export interface EngineOptions {
  /** How far the time a request states may be from this node's clock. Default five minutes. */
  readonly maxClockDriftMs?: number;
}

const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const isObject = (value: unknown): boolean => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The moment the request states, in milliseconds. Refuses a request that is not shaped as the contract says. */
function checkRequest(request: PolicyRequest, now: number, maxDrift: number): number {
  if (!isObject(request) || !isObject(request.action) || !isObject(request.args) || !isObject(request.customer) || !isObject(request.channel) || !isObject(request.actor)) throw invalid('a policy request names an action, arguments, an actor, a customer and a channel');
  if (typeof request.action.id !== 'string' || !Array.isArray(request.action.slots) || !AUTH_LEVELS.includes(request.customer.authLevel)) throw invalid('the action or the customer of a policy request is not as the contract says');
  if (request.requestId !== undefined && (typeof request.requestId !== 'string' || request.requestId.length === 0 || request.requestId.length > 256)) throw invalid('requestId must be a text of 1 to 256 characters');
  const at = typeof request.at === 'string' && ISO_PATTERN.test(request.at) ? Date.parse(request.at) : Number.NaN;
  if (!Number.isFinite(at)) throw invalid('a policy request states its time with a zone');
  if (Math.abs(at - now) > maxDrift) throw invalid('the time a policy request states is too far from the clock');
  return at;
}

/**
 * What a velocity limit counts a request under. With a `requestId`, the same action with the same
 * arguments under the same id is one request however often it is decided; anything else is a new one.
 */
function countingRef(deps: PolicyDeps, request: PolicyRequest): string {
  if (request.requestId === undefined) return deps.ids.next('pol');
  // Who and what are part of it: an id alone would let different customers, or different requests, share one place.
  const who = [request.customer.id ?? null, request.sessionId, request.actor.kind, request.actor.id, request.actor.onBehalfOf?.id ?? null];
  return deps.crypto.hash('sha-256', canonicalJson([request.requestId, request.action.id, request.args, who])).value;
}

function confirmationOf(rules: readonly Rule[]): ConfirmationTerms {
  const terms = rules.map((rule) => rule.confirmation).filter((part) => part !== undefined);
  const expires = terms.map((part) => part.expiresInMs).filter((ms) => ms !== undefined);
  const prompt = terms.find((part) => part.prompt !== undefined)?.prompt;
  return {
    ...(expires.length > 0 ? { expiresInMs: Math.min(...expires) } : {}),
    ...(terms.some((part) => part.dualControl === true) ? { dualControl: true } : {}),
    ...(prompt === undefined ? {} : { prompt }),
  };
}

function requiredLevel(rules: readonly Rule[]): AuthLevel {
  const ranks = rules.map((rule) => AUTH_LEVELS.indexOf(rule.requiredAuthLevel ?? 'step_up'));
  return AUTH_LEVELS[Math.max(...ranks, 1)] ?? 'step_up';
}

/** The decision for what the rules said, with the limits that stopped the request, if any. */
export function decisionOf(loaded: LoadedRuleSet, outcome: RuleOutcome, hits: readonly LimitHit[], decidedAt: string): PolicyDecision {
  const base = { policyVersion: loaded.policyVersion, decidedAt };
  if (hits.length > 0) {
    const effect = hits.map((entry) => entry.effect).reduce<'deny' | 'escalate'>((left, right) => moreRestrictive(left, right) as 'deny' | 'escalate', 'escalate');
    const reasons = hits.filter((entry) => entry.effect === effect).map(hitReason) as [PolicyReason, ...PolicyReason[]];
    return { ...base, effect, reasons };
  }
  const { effect, reasons, rules } = outcome;
  switch (effect) {
    case 'confirm':
      return { ...base, effect, reasons, confirmation: confirmationOf(rules) };
    case 'step_up':
      return { ...base, effect, reasons, requiredAuthLevel: requiredLevel(rules) };
    case 'escalate': {
      const queue = rules.find((rule) => rule.queue !== undefined)?.queue;
      return { ...base, effect, reasons, ...(queue === undefined ? {} : { queue }) };
    }
    default:
      return { ...base, effect, reasons };
  }
}

export function createPolicyEngine(deps: PolicyDeps, ruleSets: Pick<RuleSets, 'loadActive'>, options: EngineOptions = {}): PolicyPort {
  const maxDrift = options.maxClockDriftMs ?? 300_000;
  return {
    async decide(scope: TenantScope, request: PolicyRequest): Promise<PolicyDecision> {
      tenantIdOf(scope);
      const now = deps.clock.now();
      const at = checkRequest(request, now, maxDrift);
      const loaded = await ruleSets.loadActive(scope);
      let outcome: RuleOutcome;
      try {
        outcome = evaluateRules(loaded, request, at);
      } catch (error) {
        // Evaluation is total over a valid rule set; anything thrown here is a defect, and a defect refuses.
        throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the rules could not be evaluated', { cause: error });
      }
      let hits: LimitHit[] = [];
      if (outcome.effect === 'allow' || outcome.effect === 'confirm') {
        const limits = limitsFor(loaded.content.limits, request.action.id);
        const quantity = limits.length > 0 ? quantityOf(request, loaded.content.amount) : {};
        const ceilings = checkCeilings(limits, quantity);
        // Every limit is evaluated, so that an escalating one never hides a denying one. A request a ceiling already stops takes no place.
        const velocity = await reserveVelocity({ kv: deps.storage.kv, clock: deps.clock, crypto: deps.crypto }, scope, limits, request, quantity, countingRef(deps, request), ceilings.length > 0);
        hits = [...ceilings, ...velocity];
      }
      return Object.freeze(decisionOf(loaded, outcome, hits, iso(now)));
    },
  };
}
