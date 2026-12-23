/**
 * Receipt type tests: a receipt can state what happened and nothing that did not. Checked by the
 * compiler in the typecheck stage of verify, like contracts.types.test.ts; `compileTimeOnly` never runs.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cryptoRegistry,
  parseTenantId,
  type ConfirmationProof,
  type Digest,
  type ErrorCode,
  type MandateProof,
  type Receipt,
  type ReceiptAction,
  type ReceiptBody,
  type ReceiptExecution,
  type TenantId,
} from '../src/index.js';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
/** The receipt variants of the given stages. */
type At<S extends ReceiptBody['stage']> = Extract<ReceiptBody, { stage: S }>;
type Outcome<O extends ReceiptBody['outcome']> = Extract<ReceiptBody, { outcome: O }>;
type Known = Exclude<ReceiptBody['stage'], 'token' | 'resolution'>;

export type ReceiptAssertions = [
  Expect<Equal<ReceiptBody['stage'], 'token' | 'resolution' | 'validation' | 'precondition' | 'policy' | 'confirmation' | 'binding' | 'execution'>>,
  Expect<Equal<ReceiptBody['outcome'], 'refused' | 'awaiting_confirmation' | 'step_up_required' | 'escalated' | 'declined' | 'executed' | 'failed'>>,
  Expect<Equal<ReceiptBody['tenantId'], TenantId>>,
  Expect<Equal<Exclude<keyof Receipt, keyof ReceiptBody>, 'signature'>>,
  // What was asked is stated by every receipt except the one for a token that matched nothing.
  Expect<Equal<Exclude<ReceiptBody, { stage: 'token' }>['argumentHash'], Digest>>,
  Expect<Equal<Exclude<ReceiptBody, { stage: 'token' }>['requestedActionId'], string>>,
  Expect<Equal<At<'token'>['argumentHash'] | At<'token'>['requestedActionId'], undefined>>,
  Expect<Equal<At<'token'>['action'] | At<'token'>['policy'] | At<'token'>['confirmation'] | At<'token'>['execution'], undefined>>,
  Expect<Equal<At<'token'>['tokenHash'], Digest>>,
  Expect<Equal<At<'token'>['outcome'], 'refused'>>,
  // Policy data exists exactly from the policy stage on; action data exactly once the action was found.
  Expect<Equal<At<'token' | 'resolution' | 'validation' | 'precondition'>['policy'], undefined>>,
  Expect<Equal<At<'resolution'>['action'], undefined>>,
  Expect<Equal<At<Known>['action'], ReceiptAction>>,
  Expect<Equal<At<'policy'>['policy']['effect'], 'deny' | 'confirm' | 'step_up' | 'escalate'>>,
  Expect<Equal<At<'confirmation'>['policy']['effect'], 'confirm'>>,
  // Only allow and confirm lead on to a binding and an executor.
  Expect<Equal<At<'binding' | 'execution'>['policy']['effect'], 'allow' | 'confirm'>>,
  Expect<Equal<Exclude<ReceiptBody['stage'], 'execution'>, Exclude<ReceiptBody, { execution: ReceiptExecution }>['stage']>>,
  Expect<Equal<At<'execution'>['execution'], ReceiptExecution>>,
  Expect<Equal<Outcome<'executed'>['resultHash'], Digest>>,
  Expect<Equal<Outcome<'executed'>['errorCode'], undefined>>,
  Expect<Equal<Exclude<ReceiptBody, { outcome: 'executed' }>['resultHash'], undefined>>,
  Expect<Equal<Outcome<'refused' | 'failed'>['errorCode'], ErrorCode>>,
  Expect<Equal<Outcome<'declined' | 'awaiting_confirmation' | 'step_up_required' | 'escalated'>['errorCode'], undefined>>,
  // Past a confirm decision the proof is required; with an allow there is none, only perhaps a mandate.
  Expect<Equal<Extract<At<'binding' | 'execution'>, { policy: { effect: 'confirm' } }>['confirmation'], ConfirmationProof>>,
  Expect<Equal<Extract<At<'binding' | 'execution'>, { policy: { effect: 'confirm' } }>['mandate'], undefined>>,
  Expect<Equal<Extract<At<'binding' | 'execution'>, { policy: { effect: 'allow' } }>['confirmation'], undefined>>,
  Expect<Equal<Extract<At<'binding' | 'execution'>, { policy: { effect: 'allow' } }>['mandate'], MandateProof | undefined>>,
  Expect<Equal<Exclude<ReceiptBody['stage'], 'binding' | 'execution'>, Exclude<ReceiptBody, { confirmation: ConfirmationProof }>['stage'] & Exclude<ReceiptBody['stage'], 'binding' | 'execution'>>>,
  Expect<Equal<At<'token' | 'resolution' | 'validation' | 'precondition' | 'policy' | 'confirmation'>['confirmation'], undefined>>,
  Expect<Equal<At<'token' | 'resolution' | 'validation' | 'precondition' | 'policy' | 'confirmation'>['mandate'], undefined>>,
  Expect<Equal<ConfirmationProof['method'], 'customer_confirmation' | 'dual_control'>>,
  // The digest of the token links the receipt that issued it to the receipt that settled it.
  Expect<Equal<Outcome<'awaiting_confirmation'>['tokenHash'] | At<'confirmation'>['tokenHash'], Digest>>,
  Expect<Equal<Outcome<'step_up_required' | 'escalated'>['tokenHash'] | At<'resolution' | 'validation' | 'precondition' | 'binding' | 'execution'>['tokenHash'], undefined>>,
];

