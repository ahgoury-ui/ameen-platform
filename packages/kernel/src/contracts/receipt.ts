import type { CompositeSignature, Digest, Signature } from '../crypto/values.js';
import type { ErrorCode } from '../errors.js';
import type { TenantId } from '../tenant/scope.js';
import type { BindingSource, ExecutorKind } from './action.js';
import type { ActionAccess, ActorRef, IsoTimestamp, RegionTag, RiskTier } from './common.js';
import type { PolicyEffect, PolicyReason } from './policy.js';

/**
 * Evidence that a person approved this action. The token itself is never stored. Required on every
 * receipt of a request that went past a `confirm` decision.
 */
export interface ConfirmationProof {
  /** `dual_control`: a second person approved, not the one who asked; `confirmedBy` is that person. */
  readonly method: 'customer_confirmation' | 'dual_control';
  /** Digest of the single-use confirmation token. The same digest is on the receipt that issued it. */
  readonly tokenHash: Digest;
  readonly confirmedBy: ActorRef;
  readonly confirmedAt: IsoTimestamp;
}

/**
 * The standing permission a request ran under when policy allowed it without asking: a signed limit
 * the customer granted beforehand. It is not a confirmation of this action and is never recorded as one.
 */
export interface MandateProof {
  readonly id: string;
  /** Digest of the signed mandate as it was presented. */
  readonly hash: Digest;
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

/** What every receipt states, whatever was asked. */
interface ReceiptBase {
  readonly id: string;
  /** Version of this contract. */
  readonly schemaVersion: 1;
  readonly tenantId: TenantId;
  readonly actor: ActorRef;
  readonly sessionId: string;
  readonly turnId: string;
  readonly idempotencyKey?: string;
  /**
   * The receipt of the earlier request that this one takes up again: the same action asked anew
   * after a step-up, by the person an escalation went to, or re-decided when a confirmation arrived.
   */
  readonly continues?: string;
  readonly timings: ReceiptTimings;
}

/** What was asked. Known for every request except an answer to a confirmation that matched nothing. */
interface ReceiptRequest {
  /** The action id as it was asked for, whether or not such an action exists. */
  readonly requestedActionId: string;
  /** Digest of the canonical JSON of the arguments as received. The arguments themselves are not in the receipt. */
  readonly argumentHash: Digest;
}

type ReceiptPart = 'action' | 'policy' | 'tokenHash' | 'confirmation' | 'mandate' | 'execution' | 'resultHash' | 'errorCode';
type Without<Parts extends string> = { readonly [P in Parts]?: never };

/** A stage's fields, with the parts in `Absent` forbidden: a receipt never carries a decision or a call that did not happen. */
type Stage<Absent extends ReceiptPart, Fields> = ReceiptBase & ReceiptRequest & Without<Absent> & Fields;

interface Refused {
  readonly outcome: 'refused';
  readonly errorCode: ErrorCode;
}

interface Failed {
  readonly outcome: 'failed';
  readonly errorCode: ErrorCode;
}

/**
 * How a request got past policy. Only two decisions lead on to a binding and an executor:
 * `allow`, alone or under a mandate, and `confirm`, which then requires the proof. A `step_up`
 * or `escalate` decision ends its request; what follows is a new request with its own decision
 * and its own receipt, linked by `continues`.
 */
type Authorised =
  | { readonly policy: ReceiptPolicy<'allow'>; readonly mandate?: MandateProof; readonly confirmation?: never }
  | { readonly policy: ReceiptPolicy<'confirm'>; readonly confirmation: ConfirmationProof; readonly mandate?: never };

/** A pending action that a confirmation token matched: the action, the decision that asked, and the token's digest. */
interface Pending {
  readonly stage: 'confirmation';
  readonly action: ReceiptAction;
  readonly policy: ReceiptPolicy<'confirm'>;
  readonly tokenHash: Digest;
}

/**
 * Everything a receipt states, before it is signed. `stage` names the step of the pipeline that
 * settled the request; each stage carries exactly what had happened by then:
 *
 * | stage | settled by | request | action | policy | execution |
 * |---|---|---|---|---|---|
 * | `token` | an answer to a confirmation whose token matches no pending action of this tenant | no | no | no | no |
 * | `resolution` | no such action for this tenant | yes | no | no | no |
 * | `validation` | the arguments do not fit the action | yes | yes | no | no |
 * | `precondition` | something needed before a decision is missing: consent, a limit, the rules themselves | yes | yes | no | no |
 * | `policy` | policy denied, or asked for confirmation, step-up or escalation | yes | yes | yes | no |
 * | `confirmation` | the pending action was declined, or its confirmation was invalid, expired or already used | yes | yes | yes | no |
 * | `binding` | no usable binding or credential, or the target is not permitted | yes | yes | yes | no |
 * | `execution` | the executor ran: it succeeded or failed | yes | yes | yes | yes |
 *
 * A `token` receipt carries the digest of the token that was presented and nothing about any
 * action: inventing an action id or an argument digest for it would put a false statement in signed
 * evidence. A request with no tenant has no tenant ledger and so no receipt; it is recorded through
 * `AuditLedgerPort.appendPlatform`.
 */
export type ReceiptBody =
  | (ReceiptBase &
      Without<keyof ReceiptRequest | Exclude<ReceiptPart, 'tokenHash' | 'errorCode'>> &
      Refused & { readonly stage: 'token'; readonly tokenHash: Digest })
  | Stage<Exclude<ReceiptPart, 'errorCode'>, Refused & { readonly stage: 'resolution' }>
  | Stage<Exclude<ReceiptPart, 'errorCode' | 'action'>, Refused & { readonly stage: 'validation' | 'precondition'; readonly action: ReceiptAction }>
  | Stage<
      'tokenHash' | 'confirmation' | 'mandate' | 'execution' | 'resultHash',
      Refused & { readonly stage: 'policy'; readonly action: ReceiptAction; readonly policy: ReceiptPolicy<'deny'> }
    >
  | Stage<
      'confirmation' | 'mandate' | 'execution' | 'resultHash' | 'errorCode',
      /** `tokenHash`: digest of the token that was issued to the customer. */
      { readonly stage: 'policy'; readonly outcome: 'awaiting_confirmation'; readonly action: ReceiptAction; readonly policy: ReceiptPolicy<'confirm'>; readonly tokenHash: Digest }
    >
  | Stage<
      'tokenHash' | 'confirmation' | 'mandate' | 'execution' | 'resultHash' | 'errorCode',
      { readonly stage: 'policy'; readonly action: ReceiptAction } & (
        | { readonly outcome: 'step_up_required'; readonly policy: ReceiptPolicy<'step_up'> }
        | { readonly outcome: 'escalated'; readonly policy: ReceiptPolicy<'escalate'> }
      )
    >
  | Stage<'confirmation' | 'mandate' | 'execution' | 'resultHash', Pending & Refused>
  /** The customer said no. That is an answer, not an error. */
  | Stage<'confirmation' | 'mandate' | 'execution' | 'resultHash' | 'errorCode', Pending & { readonly outcome: 'declined' }>
  | Stage<'tokenHash' | 'execution' | 'resultHash', Refused & Authorised & { readonly stage: 'binding'; readonly action: ReceiptAction }>
  | Stage<
      'tokenHash' | 'errorCode',
      Authorised & {
        readonly stage: 'execution';
        readonly outcome: 'executed';
        readonly action: ReceiptAction;
        readonly execution: ReceiptExecution;
        /** Digest of the canonical JSON of the unmasked result. */
        readonly resultHash: Digest;
      }
    >
  | Stage<
      'tokenHash' | 'resultHash',
      Failed & Authorised & { readonly stage: 'execution'; readonly action: ReceiptAction; readonly execution: ReceiptExecution }
    >;

export type ReceiptStage = ReceiptBody['stage'];
export type ReceiptOutcome = ReceiptBody['outcome'];

/**
 * A signed receipt. The signature covers the canonical JSON of the body; one that names the time it
 * was made at (`signedAt`) covers that time and the body, as the trust package writes them.
 */
export type Receipt = ReceiptBody & { readonly signature: Signature | CompositeSignature };
