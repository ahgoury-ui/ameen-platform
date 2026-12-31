import type { ChannelRef, Locale } from '../contracts/common.js';
import type { HandoffMessage } from '../contracts/turn.js';
import type { TenantScope } from '../tenant/scope.js';

/** To whom something is sent: the channel the conversation came by, with the address it has there. */
export interface OutboundTarget {
  readonly channel: ChannelRef;
  readonly customerId?: string;
  readonly locale: Locale;
}

/**
 * For a channel that can reach a customer who has not asked. It is called again with the same
 * message when it was not known whether a try took effect: the id of the message is what the
 * channel tells doubles by. It rejects when the message was not sent. No channel that ships has it.
 */
export interface OutboundPort {
  /** Whether this channel can send by itself. For one that cannot, a message waits until it is fetched. */
  canSend(scope: TenantScope, channel: ChannelRef): boolean;
  send(scope: TenantScope, to: OutboundTarget, message: HandoffMessage): Promise<void>;
}