declare const receiptBody: ReceiptBody;

/** Never called: it exists to be type-checked. */
export function compileTimeOnly(): void {
  const at = '2026-01-01T00:00:00.000Z';
  const digest = cryptoRegistry.hash('sha-256', '{}');
  const base = {
    id: 'rcpt_1',
    schemaVersion: 1,
    tenantId: parseTenantId('demo-shop'),
    actor: { kind: 'customer', id: 'c1' },
    sessionId: 's1',
    turnId: 't1',
    timings: { requestedAt: at, recordedAt: at, durationMs: 1 },
  } as const;
  const common = { ...base, requestedActionId: 'orders.cancel', argumentHash: digest } as const;
  const action = { id: 'orders.cancel', version: '1', access: 'write', riskTier: 'high' } as const;
  const decided = { version: 'v1', reasons: [{ code: 'rule' }], decidedAt: at } as const;
  const allow = { ...decided, effect: 'allow' } as const;
  const confirm = { ...decided, effect: 'confirm' } as const;
  const deny = { ...decided, effect: 'deny' } as const;
  const execution = { kind: 'connector', target: 'orders', bindingSource: 'tenant', bindingVersion: '1', startedAt: at, finishedAt: at } as const;
  const tokenHash = digest;
  const resultHash = digest;
  const confirmation = { method: 'customer_confirmation', tokenHash, confirmedBy: base.actor, confirmedAt: at } as const;
  const approval = { ...confirmation, method: 'dual_control', confirmedBy: { kind: 'staff', id: 'u2' } } as const;
  const mandate = { id: 'mandate-7', hash: digest } as const;
  const pending = { ...common, stage: 'confirmation', action, policy: confirm, tokenHash } as const;
  const refusedAt = <S extends 'validation' | 'precondition'>(stage: S, errorCode: ErrorCode) => ({ ...common, stage, outcome: 'refused', errorCode, action }) as const;
  const noBinding = { ...common, stage: 'binding', outcome: 'refused', action } as const;

  // Every way the gateway pipeline can end, and everything rule 9 says must be refused and recorded.
  // A missing tenant is not here: without a tenant there is no tenant ledger, so it is an entry
  // written with `AuditLedgerPort.appendPlatform`, not a receipt.
  const endings = {
    unknownAction: { ...common, stage: 'resolution', outcome: 'refused', errorCode: 'not_found' },
    argumentsDoNotFit: refusedAt('validation', 'validation_failed'),
    notWithinAutonomy: refusedAt('precondition', 'forbidden'),
    callerNotAuthenticated: refusedAt('precondition', 'unauthenticated'),
    consentMissing: refusedAt('precondition', 'consent_missing'),
    rateLimited: refusedAt('precondition', 'rate_limited'),
    budgetExhausted: refusedAt('precondition', 'budget_exhausted'),
    killSwitchOrSafeMode: refusedAt('precondition', 'unavailable'),
    policyRulesMissingOrUnreadable: refusedAt('precondition', 'unavailable'),
    mandateSignatureInvalid: refusedAt('precondition', 'signature_invalid'),
    policyDenied: { ...common, stage: 'policy', outcome: 'refused', errorCode: 'policy_denied', action, policy: deny },
    confirmationAsked: { ...common, stage: 'policy', outcome: 'awaiting_confirmation', action, policy: confirm, tokenHash },
    stepUpAsked: { ...common, stage: 'policy', outcome: 'step_up_required', action, policy: { ...decided, effect: 'step_up' } },
    escalated: { ...common, stage: 'policy', outcome: 'escalated', action, policy: { ...decided, effect: 'escalate' } },
    deniedWhenTheConfirmationArrived: { ...common, continues: 'rcpt_0', stage: 'policy', outcome: 'refused', errorCode: 'policy_denied', action, policy: deny },
    tokenUnknownPurgedForgedOrAnotherTenants: { ...base, stage: 'token', outcome: 'refused', errorCode: 'confirmation_invalid', tokenHash },
    confirmedFromAnotherSessionOrCustomer: { ...pending, outcome: 'refused', errorCode: 'confirmation_invalid' },
    confirmationExpired: { ...pending, outcome: 'refused', errorCode: 'confirmation_invalid' },
    confirmationAlreadyUsed: { ...pending, outcome: 'refused', errorCode: 'conflict' },
    approverIsTheRequester: { ...pending, outcome: 'refused', errorCode: 'forbidden' },
    declinedByTheCustomer: { ...pending, outcome: 'declined' },
    bindingMissing: { ...noBinding, errorCode: 'binding_missing', policy: allow },
    bindingNotApprovedForWrites: { ...noBinding, errorCode: 'forbidden', policy: confirm, confirmation },
    connectorReadOnly: { ...noBinding, errorCode: 'forbidden', policy: confirm, confirmation },
    credentialMissing: { ...noBinding, errorCode: 'credential_missing', policy: confirm, confirmation },
    targetOutsideResidency: { ...noBinding, errorCode: 'residency_violation', policy: allow },
    targetAddressNotPermitted: { ...noBinding, errorCode: 'forbidden', policy: allow },
    circuitOpen: { ...noBinding, errorCode: 'unavailable', policy: allow },
    executorTimedOut: { ...common, stage: 'execution', outcome: 'failed', errorCode: 'timeout', action, policy: allow, execution },
    systemUnavailable: { ...common, stage: 'execution', outcome: 'failed', errorCode: 'unavailable', action, policy: confirm, confirmation, execution },
    resultUnusable: { ...common, stage: 'execution', outcome: 'failed', errorCode: 'internal', action, policy: allow, mandate, execution },
    executedOnAllow: { ...common, stage: 'execution', outcome: 'executed', action, policy: allow, execution, resultHash },
    executedAfterConfirmation: { ...common, stage: 'execution', outcome: 'executed', action, policy: confirm, confirmation, execution, resultHash },
    executedAfterSecondApproval: { ...common, stage: 'execution', outcome: 'executed', action, policy: confirm, confirmation: approval, execution, resultHash },
    executedUnderMandate: { ...common, stage: 'execution', outcome: 'executed', action, policy: allow, mandate, execution, resultHash },
    executedAfterStepUp: { ...common, continues: 'rcpt_0', stage: 'execution', outcome: 'executed', action, policy: allow, execution, resultHash },
  } as const satisfies Record<string, ReceiptBody>;
  void endings;

  // The body alone is not a receipt, and a body cannot leave out what it must state.
  // @ts-expect-error a receipt needs its signature
  const unsigned: Receipt = receiptBody;
  const { argumentHash, ...withoutHash } = endings.unknownAction;
  // @ts-expect-error a receipt for a request needs the argument hash
  const hashless: ReceiptBody = withoutHash;
  // @ts-expect-error a hash is an algorithm-tagged value, not bare text
  const bare: ReceiptBody = { ...endings.unknownAction, argumentHash: 'ba7816bf' };
  void [unsigned, argumentHash, hashless, bare];

  // A stage states exactly what had happened by then. Nobody can invent a policy decision.
  // @ts-expect-error a refusal before policy ran cannot carry a policy decision
  const invented1: ReceiptBody = { ...refusedAt('validation', 'validation_failed'), policy: deny };
  // @ts-expect-error an unknown action has no action metadata
  const invented2: ReceiptBody = { ...endings.unknownAction, action };
  // @ts-expect-error a refusal for a missing binding cannot claim an execution
  const invented3: ReceiptBody = { ...endings.bindingMissing, execution };
  // @ts-expect-error a policy-stage receipt needs the decision
  const invented4: ReceiptBody = { ...common, stage: 'policy', outcome: 'refused', errorCode: 'policy_denied', action };
  // @ts-expect-error the outcome must match the effect: a denial is not "awaiting confirmation"
  const invented5: ReceiptBody = { ...endings.confirmationAsked, policy: deny };
  // @ts-expect-error nothing executes on a deny
  const invented6: ReceiptBody = { ...endings.executedOnAllow, policy: deny };
  // @ts-expect-error an executed action states its result hash
  const invented7: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: allow, execution };
  // @ts-expect-error a refusal names its error code
  const invented8: ReceiptBody = { ...common, stage: 'validation', outcome: 'refused', action };
  // @ts-expect-error the error code is one from the catalogue
  const invented9: ReceiptBody = { ...endings.unknownAction, errorCode: 'whatever' };
  // @ts-expect-error a receipt has no place for a credential
  const invented10: ReceiptBody = { ...endings.unknownAction, delegated: undefined };
  void [invented1, invented2, invented3, invented4, invented5, invented6, invented7, invented8, invented9, invented10];

  // An answer whose token matched nothing: only the token's digest, never an invented request.
  // @ts-expect-error it cannot name an action it never found
  const unmatched1: ReceiptBody = { ...endings.tokenUnknownPurgedForgedOrAnotherTenants, requestedActionId: 'orders.cancel' };
  // @ts-expect-error nor an argument digest
  const unmatched2: ReceiptBody = { ...endings.tokenUnknownPurgedForgedOrAnotherTenants, argumentHash: digest };
  // @ts-expect-error nor action metadata
  const unmatched3: ReceiptBody = { ...endings.tokenUnknownPurgedForgedOrAnotherTenants, action };
  // @ts-expect-error nor a policy decision
  const unmatched4: ReceiptBody = { ...endings.tokenUnknownPurgedForgedOrAnotherTenants, policy: confirm };
  // @ts-expect-error it must carry the digest of the token that was presented
  const unmatched5: ReceiptBody = { ...base, stage: 'token', outcome: 'refused', errorCode: 'confirmation_invalid' };
  // @ts-expect-error the digest, never the token
  const unmatched6: ReceiptBody = { ...base, stage: 'token', outcome: 'refused', errorCode: 'confirmation_invalid', tokenHash: 'the-token-itself' };
  // @ts-expect-error a request that never involved a token cannot skip what was asked
  const unmatched7: ReceiptBody = { ...base, stage: 'resolution', outcome: 'refused', errorCode: 'not_found' };
  // @ts-expect-error a matched pending action states which token it was
  const unmatched8: ReceiptBody = { ...common, stage: 'confirmation', outcome: 'refused', errorCode: 'confirmation_invalid', action, policy: confirm };
  // @ts-expect-error issuing a confirmation records the digest of the token issued
  const unmatched9: ReceiptBody = { ...common, stage: 'policy', outcome: 'awaiting_confirmation', action, policy: confirm };
  // @ts-expect-error a decline is not an error
  const unmatched10: ReceiptBody = { ...endings.declinedByTheCustomer, errorCode: 'confirmation_invalid' };
  void [unmatched1, unmatched2, unmatched3, unmatched4, unmatched5, unmatched6, unmatched7, unmatched8, unmatched9, unmatched10];

  // Past a confirm decision, the proof is required: nothing runs, fails or reaches a binding without it.
  // @ts-expect-error executed on confirm without the proof
  const unproven1: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: confirm, execution, resultHash };
  // @ts-expect-error failed on confirm without the proof
  const unproven2: ReceiptBody = { ...common, stage: 'execution', outcome: 'failed', errorCode: 'timeout', action, policy: confirm, execution };
  // @ts-expect-error a binding refusal after confirm without the proof
  const unproven3: ReceiptBody = { ...noBinding, errorCode: 'binding_missing', policy: confirm };
  // @ts-expect-error an allow was not confirmed by anyone
  const unproven4: ReceiptBody = { ...endings.executedOnAllow, confirmation };
  // @ts-expect-error a mandate is not a confirmation
  const unproven5: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: confirm, confirmation: mandate, execution, resultHash };
  // @ts-expect-error a confirm decision is settled by a confirmation, not by a mandate
  const unproven6: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: confirm, mandate, execution, resultHash };
  // @ts-expect-error a step-up decision ends its request: nothing executes under it
  const unproven7: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: { ...decided, effect: 'step_up' }, confirmation, execution, resultHash };
  // @ts-expect-error an escalation ends its request: nothing executes under it
  const unproven8: ReceiptBody = { ...common, stage: 'execution', outcome: 'executed', action, policy: { ...decided, effect: 'escalate' }, confirmation, execution, resultHash };
  // @ts-expect-error nor does either reach a binding
  const unproven9: ReceiptBody = { ...noBinding, errorCode: 'binding_missing', policy: { ...decided, effect: 'step_up' } };
  // @ts-expect-error a step-up is not a method of confirmation
  const unproven10: ConfirmationProof = { ...confirmation, method: 'step_up' };
  // @ts-expect-error nor is a mandate
  const unproven11: ConfirmationProof = { ...confirmation, method: 'mandate' };
  // @ts-expect-error a mandate cannot be attached to a refusal that policy never saw
  const unproven12: ReceiptBody = { ...refusedAt('precondition', 'consent_missing'), mandate };
  void [unproven1, unproven2, unproven3, unproven4, unproven5, unproven6, unproven7, unproven8, unproven9, unproven10, unproven11, unproven12];

  // Narrowing on the stage gives the fields of that stage and no others.
  if (receiptBody.stage === 'execution' && receiptBody.outcome === 'executed') void [receiptBody.policy.version, receiptBody.execution.target, receiptBody.resultHash.alg];
  if (receiptBody.stage === 'execution' && receiptBody.confirmation) void [receiptBody.confirmation.tokenHash.alg, receiptBody.policy.effect satisfies 'confirm'];
  if (receiptBody.stage === 'token') void receiptBody.tokenHash.alg;
  // @ts-expect-error without narrowing, the policy version may not exist
  void receiptBody.policy.version;
  // @ts-expect-error without narrowing, there may be no confirmation
  void receiptBody.confirmation.tokenHash;
}

test('receipt stages are covered by the compile-time cases', () => {
  assert.equal(typeof compileTimeOnly, 'function');
});
