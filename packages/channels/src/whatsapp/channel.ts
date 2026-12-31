/** The WhatsApp channel: what a customer writes or presses there as a turn, and the answer of the turn in its form. It decides nothing. */
import { ErrorCodes, PlatformError, cryptoRegistry, tenantIdOf, type ChannelAdapter, type CryptoRegistry, type Principal, type TenantScope, type TurnInput, type TurnRequest, type TurnResponse } from '@ameen/kernel';
import { LIMITS } from './limits.js';
import { renderReply, type Shown } from './render.js';

export const WHATSAPP = 'whatsapp';

export interface WhatsAppInbound {
  readonly sessionId: string;
  /** The provider's id of the message. */
  readonly messageId: string;
  readonly input: TurnInput;
  readonly locale: string;
  /** When it was written, as far as a yes in it goes. */
  readonly receivedAt: string;
  /** The platform's id for the line it came by. */
  readonly line: string;
}
export type WhatsAppChannel = ChannelAdapter<WhatsAppInbound, Shown> & { fromResponse(scope: TenantScope, response: TurnResponse, before?: readonly string[]): Shown };

export function createWhatsAppChannel(options: { readonly crypto?: Pick<CryptoRegistry, 'randomToken' | 'hash'> } = {}): WhatsAppChannel {
  const crypto = options.crypto ?? cryptoRegistry;
  return Object.freeze({
    kind: WHATSAPP,
    capabilities: Object.freeze({ streaming: false, richUi: false, maxTextLength: LIMITS.text }),
    async toTurn(scope: TenantScope, { sessionId, messageId, input, locale, receivedAt, line }: WhatsAppInbound, principal: Principal): Promise<TurnRequest> {
      const tenantId = tenantIdOf(scope);
      if (principal.tenantId !== tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'whatsapp channel: the caller belongs to another tenant');
      if (principal.kind !== 'customer') throw new PlatformError(ErrorCodes.FORBIDDEN, 'whatsapp channel: only customers talk on this channel');
      // The whole caller goes along, as on the web: the labels of the documents that are theirs to read stand there.
      // One message is one turn, however often it comes: its id says so, and never what is in it.
      return { tenantId, sessionId, principal, idempotencyKey: `${WHATSAPP}:${crypto.hash('sha-256', messageId).value}`, customer: { id: principal.id, authLevel: principal.authLevel }, channel: { kind: WHATSAPP, address: line }, locale, input, receivedAt };
    },
    fromResponse(scope: TenantScope, response: TurnResponse, before: readonly string[] = []): Shown {
      if (response.tenantId !== tenantIdOf(scope)) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'whatsapp channel: the answer belongs to another tenant');
      return renderReply(response, { cardId: crypto.randomToken(16), before });
    },
  });
}
