import type { CompositeSignature, Digest, Signature } from '../crypto/values.js';
import type { TenantId } from '../tenant/scope.js';
import type { BindingSource, ExecutorKind } from './action.js';
import type { ActionAccess, ActorRef, IsoTimestamp, RegionTag, RiskTier } from './common.js';
import type { PolicyEffect, PolicyReason } from './policy.js';

/** What finally happened to the request. */
export type ReceiptOutcome = 'executed' | 'refused' | 'failed' | 'awaiting_confirmation' | 'escalated';

/** Evidence that a person or a mandate approved the action. The token itself is never stored. */
export interface ConfirmationProof {
  readonly method: 'customer_confirmation' | 'step_up' | 'mandate' | 'dual_control';
  /** Digest of the single-use confirmation token or of the mandate. */
  readonly tokenHash: Digest;
  readonly confirmedBy: ActorRef;
  readonly confirmedAt: IsoTimestamp;
}

export interface ReceiptTimings {
  readonly requestedAt: IsoTimestamp;
  readonly decidedAt: IsoTimestamp;
  readonly startedAt?: IsoTimestamp;
  readonly finishedAt?: IsoTimestamp;
  readonly durationMs: number;
}

/**
 * Everything a receipt states, before it is signed. Absent optional fields mean "did not happen":
 * a refused action has no executor and no result hash.
 */
export interface ReceiptBody {
  readonly id: string;
  /** Version of this contract. */
  readonly schemaVersion: 1;
  readonly tenantId: TenantId;
  readonly actor: ActorRef;
  readonly sessionId: string;
  readonly turnId: string;
  readonly action: {
    readonly id: string;
    readonly version: string;
    readonly access: ActionAccess;
    readonly riskTier: RiskTier;
  };
  /** Digest of the canonical JSON of the arguments. The arguments themselves are not in the receipt. */
  readonly argumentHash: Digest;
  readonly policyVersion: string;
  readonly decision: PolicyEffect;
  readonly reasons: readonly PolicyReason[];
  readonly outcome: ReceiptOutcome;
  readonly confirmation?: ConfirmationProof;
  readonly executor?: {
    readonly kind: ExecutorKind;
    readonly target: string;
    readonly bindingSource: BindingSource;
    readonly bindingVersion: string;
    readonly region?: RegionTag;
  };
  /** Digest of the canonical JSON of the unmasked result. */
  readonly resultHash?: Digest;
  /** Stable error code when the outcome is `refused` or `failed`. */
  readonly errorCode?: string;
  readonly idempotencyKey?: string;
  readonly timings: ReceiptTimings;
}

/** A signed receipt. The signature covers the canonical JSON of the body. */
export interface Receipt extends ReceiptBody {
  readonly signature: Signature | CompositeSignature;
}
