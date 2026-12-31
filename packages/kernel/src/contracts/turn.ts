import type { PublicError } from '../errors.js';
import type { JsonValue } from '../json.js';
import type { TenantId } from '../tenant/scope.js';
import type { ActorRef, AutonomyLevel, ChannelRef, Citation, CustomerRef, IsoTimestamp, Locale } from './common.js';
import type { Principal } from './identity.js';
import type { UiPayload } from './ui.js';

/** What a channel knows of a message that was spoken. It states facts and draws no conclusion from them: whether a yes was a yes is decided by the engine. */
export interface Heard {
  /** How sure the provider was of the words, from 0 to 1. Not there when it does not say. */
  readonly certainty?: number;
  /** The question of the assistant that had been spoken to its end before the customer began to speak: the id its buttons carry. */
  readonly after?: string;
}

/** What the customer sent. */
export type TurnInput =
  /** `heard`: it was spoken, and somebody else made the words of it. */
  | { readonly kind: 'text'; readonly text: string; readonly heard?: Heard }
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
  /** What the channel was given for the customer by `ErasurePort.stamp` before it looked at anything it keeps about them. Without it, the turn asks when it begins. */
  readonly erasureStamp?: string;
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
  /** A person has the conversation: the message was given to them, and the assistant said nothing to it. */
  | 'with_person'
  | 'refused'
  | 'failed';

/** Something for the customer that is no answer of the assistant: the words of a person, or what the platform says of the request that waits for one. */
export interface HandoffMessage {
  /** Names it, so that it is shown once however often it arrives. */
  readonly id: string;
  readonly at: IsoTimestamp;
  readonly from: 'person' | 'platform';
  /** Whom it is from, as the tenant calls them: the title of the queue, never the name of who wrote it. */
  readonly name: string;
  /** Plain text. */
  readonly text: string;
}

/** Where the request of a customer for a person stands, and what there is for them to read. */
export interface HandoffView {
  /** `unknown`: it could not be looked up for this answer. What the client knew still holds, and `askAgainMs` says when to ask. */
  readonly state: 'waiting' | 'taken' | 'none' | 'unknown';
  readonly queue?: string;
  readonly messages: readonly HandoffMessage[];
  /** Something waits that is not shown at this level of sign-in. */
  readonly signIn?: string;
  /** The way out, as long as there is one: what a press on it carries, and its words. */
  readonly leave?: { readonly id: string; readonly label: string };
  /** When to ask again for messages. Not there when there is nothing to wait for. */
  readonly askAgainMs?: number;
}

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
  /** For a customer whose request a person has, or is to have. */
  readonly handoff?: HandoffView;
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

/** Where one request of a turn went and how that was decided. For evaluation and operations; it is never sent to a customer. */
export interface TurnRouteTrace {
  readonly agent?: string;
  readonly subAgent?: string;
  readonly action?: string;
  /**
   * `rule`: a routing rule of a pack or the tenant; `score`: weighted patterns; `model`: a model
   * classified or planned it; `dialogue`: a running dialogue was continued; `none`: nothing was found.
   */
  readonly decidedBy: 'rule' | 'score' | 'model' | 'dialogue' | 'none';
  /** The rule that held, for `rule`. */
  readonly ruleId?: string;
  /** 0 to 1. */
  readonly confidence: number;
  /** What became of the request in this turn. */
  readonly outcome: 'answered' | 'asked' | 'confirmation' | 'queued' | 'refused' | 'failed' | 'none';
  /** The slot that was asked for, for `asked`. */
  readonly askedSlot?: string;
}

/** How a turn was handled. Identifiers and counts only: no text of the customer and no result. */
export interface TurnTrace {
  readonly turnId: string;
  readonly status: TurnStatus;
  readonly strategy: 'fast' | 'routed' | 'planned' | 'confirmation' | 'none';
  readonly strategyLevel: AutonomyLevel;
  /** One entry for each request the message held, in the order they were said. */
  readonly routes: readonly TurnRouteTrace[];
  /** How many times a model was called. */
  readonly modelCalls: number;
  /**
   * `verified`: a model's wording passed the grounding check; `template`: the answer was built from
   * results without a model; `fallback`: a model's wording failed the check and was not sent; `static`: an approved or fixed text.
   */
  readonly grounding: 'verified' | 'template' | 'fallback' | 'static';
  /** The guard that stopped the turn or replaced its answer, when one did. */
  readonly guard?: string;
  /** How often the turn was taken up again after its process stopped. */
  readonly resumed: number;
}
