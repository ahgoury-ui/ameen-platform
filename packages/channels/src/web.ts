/** The web channel: what a browser or an app of the tenant sends and gets over the public API. */
import {
  ErrorCodes, PlatformError, canonicalJson, cryptoRegistry, tenantIdOf,
  type ChannelAdapter, type Citation, type ConfirmationRequest, type CryptoRegistry, type Disclosure, type HandoffView, type IsoTimestamp, type JsonValue, type Locale, type Principal, type PublicError,
  type TenantScope, type TurnEvent, type TurnRequest, type TurnResponse, type TurnStatus, type UiAction, type UiPayload,
} from '@ameen/kernel';
import type { ChatBody } from './body.js';

/** A body that was read, with what only the server knows. */
export interface WebInbound extends Omit<ChatBody, 'locale'> {
  /** One of the tenant's own locales, chosen by the server. */
  readonly locale: Locale;
  /** The server's clock when the request arrived. */
  readonly receivedAt: IsoTimestamp;
}

/** An answer as a client gets it: without the tenant, the level the turn ran at, or how it was handled. */
export interface WebReply {
  readonly sessionId: string;
  readonly turnId: string;
  readonly status: TurnStatus;
  readonly locale: Locale;
  readonly text: string;
  readonly ui: readonly UiPayload[];
  readonly citations: readonly Citation[];
  readonly receiptIds: readonly string[];
  readonly disclosure?: Disclosure;
  readonly confirmation?: ConfirmationRequest;
  /** Where the customer's request for a person stands, and what people wrote. */
  readonly handoff?: HandoffView;
  readonly error?: PublicError;
}

/** One server-sent event. */
export interface WebEvent {
  readonly event: 'status' | 'text' | 'ui' | 'done' | 'error';
  readonly data: JsonValue;
}

export type WebChannel = ChannelAdapter<WebInbound, WebReply> & {
  /** The channel's form of one event of a streamed turn. */
  toEvent(scope: TenantScope, event: TurnEvent): WebEvent;
};

const json = (value: object): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;

/** Only a web address is a link: a `javascript:` or `data:` address never reaches a client. */
function soundAction(action: UiAction): boolean {
  if (action.href === undefined) return action.kind !== 'link';
  return URL.canParse(action.href) && ['https:', 'http:'].includes(new URL(action.href).protocol);
}
const soundPayload = (payload: UiPayload): UiPayload => (payload.actions ? { ...payload, actions: payload.actions.filter(soundAction) } : payload);

export function createWebChannel(options: { readonly crypto?: Pick<CryptoRegistry, 'hash' | 'formatDigest'> } = {}): WebChannel {
  const crypto = options.crypto ?? cryptoRegistry;
  const own = (scope: TenantScope, response: TurnResponse): void => {
    if (response.tenantId !== tenantIdOf(scope)) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'web channel: the answer belongs to another tenant');
  };
  const fromResponse = (scope: TenantScope, response: TurnResponse): WebReply => {
    own(scope, response);
    const { sessionId, turnId, status, locale, text, ui, citations, receiptIds, disclosure, confirmation, handoff, error } = response;
    return {
      sessionId, turnId, status, locale, text, ui: ui.map(soundPayload), citations, receiptIds,
      ...(disclosure ? { disclosure } : {}), ...(confirmation ? { confirmation: { ...confirmation, summary: soundPayload(confirmation.summary) } } : {}), ...(handoff ? { handoff } : {}), ...(error ? { error } : {}),
    };
  };
  const toEvent = (scope: TenantScope, event: TurnEvent): WebEvent => {
    const { turnId } = event;
    switch (event.kind) {
      case 'status':
        return { event: 'status', data: { turnId, stage: event.stage } };
      case 'text_delta':
        return { event: 'text', data: { turnId, text: event.text } };
      case 'ui':
        return { event: 'ui', data: { turnId, payload: json(soundPayload(event.payload)) } };
      case 'done':
        return { event: 'done', data: json(fromResponse(scope, event.response)) };
      case 'error':
        return { event: 'error', data: { turnId, error: json(event.error) } };
    }
  };
  return Object.freeze({
    kind: 'web',
    capabilities: Object.freeze({ streaming: true, richUi: true }),
    async toTurn(scope: TenantScope, inbound: WebInbound, principal: Principal): Promise<TurnRequest> {
      const tenantId = tenantIdOf(scope);
      if (principal.tenantId !== tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'web channel: the caller belongs to another tenant');
      if (principal.kind !== 'customer') throw new PlatformError(ErrorCodes.FORBIDDEN, 'web channel: only customers talk on this channel');
      const { sessionId, idempotencyKey, input, locale, receivedAt } = inbound;
      // The key stands for this message: the same key with the same content is a repeat, with other content it is another message.
      const digest = crypto.formatDigest(crypto.hash('sha-256', canonicalJson({ input })));
      return {
        tenantId, sessionId, locale, receivedAt, input, principal,
        idempotencyKey: `web:${idempotencyKey}:${digest}`,
        customer: principal.authLevel === 'anonymous' ? { authLevel: 'anonymous' } : { id: principal.id, authLevel: principal.authLevel },
        channel: { kind: 'web' },
      };
    },
    fromResponse,
    toEvent,
  });
}
