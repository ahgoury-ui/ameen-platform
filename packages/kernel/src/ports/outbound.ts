import type { AuthLevel, ChannelRef, Locale } from '../contracts/common.js';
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
 * channel tells doubles by. It rejects when the message was not sent, or when that is not known.
 * An error whose details hold `final: true` says that another try would not change it, and its
 * `reason` is what staff are told.
 */
export interface OutboundPort {
  /** Whether this channel can send by itself. For one that cannot, a message waits until it is fetched. */
  canSend(scope: TenantScope, channel: ChannelRef): boolean;
  send(scope: TenantScope, to: OutboundTarget, message: HandoffMessage): Promise<void>;
  /**
   * How strongly the customer is identified in the conversation at this moment. A sign-in can end
   * there without a message that would say so. Without it, what the case knows is taken.
   */
  level?(scope: TenantScope, to: OutboundTarget): Promise<AuthLevel>;
  /** Tells the customer that this message waits until they sign in, once however often it is called. For a channel on which nobody asks for messages. */
  waits?(scope: TenantScope, to: OutboundTarget, messageId: string): Promise<void>;
}
