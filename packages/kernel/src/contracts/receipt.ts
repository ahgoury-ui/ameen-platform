import type { CompositeSignature, Digest, Signature } from '../crypto/values.js';
import type { ErrorCode } from '../errors.js';
import type { TenantId } from '../tenant/scope.js';
import type { BindingSource, ExecutorKind } from './action.js';
import type { ActionAccess, ActorRef, IsoTimestamp, RegionTag, RiskTier } from './common.js';
import type { PolicyEffect, PolicyReason } from './policy.js';

/** Evidence that a person or a mandate approved the action. The token itself is never stored. */
export interface ConfirmationProof {
  readonly method: 'customer_confirmation' | 'step_up' | 'mandate' | 'dual_control';
  /** Digest of the single-use confirmation token or of the mandate. */
  readonly tokenHash: Digest;
  readonly confirmedBy: ActorRef;
  readonly confirmedAt: IsoTimestamp;
}

/** The action as it was defined when the request was handled. Present only when the action was found. */
export interface ReceiptAction {
  readonly id: string;
  readonly version: string;
  readonly access: ActionAccess;
  readonly riskTier: RiskTier;
}

/** What policy decided. Present only when policy really ran. */
export interface ReceiptPolicy<E extends PolicyEffect = PolicyEffect> {
  readonly version: string;
  readonly effect: E;
  readonly reasons: readonly [PolicyReason, ...PolicyReason[]];
  readonly decidedAt: IsoTimestamp;
}

/** What was called. Present only when an executor was really started. No credentials. */
export interface ReceiptExecution {
  readonly kind: ExecutorKind;
  readonly target: string;
  readonly bindingSource: BindingSource;
  readonly bindingVersion: string;
  readonly region?: RegionTag;
  readonly startedAt: IsoTimestamp;
  readonly finishedAt: IsoTimestamp;
}

export interface ReceiptTimings {
  readonly requestedAt: IsoTimestamp;
  readonly recordedAt: IsoTimestamp;
  readonly durationMs: number;
}

interface ReceiptCommon {
  readonly id: string;
  /** Version of this contract. */
  readonly schemaVersion: 1;
  readonly tenantId: TenantId;
  readonly actor: ActorRef;
  readonly sessionId: string;
  readonly turnId: string;
  /** The action id as it was asked for, whether or not such an action exists. */
  readonly requestedActionId: string;
  /** Digest of the canonical JSON of the arguments as received. The arguments themselves are not in the receipt. */
  readonly argumentHash: Digest;
  readonly idempotencyKey?: string;
  readonly timings: ReceiptTimings;
}

type ReceiptPart = 'action' | 'policy' | 'confirmation' | 'execution' | 'resultHash' | 'errorCode';

/** A stage's fields, with the parts in `Absent` forbidden: a receipt never carries a decision or a call that did not happen. */
type Stage<Absent extends ReceiptPart, Fields> = ReceiptCommon & { readonly [P in Absent]?: never } & Fields;

/**
 * Everything a receipt states, before it is signed. `stage` names the step of the pipeline that
 * settled the request; each stage carries exactly what had happened by then:
 *
 * | stage | settled by | action | policy | execution |
 * |---|---|---|---|---|
 * | `resolution` | no such action for this tenant | no | no | no |
 * | `validation` | the arguments do not fit the action | yes | no | no |
 * | `precondition` | something required before policy is missing, such as consent | yes | no | no |
 * | `policy` | policy denied, or asked for confirmation, step-up or escalation | yes | yes | no |
 * | `confirmation` | the confirmation was declined, invalid or expired | yes | yes | no |
 * | `binding` | no usable binding or credential, or the target is not permitted | yes | yes | no |
 * | `execution` | the executor ran: it succeeded or failed | yes | yes | yes |
 */
export type ReceiptBody =
  | Stage<'action' | 'policy' | 'confirmation' | 'execution' | 'resultHash', { readonly stage: 'resolution'; readonly outcome: 'refused'; readonly errorCode: ErrorCode }>
  | Stage<
      'policy' | 'confirmation' | 'execution' | 'resultHash',
      { readonly stage: 'validation' | 'precondition'; readonly outcome: 'refused'; readonly errorCode: ErrorCode; readonly action: ReceiptAction }
    >
  | Stage<
      'confirmation' | 'execution' | 'resultHash',
      { readonly stage: 'policy'; readonly outcome: 'refused'; readonly errorCode: ErrorCode; readonly action: ReceiptAction; readonly policy: ReceiptPolicy<'deny'> }
    >
  | Stage<
      'confirmation' | 'execution' | 'resultHash' | 'errorCode',
      { readonly stage: 'policy'; readonly action: ReceiptAction } & (
        | { readonly outcome: 'awaiting_confirmation'; readonly policy: ReceiptPolicy<'confirm'> }
        | { readonly outcome: 'step_up_required'; readonly policy: ReceiptPolicy<'step_up'> }
        | { readonly outcome: 'escalated'; readonly policy: ReceiptPolicy<'escalate'> }
      )
    >
  | Stage<
      'execution' | 'resultHash' | 'confirmation',
      { readonly stage: 'confirmation'; readonly outcome: 'refused'; readonly errorCode: ErrorCode; readonly action: ReceiptAction; readonly policy: ReceiptPolicy<'confirm'> }
    >
  | Stage<
      'execution' | 'resultHash',
      {
        readonly stage: 'binding';
        readonly outcome: 'refused';
        readonly errorCode: ErrorCode;
        readonly action: ReceiptAction;
        readonly policy: ReceiptPolicy<'allow' | 'confirm'>;
        readonly confirmation?: ConfirmationProof;
      }
    >
  | Stage<
      'errorCode',
      {
        readonly stage: 'execution';
        readonly outcome: 'executed';
        readonly action: ReceiptAction;
        readonly policy: ReceiptPolicy<'allow' | 'confirm'>;
        readonly confirmation?: ConfirmationProof;
        readonly execution: ReceiptExecution;
        /** Digest of the canonical JSON of the unmasked result. */
        readonly resultHash: Digest;
      }
    >
  | Stage<
      'resultHash',
      {
        readonly stage: 'execution';
        readonly outcome: 'failed';
        readonly errorCode: ErrorCode;
        readonly action: ReceiptAction;
        readonly policy: ReceiptPolicy<'allow' | 'confirm'>;
        readonly confirmation?: ConfirmationProof;
        readonly execution: ReceiptExecution;
      }
    >;

export type ReceiptStage = ReceiptBody['stage'];
export type ReceiptOutcome = ReceiptBody['outcome'];

/** A signed receipt. The signature covers the canonical JSON of the body. */
export type Receipt = ReceiptBody & { readonly signature: Signature | CompositeSignature };
