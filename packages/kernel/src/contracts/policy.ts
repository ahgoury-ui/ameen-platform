import type { JsonObject } from '../json.js';
import type { ActionDef } from './action.js';
import type { ActorRef, AuthLevel, AutonomyLevel, ChannelRef, CustomerRef, IsoTimestamp, LocalizedText } from './common.js';

export const POLICY_EFFECTS = Object.freeze(['allow', 'deny', 'confirm', 'step_up', 'escalate'] as const);
export type PolicyEffect = (typeof POLICY_EFFECTS)[number];

/** Why a decision was taken. `code` is stable; `ruleId` names the rule that matched. */
export interface PolicyReason {
  readonly code: string;
  readonly ruleId?: string;
  readonly message?: string;
}

interface PolicyDecisionBase {
  /** Version of the rule set that produced the decision. Copied into the receipt. */
  readonly policyVersion: string;
  /** Never empty: an allow names the rule or default that allowed. */
  readonly reasons: readonly [PolicyReason, ...PolicyReason[]];
  readonly decidedAt: IsoTimestamp;
}

export interface ConfirmationTerms {
  readonly prompt?: LocalizedText;
  readonly expiresInMs?: number;
  /** A second person must approve, not the one who asked. */
  readonly dualControl?: boolean;
}

export type PolicyDecision =
  | (PolicyDecisionBase & { readonly effect: 'allow' })
  | (PolicyDecisionBase & { readonly effect: 'deny' })
  | (PolicyDecisionBase & { readonly effect: 'confirm'; readonly confirmation: ConfirmationTerms })
  | (PolicyDecisionBase & { readonly effect: 'step_up'; readonly requiredAuthLevel: AuthLevel })
  | (PolicyDecisionBase & { readonly effect: 'escalate'; readonly queue?: string });

/** What policy is asked. The tenant comes from the scope passed beside it. */
export interface PolicyRequest {
  readonly action: ActionDef;
  readonly args: JsonObject;
  readonly actor: ActorRef;
  readonly customer: CustomerRef;
  readonly channel: ChannelRef;
  readonly sessionId: string;
  /** The strategy level of the turn that proposed the action. */
  readonly strategyLevel: AutonomyLevel;
  readonly at: IsoTimestamp;
  /**
   * Names one request across the decisions taken on it: the decision when it is proposed and the
   * decision when its confirmation arrives carry the same id, so a limit counts the request once.
   * Without it every decision counts as a new request. Set by the action gateway, never by a model.
   */
  readonly requestId?: string;
  /** Further facts for rules, such as a mandate reference. */
  readonly context?: JsonObject;
}
