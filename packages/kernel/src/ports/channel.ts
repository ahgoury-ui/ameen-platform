import type { TurnEvent, TurnRequest, TurnResponse } from '../contracts/turn.js';
import type { Principal } from '../contracts/identity.js';
import type { TenantScope } from '../tenant/scope.js';

export interface ChannelCapabilities {
  readonly streaming: boolean;
  /** Whether `UiPayload` components can be rendered; otherwise the adapter uses `fallbackText` and plain choices. */
  readonly richUi: boolean;
  readonly maxTextLength?: number;
}

/**
 * Turns one channel's message into a turn and a turn's answer back into that channel's form.
 * `Inbound` and `Outbound` are the channel's own shapes. The tenant and the principal are resolved
 * before the adapter is called; it never decides who the customer is.
 */
export interface ChannelAdapter<Inbound = unknown, Outbound = unknown> {
  readonly kind: string;
  readonly capabilities: ChannelCapabilities;
  toTurn(scope: TenantScope, inbound: Inbound, principal: Principal): Promise<TurnRequest>;
  fromResponse(scope: TenantScope, response: TurnResponse): Outbound;
  /** For streaming channels: the channel's form of one event, or `undefined` to send nothing. */
  fromEvent?(scope: TenantScope, event: TurnEvent): Outbound | undefined;
}
