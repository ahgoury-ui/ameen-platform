import type { PublicError } from '../errors.js';
import type { JsonValue } from '../json.js';
import type { TenantId } from '../tenant/scope.js';
import type { ActorRef, AutonomyLevel, ChannelRef, Citation, CustomerRef, IsoTimestamp, Locale } from './common.js';
import type { Principal } from './identity.js';
import type { UiPayload } from './ui.js';

/** What the customer sent. */
export type TurnInput =
  | { readonly kind: 'text'; readonly text: string }
  /** A press on a `UiAction`. */
  | { readonly kind: 'ui_action'; readonly actionId: string; readonly value?: JsonValue }
  /** The answer to a confirmation request. */
  | { readonly kind: 'confirmation'; readonly token: string; readonly accepted: boolean };

/** One message from a channel, already attributed to a tenant, a customer and a session. */
export interface TurnRequest {
  readonly tenantId: TenantId;
  readonly sessionId: string;
  /** Chosen by the channel so a redelivered message is not processed twice. */
  readonly idempotencyKey?: string;
  readonly customer: CustomerRef;
  /**
   * The authenticated caller, when there is one. It is what lets an action run in the tenant's
   * systems as this caller; it is carried to the action gateway and never written to a receipt.
   */
  readonly principal?: Principal;
  /** Set when someone or something other than the customer speaks, such as the customer's own AI agent. */
  readonly actor?: ActorRef;
  readonly channel: ChannelRef;
  readonly locale: Locale;
  readonly input: TurnInput;
  readonly receivedAt: IsoTimestamp;
}

/** The notice that the customer is talking to an AI system. */
export interface Disclosure {
  readonly version: string;
  readonly locale: Locale;
  readonly text: string;
  /** Whether this response is the one that must show it. */
  readonly show: boolean;
}

/** What the customer is asked to confirm. The token is bound to tenant, customer, session and arguments. */
export interface ConfirmationRequest {
  readonly token: string;
  readonly actionId: string;
  readonly expiresAt: IsoTimestamp;
  readonly summary: UiPayload;
}

export type TurnStatus =
  | 'answered'
  | 'needs_input'
  | 'needs_confirmation'
  | 'needs_step_up'
  | 'handed_off'
  | 'refused'
  | 'failed';

export interface TurnTimings {
  readonly startedAt: IsoTimestamp;
  readonly finishedAt: IsoTimestamp;
  readonly durationMs: number;
}

export interface TurnResponse {
  readonly tenantId: TenantId;
  readonly sessionId: string;
  readonly turnId: string;
  readonly status: TurnStatus;
  readonly locale: Locale;
  readonly text: string;
  readonly ui: readonly UiPayload[];
  readonly citations: readonly Citation[];
  readonly disclosure?: Disclosure;
  readonly confirmation?: ConfirmationRequest;
  /** Receipts of the actions this turn requested. */
  readonly receiptIds: readonly string[];
  /** The strategy level the turn ran at. */
  readonly strategyLevel: AutonomyLevel;
  /** Present when the status is `refused` or `failed`. */
  readonly error?: PublicError;
  readonly timings: TurnTimings;
}

/** A piece of a streamed turn. The last event is always `done` or `error`. */
export type TurnEvent =
  | { readonly kind: 'status'; readonly turnId: string; readonly stage: string }
  | { readonly kind: 'text_delta'; readonly turnId: string; readonly text: string }
  | { readonly kind: 'ui'; readonly turnId: string; readonly payload: UiPayload }
  | { readonly kind: 'done'; readonly turnId: string; readonly response: TurnResponse }
  | { readonly kind: 'error'; readonly turnId: string; readonly error: PublicError };
